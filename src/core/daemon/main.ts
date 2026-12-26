/**
 * onecrewd: the per-workspace supervisor. It owns the running services, so closing a terminal does not end them.
 * Started on demand by the first `onecrew` command; exits after a long idle period with nothing running.
 */
import { createServer, connect } from 'node:net';
import type { Socket } from 'node:net';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, isAbsolute as isAbsolutePath, join as joinPath, relative as relativePath, resolve as resolvePath } from 'node:path';
import { bizLayout, fillTemplate, lintBusiness, listProducts, newDecision, newResearch, scaffoldProduct } from '../business/docs.ts';
import type { BizLayout } from '../business/docs.ts';
import { inventoryAssets } from '../business/assets.ts';
import { RunStore } from '../runs/store.ts';
import { answerAcross, pendingAcross } from '../agentpane/approvals.ts';
import { sessionBoard, sessionFileDiff } from '../agentpane/board.ts';
import { automationsView } from '../schedule/overview.ts';
import { PaneStore } from '../agentpane/sessions.ts';
import { runsEndpoint, runsStream } from '../runs/api.ts';
import { redact } from '../agentops/failures.ts';
import { dataHome, workspacePaths } from '../paths.ts';
import { ownWorkspace } from '../tenancy.ts';
import { AUTO_SYNC_MS, autoSync } from '../devicesync/cloud.ts';
import { readRelay, relayIn } from '../roles/relay.ts';
import { RoleStore } from '../roles/store.ts';
import { PROTOCOL_VERSION, createLineParser, encode } from '../protocol.ts';
import type { DaemonEvent, Message, Request } from '../protocol.ts';
import { readJson, writeJsonAtomic } from '../state.ts';
import { CONFIG_KEYS } from '../workspace.ts';
import type { Config } from '../workspace.ts';
import { Supervisor, VERSION } from './supervisor.ts';
import { WebHost, type Handover } from '../../web/server.ts';
import { updatePageApi } from '../../web/update-page.ts';
import { checkReleases, newest } from '../update/releases.ts';
import { WebTerminal } from '../../web/terminal.ts';
import { rolePagesApi } from '../../web/pages.ts';
import { onecrewEntry } from '../entry.ts';
import { repoRoot } from '../repo/api.ts';
import { readSchedule, lastRuns, stateDir, history } from '../schedule/run.ts';
import { recentNotices } from '../schedule/notify.ts';
import { jobAudit, jobUsage } from '../schedule/usage.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import { LedgerStore } from '../ledger/store.ts';
import { listBackground } from '../background.ts';
import { Observer, load as loadWatch, record as recordWatch, save as saveWatch, type Sample } from '../watch.ts';
import { execFileSync } from 'node:child_process';
import { callRepo, repoApi } from '../repo/api.ts';
import { repoPagesApi } from '../../web/repo-pages.ts';
import { modelsPageApi } from '../../web/models-page.ts';
import { QaRuns } from '../qa/runs.ts';
import { qaPageApi } from '../../web/qa-page.ts';
import { chatAppsApi } from '../../web/chat-apps-page.ts';
import { socialPageApi } from '../../web/social-page.ts';
import { opsPagesApi } from '../../web/ops-pages.ts';
import { CompanyView } from '../host/company-view.ts';
import { whereHere } from '../hub/where.ts';
import { jobsPageApi } from '../../web/jobs-page.ts';
import { testsPageApi } from '../../web/tests-page.ts';
import { setupPageApi } from '../../web/setup-page.ts';
import { chatPageApi } from '../../web/chat-page.ts';
import { answerForServer } from '../host/relay.ts';
import { workForServer } from '../host/remote-runs.ts';
import { pipelinePageApi } from '../../web/pipeline-page.ts';
import { sessionPageApi } from '../../web/session-page.ts';
import { companyPagesApi } from '../../web/company-pages.ts';
import { commandList } from '../../ui/commands.ts';
import { parseAgentSetting } from '../agents/providers.ts';

const IDLE_EXIT_MS = Number(process.env.ONECREW_IDLE_EXIT_MS ?? 15 * 60 * 1000);

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const root = arg('--workspace');
if (!root) {
  console.error('onecrewd: --workspace <dir> is required');
  process.exit(2);
}
const paths = workspacePaths(root);
try {
  ownWorkspace(paths.dir);
} catch (err) {
  // Another account's workspace folder: refuse before reading its token, sessions or logs (#267).
  console.error(`onecrewd: ${(err as Error).message}`);
  process.exit(2);
}

function log(text: string): void {
  try { appendFileSync(paths.daemonLog, `${new Date().toISOString()} ${redact(text)}\n`); } catch { /* logging must not stop the daemon */ }
}

/** A socket outside the workspace folder lives in a folder only this user may enter; anything else is refused. */
function privateSocketDir(): void {
  const dir = dirname(paths.endpoint);
  if (process.platform === 'win32' || dir === paths.dir) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${dir} is not a plain folder; remove it and start again`);
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error(`${dir} belongs to another user; remove it or set XDG_RUNTIME_DIR`);
  if ((st.mode & 0o077) !== 0) chmodSync(dir, 0o700);
}

const token = randomBytes(16).toString('hex');
const clients = new Set<Socket>();
const subscribers = new Set<Socket>();
let lastActivity = Date.now();

function broadcast(e: DaemonEvent): void {
  const line = encode(e);
  for (const s of subscribers) if (!s.destroyed) s.write(line);
}

const supervisor = new Supervisor(root, paths, broadcast);
/** The local web interface: 127.0.0.1 only, token sign-in; its main screen is the terminal itself. */
const rolePages = rolePagesApi({ root });
// The Git and Work map pages, through the repository API the `git` and `work` commands call.
const repoPages = repoPagesApi(root);
// The Quality, Releases and Settings pages: the verification record, the audit, the release flow and `configure` below.
const opsPages = opsPagesApi({ root, configure: (p) => configure(p) });
const testsPage = testsPageApi({ root });
// Scheduled jobs, through the schedule command itself.
const jobsPage = jobsPageApi({ root });
// The Models page, through the models and usage commands themselves.
const modelsPage = modelsPageApi({ root, store: () => new AgentOpsStore(join(dataHome(), 'agentops')) });
// Company posts: the accounts on the Connections page, through what the social command calls.
const socialPage = socialPageApi({ root });
const chatAppsPage = chatAppsApi({ root, home: dataHome() });
// Test cases and their runs, through what the qa command calls.
const qaPage = qaPageApi({ root });
// Releases: a version on its way through each environment, through what the release and qa commands call.
const pipelinePage = pipelinePageApi({ root });
// The People and Decisions pages, through the employee registry and decision register the company commands use.
const companyPages = companyPagesApi(root);
// Setup in the browser: the same setup the terminal runs, one question at a time.
const setupPage = setupPageApi({ root, reload: () => { supervisor.reloadConfig(); } });
// Agent sessions started and carried on from the page; the daemon runs each turn itself, as it does for the terminal.
const sessionPage = sessionPageApi({ root, run: (job) => supervisor.runAgent(job), running: async () => (await supervisor.status()).entries.filter((e) => e.state === 'running').map((e) => e.name) });
// The chat, and this computer's connection to the company's server.
const chatPage = chatPageApi({
  root, home: dataHome(),
  companions: () => Object.entries(supervisor.config.companions ?? {}).flatMap(([role, path]) => (path && existsSync(path) ? [{ root: path, label: role }] : [])),
});
const handoverFile = join(paths.dir, 'web-handover.json');
const updatePage = updatePageApi();
const web = new WebHost({
  update: () => newest(),
  landing: '/inbox',
  where: () => whereHere(),
  company: new CompanyView(dataHome()),
  // The web application (src/web/app) when it is built; the older pages otherwise.
  app: true,
  files: { ...socialPage.files, ...qaPage.files },
  screens: qaPage.screens,
  tapes: qaPage.tapes,
  terminal: new WebTerminal({ cwd: root, command: process.execPath, args: [onecrewEntry(), 'deck'] }),
  endpoints: {
    ...updatePage.endpoints,
    status: () => supervisor.status(),
    workspace: () => ({ root, companions: supervisor.config.companions ?? {} }),
    // Background work, merged into one list the terminal's `jobs` also reads: jobs, supervised processes and schedules.
    jobs: async () => {
      const s = await supervisor.status();
      let jobs: { id: string; at: string; paused?: boolean }[] = [];
      let last: Record<string, number> = {};
      try {
        const repo = repoRoot(root);
        jobs = readSchedule(repo).jobs;
        last = lastRuns(repo);
      } catch { /* schedules are optional here; the daemon's own entries are still served */ }
      return { entries: listBackground(s.entries, jobs, last, new QaRuns(root).list()) };
    },
    // Every command with its description, straight from the engine's own help, so the web can search what exists.
    commands: () => ({ commands: commandList() }),
    // Agent runs: the list, or one run with the events after `after`, so a browser that reconnects asks for what it missed.
    runs: runsEndpoint(new RunStore(root)),
    // What each scheduled job ran and spent, the same table `schedule usage` prints.
    jobusage: async (q) => {
      let repo: string;
      try { repo = repoRoot(root); } catch { return { jobs: [] }; }
      const days = Number(q.get('days') ?? 30);
      if (!Number.isFinite(days) || days <= 0) throw new Error('days must be a positive number');
      const ledger = new LedgerStore(new AgentOpsStore(join(dataHome(), 'agentops')).ledgerRoot(), 'schedule-usage');
      return { days, jobs: jobUsage(history(repo, 10_000), (await ledger.readAll()).records, Date.now(), days) };
    },
    // Every job run with what it changed and where it went, the same list `schedule audit` prints.
    jobaudit: (q) => {
      let repo: string;
      try { repo = repoRoot(root); } catch { return { runs: [] }; }
      const days = Number(q.get('days') ?? 30);
      if (!Number.isFinite(days) || days <= 0) throw new Error('days must be a positive number');
      return { days, runs: jobAudit(history(repo, 10_000), Date.now(), days).reverse().slice(0, 100) };
    },
    // What the scheduled jobs told the person, the same notices `schedule notices` lists.
    notices: () => {
      let repo: string;
      try { repo = repoRoot(root); } catch { return { notices: [] }; }
      return { notices: recentNotices(stateDir(repo)) };
    },
    // The requests waiting for a person in any workspace on this computer, so the page can show them.
    approvals: () => ({ approvals: pendingAcross(new PaneStore(root)) }),
    // Automations running, waiting and finished: the same rows the terminal's Agents overview shows.
    automations: () => automationsView(root),
    // Every agent session with its sub-agents, context and uncommitted files.
    // The role pages: Inbox, Briefings, Roles, Connections and Runs, read through the role service.
    ...rolePages.endpoints,
    ...repoPages.endpoints,
    ...opsPages.endpoints,
    ...testsPage.endpoints,
    ...jobsPage.endpoints,
    ...pipelinePage.endpoints,
    ...setupPage.endpoints,
    ...chatPage.endpoints,
    ...modelsPage.endpoints,
    ...socialPage.endpoints,
    ...chatAppsPage.endpoints,
    ...qaPage.endpoints,
    ...companyPages.endpoints,
    ...sessionPage.endpoints,
    // A project's or job's recent output, the same lines `logs <name> [lines]` prints.
    logs: (q) => {
      const name = q.get('name') ?? '';
      const n = Number(q.get('n') ?? 200);
      if (!/^[\w.:@/-]{1,120}$/.test(name)) throw new Error('name is required');
      if (!Number.isInteger(n) || n < 1 || n > 5000) throw new Error('n must be 1 to 5000');
      return { name, lines: supervisor.logs(name, n) };
    },
    // Every agent session, or with `id` and `file` one uncommitted file of that session's folder as a diff.
    sessions: async (q) => {
      const id = q.get('id');
      const file = q.get('file');
      if (id || file) {
        if (!id || !file) throw new Error('id and file go together');
        return sessionFileDiff(new PaneStore(root), id, file);
      }
      return { sessions: sessionBoard(new PaneStore(root), (await supervisor.status()).entries.filter((e) => e.state === 'running').map((e) => e.name)) };
    },
  },
  // A run followed live: `/api/runs/stream?id=<run>`; a client that reconnects sends Last-Event-ID and gets what it missed.
  streams: { runs: runsStream(new RunStore(root)) },
  // Writes the browser may make: start or restart a project, stop named entries. The same supervisor calls the terminal uses;
  // stopping needs an explicit confirm, and every call (done or refused) is written to the daemon log.
  actions: {
    ...updatePage.actions,
    ...rolePages.actions,
    ...repoPages.actions,
    ...opsPages.actions,
    ...testsPage.actions,
    ...pipelinePage.actions,
    ...setupPage.actions,
    ...chatPage.actions,
    ...modelsPage.actions,
    ...socialPage.actions,
    ...chatAppsPage.actions,
    ...qaPage.actions,
    ...jobsPage.actions,
    ...companyPages.actions,
    ...sessionPage.actions,
    // An answer to a waiting request: yes or no from a list, and the card's others from the open session; it needs the same confirm a stop does, and is written to the log.
    approve: {
      confirm: true,
      run: (body) => {
        if (typeof body.session !== 'string' || typeof body.answer !== 'string') throw new Error('session and answer are required');
        if (body.workspace !== undefined && typeof body.workspace !== 'string') throw new Error('workspace is the path of a workspace');
        return { answered: answerAcross(new PaneStore(root), body.workspace, body.session, body.answer, body.whole === true) };
      },
    },
    start: {
      run: (body) => {
        if (typeof body.project !== 'string' || !body.project) throw new Error('project is required');
        return supervisor.start({ project: body.project, extra: [] });
      },
    },
    // Restarting stops what runs first, so it needs the same confirm a stop does.
    restart: {
      confirm: true,
      run: (body) => {
        if (typeof body.project !== 'string' || !body.project) throw new Error('project is required');
        return supervisor.restart(body.project);
      },
    },
    stop: {
      confirm: true,
      run: (body) => {
        const names = body.names;
        if (!Array.isArray(names) || !names.length || !names.every((n) => typeof n === 'string')) throw new Error('names must be a list of entry names');
        return supervisor.stop(names as string[]);
      },
    },
  },
  audit: (e) => log(`web action ${e.action}: ${e.outcome}${e.detail ? ` (${e.detail})` : ''}`),
  log: (t) => log(t),
});
/**
 * The passive watch: one round samples every running entry (resident memory, restarts through its pid) and reads the
 * tail of each log, and records what it finds. It reads local state only. A paused watch skips the whole round.
 */
const watchFile = join(paths.dir, 'watch.json');
const observer = new Observer();
function residentMb(pid: number | null): number | undefined {
  if (!pid || process.platform === 'win32') return undefined;
  try { const kb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); return Number.isFinite(kb) ? kb / 1024 : undefined; } catch { return undefined; }
}
async function watchRound(lateMs = 0): Promise<{ added: number; paused: boolean }> {
  const rec = loadWatch(watchFile);
  if (rec.paused) return { added: 0, paused: true };
  const now = Date.now();
  const status = await supervisor.status();
  const running = status.entries.filter((e) => e.state === 'running');
  const samples: Sample[] = running.map((e) => ({ project: e.name, at: now, pid: e.childPid ?? e.pid, ...(residentMb(e.childPid ?? e.pid) !== undefined ? { rssMb: residentMb(e.childPid ?? e.pid)! } : {}), stallMs: lateMs }));
  const logs = status.entries.map((e) => ({ project: e.name, file: join(paths.logs, `${e.name.replace(/[^a-zA-Z0-9._-]/g, '-')}.log`), lines: supervisor.logs(e.name, 200) })).filter((l) => l.lines.length);
  const result = recordWatch(rec, observer.observe(samples, logs, [], now), now);
  saveWatch(watchFile, result.rec);
  return { added: result.added, paused: false };
}
function scheduleWatch(): void {
  const every = Math.max(10, loadWatch(watchFile).intervalSec) * 1000;
  const due = Date.now() + every;
  setTimeout(() => {
    void watchRound(Math.max(0, Date.now() - due)).catch((e) => log(`watch round failed: ${String(e)}`)).finally(scheduleWatch);
  }, every).unref();
}

/** Resolves once recovery has verified every process recorded by the previous daemon. */
let ready: Promise<void> = Promise.resolve();

type Handler = (params: never, socket: Socket) => Promise<unknown> | unknown;

const handlers: Record<string, Handler> = {
  ping: () => 'pong',
  status: () => supervisor.status(),
  subscribe: (_p: never, s: Socket) => { subscribers.add(s); return true; },
  unsubscribe: (_p: never, s: Socket) => { subscribers.delete(s); return true; },
  start: (p: Parameters<Supervisor['start']>[0]) => supervisor.start(p),
  startFailed: (p: Parameters<Supervisor['startFailed']>[0]) => supervisor.startFailed(p),
  runTask: (p: Parameters<Supervisor['runTask']>[0]) => supervisor.runTask(p),
  runCheck: (p: { flags: string[]; env?: Record<string, string | undefined> }) => supervisor.runCheck(p.flags, p.env),
  runCommand: (p: Parameters<Supervisor['runCommand']>[0]) => supervisor.runCommand(p),
  runAgent: (p: Parameters<Supervisor['runAgent']>[0]) => supervisor.runAgent(p),
  scripts: (p: { project?: string }) => supervisor.scripts(p?.project),
  runScript: (p: Parameters<Supervisor['runScript']>[0]) => supervisor.runScript(p),
  reloadConfig: () => { supervisor.reloadConfig(); return supervisor.config; },
  stop: (p: { names: string[] }) => supervisor.stop(p.names),
  stopAll: () => supervisor.stop(supervisor.runningNames()),
  send: async (p: { project: string; text: string }) => { await supervisor.send(p.project, p.text); return true; },
  mute: (p: { names: string[]; muted: boolean }) => { for (const n of p.names) supervisor.mute(n, p.muted); return true; },
  logs: (p: { name: string; n: number }) => supervisor.logs(p.name, p.n),
  logTime: (p: { name: string; text: string; later?: number }) => supervisor.logTime(p.name, p.text, p.later),
  describe: (p: { project: string }) => supervisor.describe(p.project),
  choices: (p: { project: string }) => supervisor.choices(p.project),
  answerFor: (p: { param: string; value: string }) => supervisor.answerFor(p.param, p.value),
  links: (p: { project: string }) => supervisor.linksOf(p.project),
  reloadKeys: (p: { project: string }) => supervisor.reloadKeys(p.project),
  rebuildArg: () => supervisor.rebuildArg(),
  leftovers: () => supervisor.leftovers(),
  cleanup: (p: { confirm: boolean }) => supervisor.cleanup(p.confirm),
  config: (p: { action: 'get' | 'set' | 'unset' | 'list'; key?: string; value?: string }) => configure(p),
  // Business and digital-asset operations live in the engine, so every client (terminal now, desktop and web later)
  // calls the same code instead of re-implementing it.
  workspace: () => ({ root, companions: supervisor.config.companions ?? {} }),
  // The local web is hosted here, so it lives exactly as long as the engine it shows, and `onecrew ui stop`
  // works from any terminal. It serves the same views the terminal reads, never more.
  watchScan: () => watchRound(),
  webStart: (p: { port?: number }) => web.start(p?.port),
  webStop: () => web.stop(),
  webInfo: () => web.info(),
  bizSummary: () => listProducts(biz(), new Date(), staleDays()),
  bizCheck: () => lintBusiness(biz(), new Date(), staleDays()),
  bizNewProduct: (p: { slug: string; name?: string; owner?: string }) => scaffoldProduct(biz(), p.slug, { ...p, today: new Date() }),
  bizNewDecision: (p: { product: string; title: string }) => newDecision(biz(), p.product, p.title, new Date()),
  bizNewResearch: (p: { product: string; title: string; owner?: string }) => newResearch(biz(), p.product, p.title, new Date(), p.owner),
  bizFill: (p: { file: string; values: Record<string, string> }) => fillTemplate(readFileSync(insideBusiness(p.file), 'utf8'), p.values),
  bizRunModel: (p: { product: string; model?: string; env?: Record<string, string | undefined> }) => runModel(p.product, p.model, p.env),
  assets: () => {
    const v = supervisor.config.companions?.visuals;
    if (!v) throw new Error('this workspace has no visuals companion; set one with: onecrew init --visuals <path>');
    return inventoryAssets(v);
  },
  initialAutoStart: () => {
    const decision = supervisor.initialAutoStart();
    log(`auto-start ${decision.start ? `yes (${decision.names.join(', ')})` : 'no'}: ${decision.reason}`);
    return decision;
  },
  shutdown: async (p: { stopServices?: boolean; endSession?: boolean; keepWeb?: boolean }) => {
    const stopped = p?.stopServices ? await supervisor.stop(supervisor.runningNames()) : [];
    if (p?.endSession) supervisor.endSession();
    // The next daemon opens the same address for the same signed-in pages. The file is for this account only, like the
    // daemon's own token beside it, and it is read once.
    const kept = p?.keepWeb ? web.handOver() : undefined;
    if (kept) writeJsonAtomic(handoverFile, { at: Date.now(), ...kept }, 0o600);
    setTimeout(() => void exit(0), 100);
    return { stopped, leftRunning: supervisor.runningNames() };
  },
};

// The repository engine (standards, work, toolbox, git, GitHub, tests) on the workspace root, under the same method
// names the command line calls in-process.
for (const name of Object.keys(repoApi)) handlers[name] = (p: never) => callRepo(root as string, name, p);

function biz(): BizLayout {
  const b = supervisor.config.companions?.business;
  if (!b) throw new Error('this workspace has no business companion; set one with: onecrew init --business <path>');
  if (!existsSync(b)) throw new Error(`the business companion ${b} does not exist; create it with: onecrew init --business ${b} --create`);
  return bizLayout(b);
}

function staleDays(): number {
  return supervisor.config.staleDays ?? 90;
}

/** A path given by a client, resolved inside the business repository and refused if it escapes it. */
function insideBusiness(file: string): string {
  const base = biz().root;
  const full = resolvePath(base, file);
  const rel = relativePath(base, full);
  if (rel.startsWith('..') || isAbsolutePath(rel)) throw new Error(`${file} is outside the business repository`);
  return full;
}

async function runModel(product: string, model: string | undefined, env?: Record<string, string | undefined>) {
  const summary = listProducts(biz(), new Date(), staleDays()).find((s) => s.slug === product);
  if (!summary) throw new Error(`no product '${product}'`);
  const name = model ?? summary.models[0];
  if (!name || !summary.models.includes(name)) {
    throw new Error(summary.models.length ? `models of ${product}: ${summary.models.join(', ')}` : `${product} has no finance models (finance/*.py, *.mjs, *.js, *.ts)`);
  }
  const dir = joinPath(summary.dir, 'finance');
  const runner = name.endsWith('.py') ? (process.platform === 'win32' ? 'python' : 'python3') : 'node';
  return supervisor.runCommand({ name: `${product}:${name.replace(/\.[^.]+$/, '')}`, dir, command: `${runner} ${name}`, env });
}

function configure(p: { action: 'get' | 'set' | 'unset' | 'list'; key?: string; value?: string }): unknown {
  const cfg: Config = { ...supervisor.config };
  if (p.action === 'list') return cfg;
  const key = p.key ?? '';
  const isReload = key.startsWith('reloadKeys.');
  const isOptions = key.startsWith('startOptions.');
  if (!isReload && !isOptions && !(CONFIG_KEYS as readonly string[]).includes(key)) {
    throw new Error(`unknown setting '${key}'. Settings: ${CONFIG_KEYS.join(', ')}, reloadKeys.<project>, startOptions.<project>`);
  }
  if (p.action === 'get') {
    if (isReload) return cfg.reloadKeys?.[key.slice(11)] ?? null;
    if (isOptions) return cfg.startOptions?.[key.slice(13)] ?? null;
    return (cfg as Record<string, unknown>)[key] ?? null;
  }
  const bag = cfg as Record<string, unknown>;
  if (p.action === 'unset') {
    if (isReload) { const r = { ...(cfg.reloadKeys ?? {}) }; delete r[key.slice(11)]; cfg.reloadKeys = r; }
    else if (isOptions) { const o = { ...(cfg.startOptions ?? {}) }; delete o[key.slice(13)]; cfg.startOptions = o; }
    else delete bag[key];
  } else {
    const v = p.value ?? '';
    if (isOptions) {
      cfg.startOptions = { ...(cfg.startOptions ?? {}), [key.slice(13)]: v.split(/\s+/).filter(Boolean) };
    } else if (key === 'autoStart') {
      const names = v.split(',').map((s) => s.trim()).filter(Boolean);
      const known = new Set(supervisor.projects().map((x) => x.name));
      const bad = names.filter((n) => !known.has(n));
      if (bad.length) throw new Error(`unknown project(s): ${bad.join(', ')}; known: ${[...known].join(', ')}`);
      cfg.autoStart = names;
    } else if (key === 'autoStartOnOpen') {
      cfg.autoStartOnOpen = /^(1|true|yes|on)$/i.test(v);
    } else if (isReload) {
      const [reload = 'r', full = 'R'] = v.split(',').map((s) => s.trim());
      cfg.reloadKeys = { ...(cfg.reloadKeys ?? {}), [key.slice(11)]: { reload, full } };
    } else if (key === 'defaultProjects') {
      cfg.defaultProjects = v.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (key === 'agent') {
      // Records which agent and how it signs in; never a key (anything else, a key included, is refused).
      cfg.agent = parseAgentSetting(v, cfg.agent);
    } else if (key === 'autoDash') {
      cfg.autoDash = /^(1|true|yes|on)$/i.test(v);
    } else if (key === 'graceMs') {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new Error('graceMs must be a number of milliseconds');
      cfg.graceMs = n;
    } else {
      bag[key] = v;
    }
  }
  writeJsonAtomic(paths.config, cfg);
  supervisor.reloadConfig();
  return supervisor.config;
}

function onConnection(socket: Socket): void {
  let authed = false;
  clients.add(socket);
  const parse = createLineParser((m: Message) => {
    lastActivity = Date.now();
    const req = m as unknown as Request;
    const reply = (msg: Message) => { if (!socket.destroyed) socket.write(encode(msg)); };
    if (typeof req.method !== 'string') return;
    if (req.method === 'hello') {
      const p = req.params as { token?: string; protocol?: number } | undefined;
      if (p?.token !== token) { reply({ id: req.id, ok: false, error: 'bad token' }); socket.end(); return; }
      authed = true;
      reply({ id: req.id, ok: true, result: { protocol: PROTOCOL_VERSION, version: VERSION, pid: process.pid, root } });
      return;
    }
    if (!authed) { reply({ id: req.id, ok: false, error: 'not authenticated' }); socket.end(); return; }
    const h = handlers[req.method];
    if (!h) { reply({ id: req.id, ok: false, error: `unknown method '${req.method}'` }); return; }
    // Nothing is answered until recovery has checked every recorded process against reality.
    ready
      .then(() => h(req.params as never, socket))
      .then((result) => reply({ id: req.id, ok: true, result }))
      .catch((err: Error) => reply({ id: req.id, ok: false, error: err.message }));
  });
  socket.on('data', parse);
  socket.on('close', () => { clients.delete(socket); subscribers.delete(socket); });
  socket.on('error', () => { clients.delete(socket); subscribers.delete(socket); });
}

const server = createServer(onConnection);

async function exit(code: number): Promise<void> {
  supervisor.shutdown();
  for (const s of clients) s.destroy();
  server.close();
  try { rmSync(paths.daemonInfo, { force: true }); } catch { /* ignore */ }
  log(`exit ${code}`);
  process.exit(code);
}

function probe(): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect(paths.endpoint);
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

async function listen(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(paths.endpoint, () => { server.off('error', reject); resolve(); });
  }).catch(async (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      if (await probe()) { log('another daemon is already listening; exiting'); process.exit(0); }
      if (process.platform !== 'win32') { rmSync(paths.endpoint, { force: true }); return listen(); }
    }
    throw err;
  });
}

try {
  privateSocketDir();
  await listen();
} catch (err) {
  // The client's error names this log, so the reason must be here.
  log(`could not listen on ${paths.endpoint}: ${(err as Error).stack ?? String(err)}`);
  process.exit(1);
}
writeJsonAtomic(paths.daemonInfo, { pid: process.pid, token, endpoint: paths.endpoint, version: VERSION, startedAt: Date.now(), root }, 0o600);
log(`listening on ${paths.endpoint} pid ${process.pid} root ${root}`);
ready = supervisor.init();
await ready;
log('ready');
const handed = readJson<(Handover & { at: number }) | undefined>(handoverFile, undefined);
rmSync(handoverFile, { force: true });
if (handed && Date.now() - handed.at < 2 * 60_000) await web.start(handed.port, handed).catch((e: Error) => log(`the web page could not carry on: ${e.message}`));
// Looks for a new version once a day; every terminal and page of this computer reads what it found.
setTimeout(() => void checkReleases(), 30_000).unref();
setInterval(() => void checkReleases(), 60 * 60_000).unref();
answerForServer(root, dataHome(), log);
workForServer(root, dataHome(), { view: pipelinePage.view, log, actions: Object.fromEntries(Object.entries({ ...pipelinePage.actions, ...qaPage.actions, ...rolePages.actions }).map(([n, a]) => [n, (b) => a.run(b)])) });
scheduleWatch();

// Device sync on its own, when the person turned it on and this process has the passphrase. A failure is logged once
// per sync period, not every minute, and a later round tries again.
let syncFailedAt = 0;
setInterval(() => {
  try {
    const r = autoSync(dataHome(), process.env, Date.now());
    if (r.startsWith('synced')) log(`device sync ${r}`);
  } catch (err) {
    if (Date.now() - syncFailedAt > AUTO_SYNC_MS) { syncFailedAt = Date.now(); log(`device sync failed: ${(err as Error).message}`); }
  }
}, 60000).unref();

// Role results from runners, when the person named a relay folder: read every minute; a file that cannot be read is
// logged once until it changes.
const relayLogged = new Set<string>();
setInterval(() => {
  try {
    const store = new RoleStore(root);
    if (!readRelay(store).folder) return;
    const r = relayIn(store, Date.now());
    if (r.files) log(`role results from runners: ${r.findings} findings, ${r.items} Inbox items, ${r.runs} runs`);
    for (const e of r.errors) if (!relayLogged.has(e)) { relayLogged.add(e); log(`role results not read: ${e}`); }
  } catch (err) { log(`role relay failed: ${(err as Error).message}`); }
}, 60000).unref();

setInterval(() => {
  // The workspace folder is gone (a deleted temporary folder, an unmounted drive): nothing is left to serve.
  if (!existsSync(root)) { log('workspace folder is gone; exiting'); void exit(0); return; }
  if (clients.size === 0 && !supervisor.hasRunning() && !web.info().running && Date.now() - lastActivity > IDLE_EXIT_MS) {
    log('idle; exiting');
    void exit(0);
  }
}, 60000).unref();

process.on('SIGTERM', () => void exit(0));
process.on('SIGINT', () => void exit(0));
process.on('uncaughtException', (err) => { log(`uncaught ${err.stack ?? err.message}`); });
process.on('unhandledRejection', (err) => { log(`unhandled ${String(err)}`); });
void dirname;
