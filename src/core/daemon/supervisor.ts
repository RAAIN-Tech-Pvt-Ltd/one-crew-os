import { writeFileSync, appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync } from 'node:fs';
import { failureReason } from './reason.ts';
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import { redact } from '../agentops/failures.ts';
import { StringDecoder } from 'node:string_decoder';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerArgs, answersTasks, buildCommand, parseChoices, parseLinks, parseTaskList, platformOf, rebuildFlag } from '../contract.ts';
import type { Choice } from '../contract.ts';
import { findLeftovers, getProcessTable, isAlive, killTree, runCapture, sameProcess } from '../proc.ts';
import type { Leftover, ProcInfo } from '../proc.ts';
import type { WorkspacePaths } from '../paths.ts';
import { shellWords } from '../shell-words.ts';
import { readJson, writeJsonAtomic } from '../state.ts';
import { withPort } from '../port-range.ts';
import { currentPerson } from '../tenancy.ts';
import { discoverProjects, loadConfig } from '../workspace.ts';
import { discoverScripts } from '../scripts.ts';
import { isDatabaseFolder } from '../stacks.ts';
import type { ScriptDef } from '../scripts.ts';
import type { Config, ProjectInfo } from '../workspace.ts';
import type { DaemonEvent, Described, EntryView, GitView, RepoView, StartParams, StatusView, TaskParams } from '../protocol.ts';
import { stripAnsi } from '../../ui/ansi.ts';

export const VERSION = '0.1.4';
const TAIL_LINES = 200;
const SHIM_PATH = fileURLToPath(new URL('./shim.ts', import.meta.url));

interface Rec extends EntryView {
  dir: string;
  logFile: string;
  /** Lower-cased text the shim's command line must contain: the unique exit-file path of this run. */
  marker: string;
  created: string;
  command: string;
  /** Written by the shim when the project ends; the only record of its real exit code if no daemon was watching. */
  exitFile: string;
  runFile: string;
  /** Private pipe/socket the shim listens on for input. */
  endpoint: string;
  stopRequested: boolean;
  child?: ChildProcess;
  offset: number;
  decoder: StringDecoder;
  partial: string;
}

interface Persisted {
  version: 1;
  /** Auto-start has had its chance in this session. Kept across daemon restarts; only `down` clears it. */
  sessionOpened?: boolean;
  entries: Omit<Rec, 'child' | 'decoder' | 'partial' | 'offset' | 'tail' | 'stopRequested'>[];
}

export class Supervisor {
  readonly root: string;
  readonly paths: WorkspacePaths;
  readonly startedAt = Date.now();
  config: Config;
  private entries = new Map<string, Rec>();
  private emit: (e: DaemonEvent) => void;
  private described = new Map<string, { at: number; value: Described }>();
  private links = new Map<string, { label: string; url: string }[]>();
  private gitCache = new Map<string, { at: number; value: { git: GitView; changed: Record<string, number> } }>();
  private gitReading = new Map<string, Promise<GitInfo>>();
  private foreign: Leftover[] = [];
  private timers: NodeJS.Timeout[] = [];
  private sessionOpened = false;
  private persistTimer: NodeJS.Timeout | null = null;
  private lastAdoptCheck = 0;

  constructor(root: string, paths: WorkspacePaths, emit: (e: DaemonEvent) => void) {
    this.root = root;
    this.paths = paths;
    this.emit = emit;
    this.config = loadConfig(paths.config);
    mkdirSync(paths.logs, { recursive: true });
  }

  // ---- lifecycle -------------------------------------------------------------------------------------------------

  async init(): Promise<void> {
    await this.reconcile();
    this.timers.push(setInterval(() => this.pumpAll(), 250));
    this.timers.push(setInterval(() => void this.checkAdopted(), 3000));
    this.timers.push(setInterval(() => void this.scanForeign(), 30000));
    void this.scanForeign();
  }

  /** Stop the supervisor's timers. Running services are deliberately left alone: closing a client or the daemon must not end work. */
  shutdown(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.persistNow();
  }

  hasRunning(): boolean {
    return [...this.entries.values()].some((r) => r.state === 'running');
  }

  reloadConfig(): void {
    this.config = loadConfig(this.paths.config);
    this.described.clear();
    this.discovered = undefined;
  }

  /** The last scan of the workspace. Every screen asks for status constantly, and a scan reads the whole tree. */
  private discovered?: { at: number; took: number; list: ProjectInfo[] };

  projects(): ProjectInfo[] {
    const cached = this.discovered;
    // A slow tree is rescanned less often, so scanning never takes more than a small share of the daemon's time.
    if (cached && Date.now() - cached.at < Math.max(3000, cached.took * 20)) return cached.list;
    const started = Date.now();
    const list = discoverProjects(this.root, this.config);
    this.discovered = { at: Date.now(), took: Date.now() - started, list };
    return list;
  }

  private project(name: string): ProjectInfo {
    const named = (x: ProjectInfo): boolean => x.name === name || x.dirName === name;
    // A project just created is not in the last scan yet.
    if (!this.projects().some(named)) this.discovered = undefined;
    const p = this.projects().find(named);
    if (!p) throw new Error(`unknown project '${name}'; known: ${this.projects().map((x) => x.name).join(', ')}`);
    return p;
  }

  // ---- recovery ----------------------------------------------------------------------------------------------------

  /**
   * After a daemon restart, nothing recorded as running is believed until the process table confirms it:
   * same pid, same start time, same command line. Anything else is `lost`, never "running".
   */
  async reconcile(): Promise<void> {
    const saved = readJson<Persisted>(this.paths.state, { version: 1, sessionOpened: this.sessionOpened, entries: [] });
    // State written without the marker belongs to a session already in use if it records any run.
    this.sessionOpened = saved.sessionOpened ?? saved.entries.length > 0;
    const wasRunning = saved.entries.filter((e) => e.state === 'running');
    const table = wasRunning.length ? await getProcessTable() : [];
    for (const e of saved.entries) {
      const rec: Rec = { ...e, tail: [], stopRequested: false, offset: 0, decoder: new StringDecoder('utf8'), partial: '', owned: false, verified: false };
      if (e.state === 'running') {
        const match = sameProcess(table, { pid: e.pid ?? -1, created: e.created, marker: e.marker });
        if (match) {
          rec.verified = true;
          rec.note = 'kept running while OneCrew OS restarted';
        } else {
          const exit = readExit(e.exitFile);
          if (exit) {
            // It ended while no daemon was watching, but the shim recorded how.
            rec.state = 'exited';
            rec.exitCode = exit.code;
            rec.verified = true;
            rec.note = exit.signal ? `ended by ${exit.signal} while no daemon was running` : 'ended while no daemon was running';
          } else {
            rec.state = 'lost';
            rec.verified = false;
            rec.note = e.pid !== null && isAlive(e.pid)
              ? `pid ${e.pid} is alive but is not the process onecrew started (pid reused); not treated as running`
              : 'process was not found after a daemon restart and left no exit record; its exit code is unknown';
          }
        }
      }
      this.loadTail(rec);
      this.entries.set(rec.name, rec);
    }
    this.persistNow();
  }

  private loadTail(rec: Rec): void {
    try {
      const size = statSync(rec.logFile).size;
      rec.offset = size;
      const from = Math.max(0, size - 64 * 1024);
      const fd = openSync(rec.logFile, 'r');
      try {
        const buf = Buffer.alloc(size - from);
        readSync(fd, buf, 0, buf.length, from);
        rec.tail = splitLines(buf.toString('utf8')).slice(-40);
      } finally {
        closeSync(fd);
      }
    } catch {
      rec.offset = 0;
    }
  }

  /** What OneCrew OS did to a project, written into that project's own log beside what the project printed. */
  private activity(logFile: string, text: string): void {
    try { appendFileSync(logFile, `[onecrew ${new Date().toTimeString().slice(0, 8)}] ${text}\n`); } catch { /* the log is a record, never a reason to fail the action */ }
  }

  /** Keeps a start that never ran in view: the project gets a failed run whose log says why. */
  startFailed(params: { project: string; lines: string[] }): void {
    const p = this.project(params.project);
    const existing = this.entries.get(p.name);
    if (existing?.state === 'running') return;
    const logFile = join(this.paths.logs, p.name.replace(/[^a-zA-Z0-9._-]/g, '-') + '.log');
    const lines = params.lines.flatMap((l) => redact(l).split('\n')).filter((l) => l.trim()).slice(-100);
    writeFileSync(logFile, '');
    this.activity(logFile, `starting ${p.name} failed; nothing was started`);
    for (const l of lines) this.activity(logFile, l);
    const rec: Rec = {
      name: p.name, kind: 'service', project: p.name, state: 'exited', pid: null, childPid: null, startedAt: Date.now(), exitCode: 1,
      owned: true, verified: true, muted: existing?.muted ?? false, answers: [], tail: [], dir: p.dir, logFile, marker: '', created: '', command: '',
      exitFile: '', runFile: '', endpoint: '', stopRequested: false, offset: 0, decoder: new StringDecoder('utf8'), partial: '',
      note: lines[0] ?? 'could not start',
    };
    this.entries.set(p.name, rec);
    this.pump(rec);
    this.changed(rec);
  }

  // ---- starting ----------------------------------------------------------------------------------------------------

  async start(params: StartParams): Promise<{ entry: EntryView }> {
    const p = this.project(params.project);
    if (p.members?.length) return this.startGroup(p, params);
    const existing = this.entries.get(p.name);
    if (existing && existing.state === 'running') throw new Error(`${p.name} is already running (pid ${existing.pid}).`);
    const answers = params.answers ?? [];
    this.links.delete(p.name);
    // On a shared server each person's projects get a PORT from their own range; elsewhere env is unchanged.
    const { env, note } = await withPort(params.env ?? process.env, `${this.paths.id}/${p.name}`, dirname(dirname(this.paths.dir)), currentPerson()?.uid ?? null);
    const told = (rec: Rec): Rec => { if (note) this.activity(rec.logFile, note); return rec; };
    if (p.kind === 'scripts' && p.command) {
      const rec = told(this.launch({ name: p.name, kind: 'service', project: p.name, dir: p.dir, marker: '', answers, env, cmd: { cmd: withArgs(p.command, params.extra), args: [] }, shell: true }));
      return { entry: this.view(rec) };
    }
    if (p.kind === 'scripts') {
      const def = this.scriptsOf(p).find((x) => x.name === p.startScript);
      if (!def) {
        const why = isDatabaseFolder(p.dir)
          ? ` It is a database project (SQL files), and no compose file in this repository runs a database server for it. Start your database server yourself, or give it one: onecrew projects add ${p.name}-server --dir <folder> --command "<command that starts the server>".`
          : ` Run one of its scripts with: run ${p.name}/<script>   (scripts ${p.name} lists them)`;
        throw new Error(`${p.name} has no start script (dev, start, serve, ...).${why}`);
      }
      const rec = told(this.launch({ name: p.name, kind: 'service', project: p.name, dir: def.cwd, marker: '', answers, env, cmd: { cmd: withArgs(def.command, params.extra), args: [] }, shell: true }));
      return { entry: this.view(rec) };
    }
    const cmd = buildCommand(p.runner, { kind: 'inside' }, [...params.extra, ...answers]);
    const rec = told(this.launch({ name: p.name, kind: 'service', project: p.name, dir: p.dir, marker: p.runner.toLowerCase(), answers, env, cmd }));
    return { entry: this.view(rec) };
  }

  /** A solution of several programs starts each one that is not running yet; the first program's run stands for it. */
  private async startGroup(p: ProjectInfo, params: StartParams): Promise<{ entry: EntryView }> {
    const members = p.members ?? [];
    const idle = members.filter((m) => this.entries.get(m)?.state !== 'running');
    if (!idle.length) throw new Error(`${p.name} is already running (${members.join(', ')}).`);
    let first: EntryView | null = null;
    for (const m of idle) {
      const { entry } = await this.start({ ...params, project: m });
      first ??= entry;
    }
    return { entry: first! };
  }

  /** The names a stop or restart acts on: a solution's programs in place of the solution itself. */
  private expandGroups(names: string[]): string[] {
    return names.flatMap((n) => {
      if (this.entries.has(n)) return [n];
      const p = this.projects().find((x) => x.name === n);
      return p?.members?.length ? p.members : [n];
    });
  }

  /** Stop a project if it runs, then start it again with the answers it was started with: what `restart` does. */
  async restart(project: string, env?: Record<string, string | undefined>): Promise<{ entry: EntryView }> {
    const group = this.project(project);
    if (group.members?.length) {
      let first: EntryView | null = null;
      for (const m of group.members) first ??= (await this.restart(m, env)).entry;
      return { entry: first! };
    }
    const p = this.project(project);
    const prev = this.entries.get(p.name);
    const answers = prev ? [...this.view(prev).answers] : [];
    if (prev?.state === 'running') {
      const [stopped] = await this.stop([p.name]);
      if (stopped?.result.startsWith('could not')) throw new Error(`${p.name}: ${stopped.result}`);
    }
    return this.start({ project: p.name, extra: [], answers, ...(env ? { env } : {}) });
  }

  async runTask(params: TaskParams): Promise<EntryView> {
    const p = this.project(params.project);
    if (p.kind === 'scripts') return this.runScript({ project: p.name, name: params.task, extra: params.extra, env: params.env });
    const name = `${p.name}:${params.task}`;
    const existing = this.entries.get(name);
    if (existing && existing.state === 'running') throw new Error(`${name} is already running.`);
    const cmd = buildCommand(p.runner, { kind: 'task', task: params.task }, params.extra);
    const rec = this.launch({ name, kind: 'job', project: p.name, dir: p.dir, marker: p.runner.toLowerCase(), answers: [], env: params.env, cmd });
    return this.view(rec);
  }

  /** The scripts a project can run: its package.json, VS Code tasks, Makefile, justfile and local script files. */
  private scriptsOf(p: ProjectInfo): ScriptDef[] {
    return discoverScripts(p.dir);
  }

  scripts(project?: string): { project: string; dir: string; scripts: ScriptDef[] }[] {
    const list = project ? [this.project(project)] : this.projects();
    return list.map((p) => ({ project: p.name, dir: p.dir, scripts: this.scriptsOf(p) })).filter((x) => x.scripts.length);
  }

  async runScript(params: { project: string; name: string; extra: string[]; env?: Record<string, string | undefined> }): Promise<EntryView> {
    const p = this.project(params.project);
    const def = this.scriptsOf(p).find((x) => x.name === params.name);
    if (!def) throw new Error(`${p.name} has no script '${params.name}'; scripts: ${this.scriptsOf(p).map((x) => x.name).join(' ') || '(none)'}`);
    const name = `${p.name}/${def.name}`;
    const existing = this.entries.get(name);
    if (existing && existing.state === 'running') throw new Error(`${name} is already running.`);
    const rec = this.launch({ name, kind: 'job', project: p.name, dir: def.cwd, marker: '', answers: [], env: params.env, cmd: { cmd: withArgs(def.command, params.extra), args: [] }, shell: true });
    return this.view(rec);
  }

  /** Any named command as a supervised job: the business repository's finance models, for example. */
  async runCommand(params: { name: string; dir: string; command: string; env?: Record<string, string | undefined> }): Promise<EntryView> {
    const existing = this.entries.get(params.name);
    if (existing && existing.state === 'running') throw new Error(`${params.name} is already running.`);
    const rec = this.launch({
      name: params.name, kind: 'job', project: params.name.split(':')[0] ?? 'job', dir: params.dir, marker: '', answers: [], env: params.env,
      cmd: { cmd: params.command, args: [] }, shell: true,
    });
    return this.view(rec);
  }

  /** A background agent task: this onecrew run with an argument list, never through a shell. It can be answered with `send`. */
  async runAgent(params: { name: string; dir: string; entry: string; args: string[]; env?: Record<string, string | undefined> }): Promise<EntryView> {
    if (!/^agent:[a-z0-9._-]+$/i.test(params.name)) throw new Error(`'${params.name}' is not an agent task name`);
    const existing = this.entries.get(params.name);
    if (existing && existing.state === 'running') throw new Error(`${params.name} is already running.`);
    const rec = this.launch({
      name: params.name, kind: 'job', project: 'agent', dir: params.dir, marker: '', answers: [], env: params.env,
      cmd: { cmd: process.execPath, args: [params.entry, ...params.args] },
    });
    return this.view(rec);
  }

  async runCheck(flags: string[], env?: Record<string, string | undefined>): Promise<EntryView> {
    const command = this.config.checkCommand;
    if (!command) throw new Error("no check command is set. onecrew tests runs the tests found here, and onecrew standards check the repository's checks. To give check a command of your own: onecrew config set checkCommand \"npm test\"");
    const existing = this.entries.get('repo:check');
    if (existing && existing.state === 'running') throw new Error('repo:check is already running.');
    const rec = this.launch({
      name: 'repo:check', kind: 'job', project: 'repo', dir: this.root, marker: '', answers: [], env,
      cmd: { cmd: withArgs(command, flags), args: [] }, shell: true,
    });
    return this.view(rec);
  }

  private launch(o: {
    name: string; kind: 'service' | 'job'; project: string; dir: string; marker: string; answers: string[];
    env?: Record<string, string | undefined>; cmd: { cmd: string; args: string[] }; shell?: boolean;
  }): Rec {
    this.sessionOpened = true;
    const logFile = join(this.paths.logs, o.name.replace(/[^a-zA-Z0-9._-]/g, '-') + '.log');
    try {
      if (existsSync(logFile) && statSync(logFile).size > 0) renameSync(logFile, logFile + '.1');
    } catch { /* an old log that cannot be rotated is simply overwritten */ }
    closeSync(openSync(logFile, 'w'));
    this.activity(logFile, redact(`starting in ${o.dir}: ${[o.cmd.cmd, ...o.cmd.args].join(' ')}`));
    const previous = this.entries.get(o.name);
    if (previous) {
      for (const f of [previous.exitFile, previous.runFile]) { try { rmSync(f, { force: true }); } catch { /* ignore */ } }
    }
    const runId = randomBytes(6).toString('hex');
    const runDir = join(this.paths.dir, 'runs');
    mkdirSync(runDir, { recursive: true });
    const exitFile = join(runDir, `${runId}.exit.json`);
    const runFile = join(runDir, `${runId}.run.json`);
    const endpoint = inputEndpoint(this.paths.id, runDir, runId);
    const env = cleanEnv(o.env ?? process.env);
    const rec: Rec = {
      name: o.name, kind: o.kind, project: o.project, state: 'running', pid: null, childPid: null, startedAt: Date.now(), exitCode: null,
      owned: true, verified: false, muted: previous?.muted ?? false, answers: o.answers, tail: [],
      dir: o.dir, logFile, marker: exitFile.toLowerCase(), created: '', command: redact([o.cmd.cmd, ...o.cmd.args].join(' ')),
      exitFile, runFile, endpoint,
      stopRequested: false, offset: 0, decoder: new StringDecoder('utf8'), partial: '',
    };
    const shimArgs = [
      SHIM_PATH, '--log', logFile, '--exit', exitFile, '--run', runFile, '--pipe', endpoint, '--cwd', o.dir,
      ...(o.shell ? ['--shell'] : []), '--', o.cmd.cmd, ...o.cmd.args,
    ];
    let child: ChildProcess;
    try {
      // The shim is detached so it survives the daemon; it starts the project and owns its input and exit record.
      child = spawn(process.execPath, shimArgs, { cwd: o.dir, env, detached: true, windowsHide: true, stdio: 'ignore' });
    } catch (err) {
      rec.state = 'exited';
      rec.note = `could not start: ${(err as Error).message}`;
      this.activity(logFile, rec.note);
      this.entries.set(rec.name, rec);
      this.changed(rec);
      this.persistNow();
      return rec;
    }
    rec.child = child;
    rec.pid = child.pid ?? null;
    child.on('error', (err) => {
      if (rec.child !== child) return;
      rec.state = 'exited';
      rec.note = `could not start: ${err.message}`;
      this.changed(rec);
    });
    child.on('exit', (shimCode, signal) => {
      if (rec.child !== child) return;
      this.pump(rec);
      const exit = readExit(exitFile);
      rec.state = rec.stopRequested ? 'stopped' : 'exited';
      rec.exitCode = exit ? exit.code : shimCode;
      // How it was made to stop is news only when nobody asked for it.
      const reason = exit?.error ?? (rec.stopRequested ? undefined : exit?.signal ?? signal);
      if (rec.stopRequested) rec.note = undefined;
      if (reason) rec.note = exit?.error ? `could not run: ${exit.error}` : `ended by ${reason}`;
      else if (rec.state === 'exited' && rec.exitCode !== 0) rec.note = failureReason(rec.tail) ?? rec.note;
      rec.verified = true;
      this.activity(logFile, `${rec.state === 'stopped' ? 'stopped' : `ended with exit code ${rec.exitCode ?? 'unknown'}`}${rec.note ? ` (${rec.note})` : ''}`);
      this.pump(rec);
      this.changed(rec);
    });
    child.unref();
    this.entries.set(rec.name, rec);
    this.changed(rec);
    // Written now, not after the usual debounce: the daemon can be killed before the timer fires, and this file is the
    // only record that the run exists and how it ended.
    this.persistNow();
    void this.recordIdentity(rec);
    return rec;
  }

  /** Remember the shim's start time and the project's pid, so a later daemon can prove it is still the same process. */
  private async recordIdentity(rec: Rec): Promise<void> {
    const pid = rec.pid;
    if (pid === null) return;
    for (let attempt = 0; attempt < 20 && rec.state === 'running'; attempt++) {
      if (rec.childPid === null) {
        try {
          const run = JSON.parse(readFileSync(rec.runFile, 'utf8')) as { childPid?: number | null };
          if (typeof run.childPid === 'number') {
            rec.childPid = run.childPid;
            // Written now, not after the usual debounce: a daemon that stops right after this must still know the pid.
            this.changed(rec);
            this.persistNow();
          }
        } catch { /* the shim has not written it yet */ }
      }
      if (!rec.created) {
        const p = (await getProcessTable()).find((t) => t.pid === pid);
        if (p) rec.created = p.created;
      }
      if (rec.created && rec.childPid !== null) {
        rec.verified = true;
        this.changed(rec);
        return;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    if (rec.created) { rec.verified = true; this.persist(); }
  }

  // ---- stopping ----------------------------------------------------------------------------------------------------

  async stop(names: string[]): Promise<{ name: string; result: string }[]> {
    this.sessionOpened = true;
    const out: { name: string; result: string }[] = [];
    for (const name of this.expandGroups(names)) {
      const rec = this.entries.get(name);
      if (!rec || rec.state !== 'running' || rec.pid === null) {
        out.push({ name, result: 'not running' });
        continue;
      }
      rec.stopRequested = true;
      const r = await killTree(rec.pid, this.config.graceMs ?? 3000);
      if (r.method === 'failed') {
        rec.stopRequested = false;
        out.push({ name, result: `could not stop pid ${rec.pid}; it is still running` });
        continue;
      }
      if (rec.state === 'running') {
        rec.state = 'stopped';
        rec.verified = true;
        this.changed(rec);
      }
      const extra = r.survivors.length ? `; ${r.survivors.length} child process(es) outlived it (pid ${r.survivors.join(', ')}); run cleanup to list them` : '';
      out.push({ name, result: `stopped (${r.method})${extra}` });
    }
    return out;
  }

  runningNames(): string[] {
    return [...this.entries.values()].filter((r) => r.state === 'running').map((r) => r.name);
  }

  // ---- interaction -------------------------------------------------------------------------------------------------

  /** Types into a running project through its shim's pipe, so it works for adopted processes as well. */
  async send(project: string, text: string): Promise<void> {
    const rec = this.entries.get(project);
    if (!rec || rec.state !== 'running') throw new Error(`${project} is not running.`);
    const data = text.length === 1 ? text : text + '\n';
    await new Promise<void>((resolve, reject) => {
      const socket = connect(rec.endpoint);
      socket.once('error', (err) => reject(new Error(`could not reach ${project}'s input (${err.message})`)));
      socket.once('connect', () => socket.end(data, () => resolve()));
    });
  }

  mute(name: string, muted: boolean): void {
    const rec = this.entries.get(name);
    if (!rec) throw new Error(`no entry named '${name}'`);
    rec.muted = muted;
    this.changed(rec);
  }

  /** When this service saw each of an entry's recent lines. A program's log holds no times of its own. */
  private readonly seen = new Map<string, { text: string; at: number }[]>();

  /** When the line arrived; `later` is how many identical lines came after it. Null when it was not being watched. */
  logTime(name: string, text: string, later = 0): number | null {
    const same = (this.seen.get(name) ?? []).filter((l) => l.text === text);
    return same.at(-1 - later)?.at ?? null;
  }

  logs(name: string, n: number): string[] {
    const rec = this.entries.get(name);
    const file = rec?.logFile ?? join(this.paths.logs, name.replace(/[^a-zA-Z0-9._-]/g, '-') + '.log');
    if (!existsSync(file)) return [];
    const size = statSync(file).size;
    const fd = openSync(file, 'r');
    try {
      // Reads back from the end in growing pieces until there are enough lines, so scrolling can reach old output.
      for (let span = 256 * 1024; ; span *= 4) {
        const from = Math.max(0, size - span);
        const buf = Buffer.alloc(size - from);
        readSync(fd, buf, 0, buf.length, from);
        const lines = splitLines(buf.toString('utf8'));
        if (from === 0 || lines.length > n || span >= 16 * 1024 * 1024) return lines.slice(-n);
      }
    } finally {
      closeSync(fd);
    }
  }

  /** Task lists being read, so several askers start the runner once. */
  private describing = new Map<string, Promise<Described>>();

  async describe(project: string): Promise<Described> {
    const p = this.project(project);
    if (p.kind === 'scripts') {
      return { tasks: this.scriptsOf(p).map((x) => x.name), hasChoices: false, hasLinks: false };
    }
    const cached = this.described.get(p.name);
    if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.value;
    if (!answersTasks(p.runner)) return { tasks: [], hasChoices: false, hasLinks: false };
    let reading = this.describing.get(p.name);
    if (!reading) {
      const c = buildCommand(p.runner, { kind: 'task', task: 'list' });
      reading = runCapture(c.cmd, c.args, 60000).then((r) => {
        const value = parseTaskList(r.stdout);
        this.described.set(p.name, { at: Date.now(), value });
        return value;
      }).finally(() => this.describing.delete(p.name));
      this.describing.set(p.name, reading);
    }
    return reading;
  }

  async choices(project: string): Promise<Choice & { passAs: string[] }> {
    const p = this.project(project);
    const d = await this.describe(project);
    if (!d.hasChoices) return { kind: 'none', options: [], passAs: [] };
    const c = buildCommand(p.runner, { kind: 'task', task: 'choices' });
    const r = await runCapture(c.cmd, c.args, 120000);
    const choice = parseChoices(r.stdout);
    return { ...choice, passAs: choice.param ? answerArgs(choice.param, '<value>') : [] };
  }

  answerFor(param: string, value: string): string[] {
    return answerArgs(param, value);
  }

  async linksOf(project: string): Promise<{ label: string; url: string }[]> {
    const p = this.project(project);
    const cached = this.links.get(p.name);
    if (cached) return cached;
    const d = await this.describe(project);
    if (!d.hasLinks) return [];
    const c = buildCommand(p.runner, { kind: 'task', task: 'links' });
    const r = await runCapture(c.cmd, c.args, 60000);
    const links = parseLinks(r.stdout);
    this.links.set(p.name, links);
    return links;
  }

  rebuildArg(): string {
    return rebuildFlag(platformOf());
  }

  // ---- leftovers ---------------------------------------------------------------------------------------------------

  private ownedPids(): Set<number> {
    const s = new Set<number>();
    for (const r of this.entries.values()) if (r.pid !== null && r.state === 'running') s.add(r.pid);
    return s;
  }

  private async scanForeign(): Promise<void> {
    try {
      const table = await getProcessTable();
      this.foreign = findLeftovers(table, this.projects().map((p) => p.runner), this.ownedPids(), process.pid);
    } catch { /* a failed scan leaves the previous result */ }
  }

  async leftovers(): Promise<Leftover[]> {
    const table = await getProcessTable();
    this.foreign = findLeftovers(table, this.projects().map((p) => p.runner), this.ownedPids(), process.pid);
    return this.foreign;
  }

  /** Kills leftovers only when `confirm` is true; otherwise it reports them. */
  async cleanup(confirm: boolean): Promise<{ leftovers: Leftover[]; killed: number[] }> {
    const leftovers = await this.leftovers();
    const killed: number[] = [];
    if (confirm) {
      for (const l of leftovers) {
        const r = await killTree(l.pid, this.config.graceMs ?? 3000);
        if (r.method !== 'failed') killed.push(l.pid);
      }
    }
    return { leftovers, killed };
  }

  // ---- reporting ---------------------------------------------------------------------------------------------------

  private view(r: Rec): EntryView {
    return {
      name: r.name, kind: r.kind, project: r.project, state: r.state, pid: r.pid, childPid: r.childPid, startedAt: r.startedAt, exitCode: r.exitCode,
      owned: r.owned, verified: r.verified, muted: r.muted, answers: r.answers, tail: r.tail.slice(-40), ...(r.note ? { note: r.note } : {}),
    };
  }

  entryViews(): EntryView[] {
    return [...this.entries.values()].map((r) => this.view(r));
  }

  /** What `start` takes with no project named: the user's choice, else the dev-run projects, else those with a start script. */
  defaultProjects(): string[] {
    const projects = this.projects().filter((p) => this.config.projectRoles?.[p.name] !== 'library');
    const all = projects.map((p) => p.name);
    const configured = (this.config.defaultProjects ?? []).filter((n) => all.includes(n));
    if (configured.length) return configured;
    const devRun = projects.filter((p) => p.kind === 'dev-run').map((p) => p.name);
    return devRun.length ? devRun : projects.filter((p) => p.startScript || p.command).map((p) => p.name);
  }

  async status(): Promise<StatusView> {
    const companions = (['business', 'visuals', 'website'] as const)
      .map((role) => ({ role, path: this.config.companions?.[role] }))
      .filter((c): c is { role: 'business' | 'visuals' | 'website'; path: string } => Boolean(c.path));
    const [git, ...others] = await Promise.all([
      this.gitInfo(this.root),
      ...companions.map((c) => (existsSync(c.path) ? this.gitInfo(c.path) : Promise.resolve(null))),
    ]);
    const repos: RepoView[] = [{ role: 'code', path: this.root, git: git!.git }];
    companions.forEach((c, i) => repos.push({ role: c.role, path: c.path, git: others[i]?.git ?? null }));
    return {
      root: this.root,
      git: git!.git,
      repos,
      projects: this.projects().map((p) => ({
        name: p.name, dirName: p.dirName, dir: p.dir, kind: p.kind, reload: Boolean(p.reload),
        gitChanged: p.kind === 'scripts' ? 0 : git!.changed[p.dirName] ?? 0,
        ...(p.members?.length ? { members: p.members } : {}), ...(p.group ? { group: p.group } : {}),
      })),
      entries: this.entryViews(),
      defaultProjects: this.defaultProjects(),
      autoStart: (this.config.autoStart ?? []).filter((n) => this.projects().some((p) => p.name === n)),
      autoStartOnOpen: (this.config.autoStartOnOpen ?? true) && !this.sessionOpened,
      startOptions: this.config.startOptions ?? {},
      daemon: { pid: process.pid, startedAt: this.startedAt, version: VERSION },
    };
  }

  /**
   * Asked once by each console as it opens. Only the first open of a session may start projects: a returning user
   * decides what runs, so a later open, or a restarted daemon, never resurrects what was stopped.
   */
  initialAutoStart(): { start: boolean; names: string[]; reason: string } {
    const names = (this.config.autoStart ?? []).filter((n) => this.projects().some((p) => p.name === n));
    const refusal = !(this.config.autoStartOnOpen ?? true) ? 'autoStartOnOpen is off'
      : !names.length ? 'no project is set to start automatically'
        : this.sessionOpened ? 'this session is already open (onecrew down ends it)'
          : null;
    this.sessionOpened = true;
    this.persistNow();
    return { start: refusal === null, names, reason: refusal ?? 'first console open of a new session' };
  }

  /** The user ended the session (`down`), so the next console open is a new one. */
  endSession(): void {
    this.sessionOpened = false;
    this.persistNow();
  }

  reloadKeys(project: string): { reload: string; full: string } | null {
    return this.project(project).reload ?? null;
  }

  /** Answers from the cache at once and refreshes behind the reader, so status and the dash never wait on git. */
  private gitInfo(repo: string): Promise<GitInfo> {
    const cached = this.gitCache.get(repo);
    if (cached && Date.now() - cached.at < 5000) return Promise.resolve(cached.value);
    let reading = this.gitReading.get(repo);
    if (!reading) {
      reading = readGit(repo)
        .then((value) => { this.gitCache.set(repo, { at: Date.now(), value }); return value; })
        .finally(() => this.gitReading.delete(repo));
      this.gitReading.set(repo, reading);
    }
    return cached && Date.now() - cached.at < 60_000 ? Promise.resolve(cached.value) : reading;
  }

  // ---- output ------------------------------------------------------------------------------------------------------

  private pumpAll(): void {
    for (const rec of this.entries.values()) this.pump(rec);
  }

  private pump(rec: Rec): void {
    let size: number;
    try {
      size = statSync(rec.logFile).size;
    } catch {
      return;
    }
    if (size < rec.offset) { rec.offset = 0; rec.partial = ''; rec.decoder = new StringDecoder('utf8'); }
    if (size === rec.offset) return;
    const want = Math.min(size - rec.offset, 1024 * 1024);
    const buf = Buffer.alloc(want);
    let fd: number;
    try {
      fd = openSync(rec.logFile, 'r');
    } catch {
      return;
    }
    let got = 0;
    try {
      got = readSync(fd, buf, 0, want, rec.offset);
    } finally {
      closeSync(fd);
    }
    rec.offset += got;
    const text = rec.partial + rec.decoder.write(buf.subarray(0, got));
    const parts = text.split('\n');
    rec.partial = parts.pop() ?? '';
    const lines: string[] = [];
    for (const raw of parts) {
      const clean = (stripAnsi(raw).trimEnd().split('\r').pop() ?? '').trimEnd();
      if (clean) lines.push(clean);
    }
    if (!lines.length) return;
    rec.tail = [...rec.tail, ...lines].slice(-TAIL_LINES);
    const now = Date.now();
    this.seen.set(rec.name, [...(this.seen.get(rec.name) ?? []), ...lines.map((l) => ({ text: l.trim(), at: now }))].slice(-5000));
    for (let i = 0; i < lines.length; i += 200) {
      this.emit({ event: 'log', name: rec.name, lines: lines.slice(i, i + 200), muted: rec.muted });
    }
  }

  /** Adopted processes have no exit event; ask the process table whether they are still the same process. */
  private async checkAdopted(): Promise<void> {
    const adopted = [...this.entries.values()].filter((r) => r.state === 'running' && !r.owned);
    if (!adopted.length || Date.now() - this.lastAdoptCheck < 2500) return;
    this.lastAdoptCheck = Date.now();
    const table: ProcInfo[] = await getProcessTable();
    for (const rec of adopted) {
      const match = sameProcess(table, { pid: rec.pid ?? -1, created: rec.created, marker: rec.marker });
      if (!match && rec.state === 'running') {
        const exit = readExit(rec.exitFile);
        rec.state = 'exited';
        rec.exitCode = exit ? exit.code : null;
        rec.note = exit ? undefined : 'it ended while OneCrew OS was restarting, so its exit code is not known';
        this.changed(rec);
      }
    }
  }

  private changed(rec: Rec): void {
    this.emit({ event: 'state', entry: this.view(rec) });
    this.persist();
  }

  private persist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow();
    }, 100);
  }

  private persistNow(): void {
    if (this.persistTimer) { clearTimeout(this.persistTimer); this.persistTimer = null; }
    const entries = [...this.entries.values()].map((r) => {
      const { child: _c, decoder: _d, partial: _p, offset: _o, tail: _t, stopRequested: _s, ...rest } = r;
      return rest;
    });
    try {
      writeJsonAtomic(this.paths.state, { version: 1, sessionOpened: this.sessionOpened, entries } satisfies Persisted);
    } catch { /* state is rebuilt from the process table on the next start */ }
  }
}

type GitInfo = { git: GitView; changed: Record<string, number> };

/** Branch, ahead, behind and changed files from one command. No optional locks: never contend with the user's git. */
async function readGit(repo: string): Promise<GitInfo> {
  const r = await runCapture('git', ['--no-optional-locks', '-C', repo, 'status', '--porcelain=v2', '--branch'], 15000);
  return r.code === 0 ? parseGitStatus(r.stdout) : { git: { branch: '?', ahead: 0, behind: 0, total: 0 }, changed: {} };
}

export function parseGitStatus(text: string): GitInfo {
  const value: GitInfo = { git: { branch: '?', ahead: 0, behind: 0, total: 0 }, changed: {} };
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (line.startsWith('# branch.head ')) value.git.branch = line.slice(14) === '(detached)' ? 'HEAD' : line.slice(14);
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) { value.git.ahead = Number(m[1]); value.git.behind = Number(m[2]); }
    } else if (/^[12u?] /.test(line)) {
      // The path follows a fixed number of fields: changed 8, renamed 9, unmerged 10, untracked 1.
      const skip = line[0] === '1' ? 8 : line[0] === '2' ? 9 : line[0] === 'u' ? 10 : 1;
      const path = line.split(' ').slice(skip).join(' ').split('\t')[0] ?? '';
      const top = path.replace(/"/g, '').split(/[\\/]/)[0] ?? '';
      value.git.total++;
      value.changed[top] = (value.changed[top] ?? 0) + 1;
    }
  }
  return value;
}

/** Windows named pipe (`\\.\pipe\...`) or a unix socket beside the run records. */
export function inputEndpoint(workspaceId: string, runDir: string, runId: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return join(runDir, `${runId}.sock`);
  return ['', '', '.', 'pipe', `onecrew-in-${workspaceId}-${runId}`].join(String.fromCharCode(92));
}

/** Appends the user's extra arguments to a script's command line. */
export const withArgs = (command: string, extra: string[]): string => (extra.length ? `${command} ${shellWords(extra)}` : command);

function readExit(file: string): { code: number | null; signal?: string | null; error?: string } | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as { code: number | null; signal?: string | null; error?: string };
  } catch {
    return null;
  }
}

function splitLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => (stripAnsi(l).trimEnd().split('\r').pop() ?? '').trimEnd())
    .filter(Boolean);
}

function cleanEnv(env: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v;
  return out;
}
