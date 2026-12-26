/**
 * `DevEnvironmentPort`: what a caller can ask of a development environment, whatever runs it. The toolchain adapter
 * discovers each ecosystem's own start command, refuses to run anything in a repository nobody has trusted, says which
 * tool is missing (with the command to get it) before running anything, and records whether a command has ever worked:
 * a discovered command is `unverified` until it has run.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readRecord } from './state.ts';
import { delimiter, dirname, join } from 'node:path';
import { allow, allowed } from './trust.ts';

export type Verified = 'unverified' | 'verified' | 'failed';
export type Why = 'missing-tool' | 'needs-trust' | 'unknown-project' | 'not-running';
export type Res<T> = { ok: true; value: T } | { ok: false; reason: Why; message: string };
export interface Status { name: string; running: boolean; pid: number | null; verified: Verified; command: string }

export interface DevEnvironmentPort {
  start(name: string): Promise<Res<Status>>;
  stop(name: string): Promise<Res<Status>>;
  restart(name: string): Promise<Res<Status>>;
  rebuild(name: string): Promise<Res<Status>>;
  status(name: string): Promise<Res<Status>>;
  logs(name: string, lines: number): Promise<Res<string[]>>;
  sendInput(name: string, text: string): Promise<Res<void>>;
  mute(name: string, muted: boolean): Promise<Res<void>>;
  health(name: string): Promise<Res<{ healthy: boolean; detail: string }>>;
  ready(name: string): Promise<Res<boolean>>;
}

export interface Proc {
  pid: number | null;
  write(text: string): void;
  kill(): void;
  /** Called for every output line. */
  onLine(cb: (line: string) => void): void;
  onExit(cb: (code: number | null) => void): void;
}
export type Spawner = (command: string, cwd: string) => Proc;

export interface DevProject { name: string; command: string; toolchain: string; cwd: string }

/** The command that starts each ecosystem's dev loop, read from the files that reveal it. */
export function discover(root: string): DevProject[] {
  const has = (f: string): boolean => existsSync(join(root, f));
  const out: DevProject[] = [];
  if (has('package.json')) {
    let scripts: Record<string, string> = {};
    try { scripts = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {}; } catch { /* an unreadable package.json has no scripts to offer */ }
    const script = ['dev', 'start'].find((s) => scripts[s]);
    const runner = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lock') || has('bun.lockb') ? 'bun' : 'npm';
    if (script) out.push({ name: 'node', command: `${runner} run ${script}`, toolchain: 'node', cwd: '.' });
  }
  if (has('pubspec.yaml')) out.push({ name: 'flutter', command: 'flutter run', toolchain: 'flutter', cwd: '.' });
  if (['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'].some(has)) out.push({ name: 'docker', command: 'docker compose up', toolchain: 'docker', cwd: '.' });
  if (has('go.mod')) out.push({ name: 'go', command: 'go run .', toolchain: 'go', cwd: '.' });
  if (has('Cargo.toml')) out.push({ name: 'rust', command: 'cargo run', toolchain: 'rust', cwd: '.' });
  if (has('manage.py')) out.push({ name: 'django', command: 'python manage.py runserver', toolchain: 'python', cwd: '.' });
  // A project's own entries win over a discovered one with the same name.
  const file = join(root, '.onecrew', 'dev.json');
  if (existsSync(file)) {
    const own = (JSON.parse(readFileSync(file, 'utf8')) as { projects?: Record<string, { command: string; cwd?: string; toolchain?: string }> }).projects ?? {};
    for (const [name, p] of Object.entries(own)) {
      const i = out.findIndex((x) => x.name === name);
      const entry = { name, command: p.command, toolchain: p.toolchain ?? 'custom', cwd: p.cwd ?? '.' };
      if (i >= 0) out[i] = entry; else out.push(entry);
    }
  }
  return out;
}

/** The command to run to get a missing tool, by the tool's name. */
const INSTALL: Record<string, string> = {
  npm: 'install Node.js from https://nodejs.org', pnpm: 'npm install -g pnpm', yarn: 'npm install -g yarn', bun: 'install Bun from https://bun.sh',
  flutter: 'install the Flutter SDK from https://docs.flutter.dev/get-started/install', docker: 'install Docker Desktop or Docker Engine from https://docs.docker.com/get-docker',
  go: 'install Go from https://go.dev/dl', cargo: 'install Rust with rustup from https://rustup.rs', python: 'install Python from https://www.python.org/downloads',
};

export const toolOf = (command: string): string => command.trim().split(/\s+/)[0] ?? '';

interface Config { verified?: Record<string, { command: string; verified: Verified; at: number }> }

export interface AdapterDeps { root: string; spawn: Spawner; which: (tool: string) => boolean; now?: () => number; settleMs?: number }

interface Live { proc: Proc; lines: string[]; muted: boolean; sawLine: boolean; exited: boolean }

export class ToolchainAdapter implements DevEnvironmentPort {
  private readonly d: AdapterDeps;
  private readonly live = new Map<string, Live>();
  constructor(deps: AdapterDeps) { this.d = deps; }

  private cfgPath(): string { return join(this.d.root, '.onecrew', 'dev.json'); }
  private cfg(): Config { try { return JSON.parse(readFileSync(this.cfgPath(), 'utf8')) as Config; } catch { return {}; } }
  private save(c: Config): void {
    const p = this.cfgPath();
    const prev = existsSync(p) ? readRecord<object>(p, {}) : {};
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, `${JSON.stringify({ ...prev, ...c }, null, 2)}\n`);
  }
  private commands(): string[] { return devCommands(this.d.root); }
  trusted(): boolean { return allowed(this.d.root, 'dev', this.commands()); }
  /** Records that the person allows this repository's commands to run. */
  trust(): void { allow(this.d.root, 'dev', this.commands()); }
  projects(): DevProject[] { return discover(this.d.root); }
  verifiedOf(p: DevProject): Verified { const v = this.cfg().verified?.[p.name]; return v && v.command === p.command ? v.verified : 'unverified'; }

  private mark(p: DevProject, verified: Verified): void {
    const c = this.cfg();
    this.save({ verified: { ...(c.verified ?? {}), [p.name]: { command: p.command, verified, at: (this.d.now ?? Date.now)() } } });
  }
  private project(name: string): DevProject | null { return this.projects().find((p) => p.name === name) ?? null; }
  private view(p: DevProject): Status {
    const l = this.live.get(p.name);
    return { name: p.name, running: !!l && !l.exited, pid: l && !l.exited ? l.proc.pid : null, verified: this.verifiedOf(p), command: p.command };
  }
  private unknown(name: string): Res<never> { return { ok: false, reason: 'unknown-project', message: `no project named '${name}'. Known: ${this.projects().map((p) => p.name).join(', ') || 'none'}` }; }
  private idle(name: string): Res<never> { return { ok: false, reason: 'not-running', message: `${name} is not running` }; }

  async start(name: string): Promise<Res<Status>> {
    const p = this.project(name);
    if (!p) return this.unknown(name);
    if (!this.trusted()) return { ok: false, reason: 'needs-trust', message: `this repository's commands have not been trusted yet. Read them (onecrew dev), then allow them: onecrew trust` };
    const tool = toolOf(p.command);
    if (!this.d.which(tool)) return { ok: false, reason: 'missing-tool', message: `${tool} is not installed, so '${p.command}' was not run. To get it: ${INSTALL[tool] ?? `install ${tool}`}` };
    const running = this.live.get(name);
    if (running && !running.exited) return { ok: true, value: this.view(p) };
    const proc = this.d.spawn(p.command, join(this.d.root, p.cwd));
    const l: Live = { proc, lines: [], muted: false, sawLine: false, exited: false };
    this.live.set(name, l);
    proc.onLine((line) => { l.sawLine = true; l.lines.push(line); if (l.lines.length > 1000) l.lines.shift(); });
    proc.onExit((code) => { l.exited = true; this.mark(p, code === 0 || code === null ? 'verified' : 'failed'); });
    // A command that is still alive after it printed something has worked: the first run is the verification.
    setTimeout(() => { if (!l.exited && l.sawLine && this.verifiedOf(p) === 'unverified') this.mark(p, 'verified'); }, this.d.settleMs ?? 0).unref?.();
    return { ok: true, value: this.view(p) };
  }

  async stop(name: string): Promise<Res<Status>> {
    const p = this.project(name);
    if (!p) return this.unknown(name);
    const l = this.live.get(name);
    if (l && !l.exited) { l.proc.kill(); l.exited = true; }
    return { ok: true, value: this.view(p) };
  }
  async restart(name: string): Promise<Res<Status>> { const s = await this.stop(name); return s.ok ? this.start(name) : s; }
  async rebuild(name: string): Promise<Res<Status>> { return this.restart(name); }
  async status(name: string): Promise<Res<Status>> { const p = this.project(name); return p ? { ok: true, value: this.view(p) } : this.unknown(name); }
  async logs(name: string, lines: number): Promise<Res<string[]>> { if (!this.project(name)) return this.unknown(name); return { ok: true, value: (this.live.get(name)?.lines ?? []).slice(-lines) }; }
  async sendInput(name: string, text: string): Promise<Res<void>> {
    if (!this.project(name)) return this.unknown(name);
    const l = this.live.get(name);
    if (!l || l.exited) return this.idle(name);
    l.proc.write(text.endsWith('\n') ? text : `${text}\n`);
    return { ok: true, value: undefined };
  }
  async mute(name: string, muted: boolean): Promise<Res<void>> {
    if (!this.project(name)) return this.unknown(name);
    const l = this.live.get(name);
    if (!l) return this.idle(name);
    l.muted = muted;
    return { ok: true, value: undefined };
  }
  isMuted(name: string): boolean { return this.live.get(name)?.muted === true; }
  async health(name: string): Promise<Res<{ healthy: boolean; detail: string }>> {
    if (!this.project(name)) return this.unknown(name);
    const l = this.live.get(name);
    const up = !!l && !l.exited;
    return { ok: true, value: { healthy: up, detail: up ? 'the process is running' : 'the process is not running' } };
  }
  async ready(name: string): Promise<Res<boolean>> {
    if (!this.project(name)) return this.unknown(name);
    const l = this.live.get(name);
    return { ok: true, value: !!l && !l.exited && l.sawLine };
  }
}

export const DEV_HELP = `onecrew dev                 the dev command found for each ecosystem, and whether it has ever worked
onecrew trust               allow this repository's commands to run
Add your own in .onecrew/dev.json: { "projects": { "api": { "command": "make dev", "cwd": "services/api" } } }`;

/** Looks a tool up on PATH without running it. */
export function onPath(tool: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : [''];
  return (env.PATH ?? '').split(delimiter).some((d) => d && exts.some((e) => existsSync(join(d, tool + e))));
}

/** The dev commands `onecrew trust` lists and allows. */
export const devCommands = (root: string): string[] => discover(root).map((p) => `${p.command}   (in ${p.cwd})`);

/** `onecrew dev`. Running a project needs the engine, so this verb only reads. */
export function devCommand(args: string[], root: string, out: (t: string) => void, which: (t: string) => boolean = onPath): number {
  const a = new ToolchainAdapter({ root, which, spawn: () => { throw new Error('onecrew dev does not run projects'); } });
  if (args[0] && args[0] !== 'list') { out(DEV_HELP); return 2; }
  const ps = a.projects();
  if (!ps.length) { out('No dev command found. Add one in .onecrew/dev.json (onecrew dev --help).'); return 0; }
  out(a.trusted() ? 'Allowed: these commands may run.' : 'Not allowed yet: nothing runs until you say so (onecrew trust).');
  for (const p of ps) {
    const tool = toolOf(p.command);
    out(`${p.name.padEnd(8)} ${p.command.padEnd(24)} ${a.verifiedOf(p).padEnd(10)} ${which(tool) ? 'tool found' : `tool missing: ${INSTALL[tool] ?? `install ${tool}`}`}`);
  }
  return 0;
}
