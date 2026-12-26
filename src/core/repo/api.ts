/**
 * The repository engine API: standards kit, session continuity, toolbox, git and GitHub, and tests, as one table of
 * methods that take plain JSON and return plain JSON. The daemon serves the same table over its socket (`repo.*`
 * methods), and the command line calls it in-process, so `onecrew standards check` works in CI and in git hooks where no
 * daemon runs. Every client (terminal now, desktop and web later) gets the same behavior because there is one copy.
 *
 * Capabilities stay separable: each group below calls only its own module, and `CAPABILITIES` names which methods
 * belong to which capability.
 */
import { clean, deps, health } from '../tools/upkeep.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { sep, relative, join, resolve } from 'node:path';
import * as g from '../git/git.ts';
import * as gh from '../git/github.ts';
import type { Gh } from '../git/github.ts';
import { prUpdates } from '../git/updates.ts';
import { findStandardsRoot, runChecks } from '../standards/checks.ts';
import type { RunReport, Tier } from '../standards/checks.ts';
import { ACTIONS, detectExisting, installStandards, standardsStatus } from '../standards/install.ts';
import type { Action } from '../standards/install.ts';
import { checkSteps } from '../testing/steps.ts';
import { PACKS, PRESETS, applyPreset, defaultOptions, loadOptions, saveOptions } from '../standards/options.ts';
import type { PackId, Preset, StandardsOptions, Step } from '../standards/options.ts';
import { changeBase, changeFingerprint } from '../evidence/ledger.ts';
import { allTestFiles, coverageFloor, readCoverage, type Coverage } from '../testing/affected.ts';
import { readLedger, type Ledger } from '../testing/ledger.ts';
import { defaultJobs, Passes } from '../testing/passes.ts';
import { gaps, ledgerFile, openLedger, sinceLast } from '../testing/repeat.ts';
import { testReport } from '../testing/report.ts';
import * as t from '../testing/tests.ts';
import type { Selection } from '../testing/tests.ts';
import { audit, governance, pause, repoMap, review, standup, todos } from '../tools/toolbox.ts';
import { insights } from '../tools/insights.ts';
import type { PauseInput, ToolCtx } from '../tools/toolbox.ts';
import type { Report } from '../tools/report.ts';
import { currentSession, lastCheck, recordCheck, sessionBrief, storeFor, treeKey, writeHandoff, writeSnapshot } from '../work/brief.ts';
import { startBackground } from '../standards/background.ts';
import { onecrewEntry } from '../entry.ts';
import type { HandoffInput } from '../work/brief.ts';
import { recommend } from '../work/next.ts';
import { fetchGithub, ghExec } from '../work/sources.ts';
import { linkIssue, linkPull, publishTask, syncGithubBoth, syncTasksFile, unsent } from '../work/tasks.ts';
import * as ops from '../work/ops.ts';
import { sharedClaims } from '../work/shared-claims.ts';
import type { Actor } from '../work/ops.ts';
import { WorkError, openItems, safeText } from '../work/store.ts';
import { OPEN } from '../work/model.ts';
import type { Item } from '../work/model.ts';
import { discoverProjects, loadConfig } from '../workspace.ts';
import { workspacePaths } from '../paths.ts';

/** Who is acting. Clients send it; the default is a person at a terminal. */
export interface Who { session?: string; agent?: string }

/** The repository a command acts on: the folder with the standards kit, else the git top level, else the folder. */
export function repoRoot(from: string): string {
  const dir = resolve(from);
  return findStandardsRoot(dir) ?? g.topLevel(dir) ?? dir;
}

const options = (root: string): StandardsOptions | null => loadOptions(root);

function actor(root: string, who: Who | undefined): Actor {
  return { session: who?.session ?? currentSession(root), agent: who?.agent ?? 'human' };
}

function ctx(root: string, who?: Who): ToolCtx {
  const a = actor(root, who);
  return { root, o: options(root), session: a.session, agent: a.agent, projects: projects(root) };
}

function projects(root: string): { name: string; dir: string }[] {
  // Relative: these folders end up in committed files, where one machine's path means nothing.
  return discoverProjects(root, {}).map((p) => ({ name: p.name, dir: relative(root, p.dir).split(sep).join('/') || '.' }));
}

/**
 * The folder a project's git view runs in, and the path scope inside it. No project names the workspace repository; a
 * project inside the repository is a scope of it (the same repository, seen from its folder); a project that is its own
 * repository (an extra project, a companion) is a folder with no scope.
 */
function gitDir(root: string, project?: string): { dir: string; scope?: string } {
  if (!project) return { dir: root };
  const found = discoverProjects(root, loadConfig(workspacePaths(root).config)).find((p) => p.name === project);
  if (!found) throw new g.GitError(`no project '${project}' in this workspace`);
  const top = g.topLevel(found.dir);
  if (!top) throw new g.GitError(`the project '${project}' (${found.dir}) is not in a git repository`);
  // A git pathspec is always forward slashes, whatever the platform's separator is.
  return top === found.dir ? { dir: found.dir } : { dir: top, scope: relative(top, found.dir).split(sep).join('/') || undefined };
}

/** gh, pointed at this repository's origin whatever folder the process runs in. */
function ghFor(root: string): Gh {
  return (args, input) => gh.ghCli([...args.slice(0, 2), '-R', remoteRepo(root), ...args.slice(2)], input);
}

/** owner/name of origin, so gh acts on this repository whatever folder the process runs in. */
function remoteRepo(root: string): string {
  const url = (() => { try { return g.runGit(root, ['remote', 'get-url', 'origin']).trim(); } catch { return ''; } })();
  const m = /github\.com[:/]+([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url);
  if (!m?.[1]) throw new g.GitError('this repository is not on GitHub: its origin remote is missing or somewhere else (git remote -v shows it)');
  return m[1];
}

// ---- standards ----------------------------------------------------------------------------------------------------

export interface InstallParams {
  preset?: Exclude<Preset, 'custom'>;
  packs?: PackId[];
  actions?: Partial<Record<PackId, Action>>;
  forbidAgentSignatures?: boolean;
  project?: string;
  steps?: { fast: Step[]; full: Step[]; pr: Step[] };
}

/** The options an install would use: the saved ones, changed by what was asked. */
export function planOptions(root: string, p: InstallParams): StandardsOptions {
  let o = options(root) ?? defaultOptions(p.project ?? (root.split(/[\\/]/).pop() || 'project'), p.preset ?? 'standard');
  if (p.preset) o = applyPreset(o, p.preset);
  if (p.packs) o = { ...o, preset: 'custom', packs: [...new Set(p.packs)].filter((x) => PACKS.some((k) => k.id === x)) };
  if (p.forbidAgentSignatures !== undefined) o = { ...o, forbidAgentSignatures: p.forbidAgentSignatures };
  if (p.steps) o = { ...o, steps: p.steps };
  return o;
}

const SETTABLE: Record<string, 'bool' | 'string' | 'number' | 'list'> = {
  forbidAgentSignatures: 'bool', agentPointers: 'bool', sessionHook: 'bool', slowChecks: 'string', approvalGate: 'bool', commitOnlyWhenAsked: 'bool', docsImpact: 'bool', directToBase: 'bool', sensitive: 'bool',
  baseBranch: 'string', onecrewCommand: 'string', workDir: 'string', rulesBudgetBytes: 'number',
  boundaryTerms: 'list', ruleEnforcers: 'list', ruleEnforcersCommand: 'string', 'work.source': 'string', 'work.repo': 'string', 'work.labels': 'list', 'work.assignee': 'string', 'work.markdownFile': 'string',
  'tests.retries': 'number', 'tests.timeoutMinutes': 'number', 'tests.escalate': 'list', 'tests.untested': 'list', 'tests.steps': 'number', 'tests.rotate': 'number', 'tests.jobs': 'number', 'tests.e2e.needs': 'list', 'tests.e2e.url': 'string', 'tests.e2e.timeoutSec': 'number',
  'ollama.host': 'string', 'ollama.model': 'string',
};

export function setOption(root: string, key: string, values: string[]): StandardsOptions {
  const o = options(root);
  if (!o) throw new WorkError('the standards kit is not installed here; run onecrew standards install first');
  const next = structuredClone(o) as StandardsOptions & Record<string, unknown>;
  if (key === 'preset') {
    const p = values[0] as Exclude<Preset, 'custom'>;
    if (!PRESETS[p]) throw new WorkError(`presets: ${Object.keys(PRESETS).join(', ')}`);
    saveOptions(root, applyPreset(o, p));
    return options(root) as StandardsOptions;
  }
  if (key === 'steps' && values[0] === 'auto') {
    next.steps = checkSteps(root);
  } else if (/^steps\.(fast|full|pr)$/.test(key)) {
    const tier = key.slice(6) as 'fast' | 'full' | 'pr';
    next.steps = { ...next.steps, [tier]: values.map((v) => {
      const i = v.indexOf('=');
      if (i <= 0) throw new WorkError(`each step is id=command, e.g. lint="npm run lint" (got '${v}')`);
      return { id: v.slice(0, i).trim(), command: v.slice(i + 1).trim().replace(/^"|"$/g, '') };
    }) };
  } else if (SETTABLE[key]) {
    const kind = SETTABLE[key];
    const raw = values.join(' ').trim();
    const v = kind === 'bool' ? /^(1|true|yes|on)$/i.test(raw) : kind === 'number' ? Number(raw) : kind === 'list' ? raw.split(',').map((x) => x.trim()).filter(Boolean) : raw;
    if (kind === 'number' && !Number.isFinite(v as number)) throw new WorkError(`${key} must be a number`);
    if (key === 'slowChecks' && !['wait', 'background'].includes(raw)) throw new WorkError('slowChecks is wait or background');
    if (key === 'work.source' && !['github', 'markdown', 'manual'].includes(raw)) throw new WorkError('work.source is github, markdown or manual');
    const path = key.split('.');
    let at: Record<string, unknown> = next;
    for (const part of path.slice(0, -1)) { at[part] = { ...((at[part] as Record<string, unknown> | undefined) ?? {}) }; at = at[part] as Record<string, unknown>; }
    at[path.at(-1) as string] = v;
  } else {
    throw new WorkError(`unknown standards setting '${key}'. Settings: preset, steps auto, steps.fast|full|pr id=command..., ${Object.keys(SETTABLE).join(', ')}`);
  }
  saveOptions(root, next);
  return options(root) as StandardsOptions;
}

async function check(root: string, p: { tier?: Tier; staged?: boolean; message?: string; messageFile?: string; only?: string[]; files?: string[]; noCache?: boolean; affected?: boolean }): Promise<RunReport & { installed: boolean }> {
  const o = options(root);
  if (!o) return { tier: p.tier ?? 'fast', results: [], ok: true, files: 0, installed: false };
  const message = p.message ?? (p.messageFile ? readFileSync(resolve(root, p.messageFile), 'utf8') : undefined);
  const r = await runChecks(root, o, { tier: p.tier ?? 'fast', ...(p.staged ? { staged: true } : {}), ...(message !== undefined ? { message } : {}), ...(p.only ? { only: p.only } : {}), ...(p.files ? { files: p.files } : {}), ...(p.noCache ? { noCache: true } : {}), ...(p.affected ? { affected: true } : {}) });
  // A record of the pull-request tier stands for all of its steps, so a part of them is not one.
  if (r.tier !== 'message' && !p.affected) recordCheck(root, r, o);
  return { ...r, installed: true };
}

// ---- work ---------------------------------------------------------------------------------------------------------

async function evidenceFor(root: string): Promise<ops.Evidence> {
  const o = options(root);
  if (!o) return { checks: 'skipped', summary: 'no checks configured' };
  // A green full tier for exactly this tree is evidence already earned, so it is reused, not re-run. Any other tree
  // gets the instant checks now and the full tier in the background, and the evidence says which is which.
  const last = lastCheck(root);
  const key = treeKey(root, o);
  if (last && last.tier === 'full' && last.ok && last.key && last.key === key) {
    const minutes = Math.max(1, Math.round((Date.now() - last.at) / 60_000));
    return { checks: 'pass', summary: `full tier passed ${minutes} minute(s) ago on this unchanged tree (reused, not re-run; the background flow: onecrew checks status)` };
  }
  const r = await runChecks(root, o, { tier: 'fast' });
  recordCheck(root, r, o);
  const n = (s: string) => r.results.filter((x) => x.status === s).length;
  const instant = `${n('pass')} passed, ${n('fail')} failed, ${n('skip')} skipped (fast tier)`;
  if (!r.ok) return { checks: 'fail', summary: `${instant}: ${r.results.filter((x) => x.status === 'fail').map((x) => x.id).join(', ')}` };
  const { run, started } = startBackground(root, o, 'full', onecrewEntry());
  const tail = started ? 'started in the background' : run.status === 'running' ? 'is already running in the background' : `in the background ${run.status === 'pass' ? 'passed' : 'FAILED'} for these files`;
  return { checks: 'pass', summary: `${instant}; the full tier ${tail}, and this item is not verified by it yet (onecrew checks status, or wait: onecrew checks wait)` };
}

/** One line in the decision log, newest first, under the table header. */
function decide(root: string, text: string, record?: string): { file: string; line: string } {
  const line = `| ${new Date().toISOString().slice(0, 10)} | ${safeText(text, 300, 'the decision').replace(/\|/g, '\\|')} | ${record ? safeText(record, 120, 'the record') : ''} |`;
  const candidates = ['.docs/decision-log.md', '.docs/history/decision-log.md', 'docs/decision-log.md', 'docs/history/decision-log.md'];
  const rel = candidates.find((c) => existsSync(join(root, c)));
  if (!rel) throw new WorkError('no decision log found (.docs/decision-log.md); install the docs part of the standards kit: onecrew standards install --packs docs');
  const file = join(root, rel);
  const lines = readFileSync(file, 'utf8').split('\n');
  const sep = lines.findIndex((l) => /^\|\s*-{3,}\s*\|/.test(l));
  if (sep < 0) throw new WorkError(`${rel} has no table to add to`);
  lines.splice(sep + 1, 0, line);
  writeFileSync(file, lines.join('\n'));
  return { file: rel, line };
}

/** The item to plan and its notes file: the plan is written there, before any code. */
function planItem(root: string, who: Actor, id?: string): { item: Item | null; file: string | null; brief: string | null; why: string[] } {
  const store = storeFor(root, options(root));
  const q = store.load();
  const held = Object.values(q.items).filter((i) => i.claim?.session === who.session && OPEN.includes(i.status));
  const item = id ? (q.items[id] ?? null) : held[0] ?? recommend(q, who.session).item;
  if (!item) return { item: null, file: null, brief: null, why: ['nothing is held or ready; add work with onecrew work add'] };
  const file = ops.ensureBrief(store, item);
  return { item, file, brief: store.briefFile(item.id), why: held.includes(item) ? ['this session holds it'] : id ? ['you named it'] : ['it is what onecrew next recommends'] };
}

// ---- tests --------------------------------------------------------------------------------------------------------

/** The working change's plan, by the repository's own settings. Where work goes straight to the base branch, being on it is no reason to run everything. */
function planTests(root: string, all: t.Suite[], selection: Selection, p: { base?: string; files?: string[] }): t.Plan {
  const o = options(root);
  const { escalate, untested, steps } = o?.tests ?? {};
  return t.plan(root, all, selection, {
    base: p.base ?? (g.isRepo(root) ? g.baseBranch(root, o) : 'main'), branch: g.isRepo(root) && !o?.directToBase ? g.status(root).branch : '', previouslyFailing: t.previouslyFailing(root), failingFiles: t.failingFiles(root),
    ...(p.files ? { files: p.files } : {}), ...(escalate ? { escalate } : {}), ...(untested ? { untested } : {}), ...(steps ? { steps } : {}),
  });
}

const foldersOf = (root: string, all: t.Suite[]): string[] => all.map((x) => relative(root, x.dir).replace(/\\/g, '/'));
const recordsOf = (root: string): string[] => [options(root)?.workDir ?? '.todo'];
const passesFor = (root: string, all: t.Suite[]): Passes => new Passes(root, { dirs: foldersOf(root, all), skip: recordsOf(root) });

function ledgerFor(root: string, all: t.Suite[]): Ledger | null {
  if (!g.isRepo(root)) return null;
  const { escalate, untested, steps } = options(root)?.tests ?? {};
  return openLedger(root, passesFor(root, all), { dirs: foldersOf(root, all), skip: recordsOf(root), ...(escalate ? { escalate } : {}), ...(untested ? { untested } : {}), ...(steps ? { steps } : {}) });
}

async function runTests(root: string, p: { selection?: Selection; base?: string; files?: string[]; only?: string[]; noCache?: boolean }): Promise<t.TestRun & { planned: t.Plan }> {
  const o = options(root);
  const all = t.detectSuites(root);
  const selection = p.selection ?? 'changed';
  const chosen = p.only?.length
    ? { suites: all.filter((x) => p.only?.includes(x.id) || p.only?.includes(x.project)), skipped: [], partial: true, notes: [] }
    : planTests(root, all, selection, p);
  const passes = () => passesFor(root, all);
  const ledger = ledgerFor(root, all);
  const planned = ledger && !p.noCache && selection !== 'all' ? sinceLast(root, chosen, all, ledger, selection === 'changed' && !p.only?.length ? o?.tests?.rotate : 0) : chosen;
  const past = t.history(root);
  const results = await t.runSuites(planned.suites, { weight: (s) => t.measuredMs([s], past) ?? 0, retries: o?.tests?.retries ?? 0, timeoutMs: (o?.tests?.timeoutMinutes ?? 30) * 60_000, root, jobs: o?.tests?.jobs ?? defaultJobs(),
    // Asking for all of them again is how a flaky test is found, so `--all` runs each one.
    ...(p.noCache || selection === 'all' || !g.isRepo(root) ? {} : { passes }) });
  const tests = allTestFiles(root);
  ledger?.record(results, (s) => t.filesOf(root, s, all, tests));
  const missed = gaps(root, results);
  const skipped = planned.skipped.map((x) => ({ suite: x.suite, status: 'skip' as const, attempts: [], why: x.why }));
  const change = g.isRepo(root) ? changeFingerprint(root, changeBase(root)).change : undefined;
  const run: t.TestRun = { at: Date.now(), ...(change ? { change } : {}), selection, partial: planned.partial, notes: planned.notes, results: [...results, ...skipped], ...(missed.length ? { gaps: missed } : {}), ok: results.every((r) => r.status !== 'fail') && results.length > 0 };
  t.recordRun(root, run);
  return { ...run, planned };
}

// ---- the table ----------------------------------------------------------------------------------------------------

type Params = Record<string, unknown> & { who?: Who };
type Method = (root: string, p: never) => unknown;

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export const repoApi = {
  // standards
  'standards.options': (root: string) => options(root),
  'standards.packs': () => ({ packs: PACKS, presets: PRESETS, actions: ACTIONS }),
  'standards.detect': (root: string, p: InstallParams) => detectExisting(root, planOptions(root, p ?? {}), projects(root)),
  'standards.install': (root: string, p: InstallParams) => {
    const o = planOptions(root, p ?? {});
    return { options: o, report: installStandards(root, o, { actions: p?.actions ?? {}, projects: projects(root) }) };
  },
  'standards.update': (root: string) => {
    const o = options(root);
    if (!o) throw new WorkError('the standards kit is not installed here; run onecrew standards install');
    return installStandards(root, o, { actions: Object.fromEntries(o.packs.map((x) => [x, 'new'])), projects: projects(root) });
  },
  'standards.status': (root: string) => {
    const o = options(root);
    return o ? { installed: true, preset: o.preset, packs: o.packs, ...standardsStatus(root, o, projects(root)) } : { installed: false, rows: [], lock: null };
  },
  'standards.set': (root: string, p: { key: string; values: string[] }) => setOption(root, p.key, p.values ?? []),
  'standards.suggest': (root: string) => checkSteps(root),
  'standards.check': (root: string, p: Parameters<typeof check>[1]) => check(root, p ?? {}),

  // session continuity
  'work.next': (root: string, p: Params) => {
    const o = options(root); const store = storeFor(root, o); const a = actor(root, p?.who);
    return { exists: store.exists(), ...recommend(store.load(), a.session) };
  },
  'work.brief': (root: string, p: Params & { maxChars?: number }) => sessionBrief(root, options(root), { maxChars: p?.maxChars ?? 12000, session: actor(root, p?.who).session }),
  'work.list': (root: string, p: Params & { all?: boolean }) => {
    const store = storeFor(root, options(root));
    const q = store.load();
    return p?.all ? q.order.map((id) => q.items[id]).filter(Boolean) : openItems(q);
  },
  'work.add': (root: string, p: Params & { title: string; depends?: string[]; after?: string; priority?: number; labels?: string[]; due?: string }) =>
    ops.addItem(storeFor(root, options(root)), actor(root, p.who), { title: p.title, ...(p.depends ? { depends: p.depends } : {}), ...(p.after ? { after: p.after } : {}), ...(p.priority !== undefined ? { priority: p.priority } : {}), ...(p.labels ? { labels: p.labels } : {}), ...(p.due ? { due: p.due } : {}) }),
  'work.due': (root: string, p: Params & { id: string; due: string | null }) => ops.setDue(storeFor(root, options(root)), actor(root, p.who), p.id, p.due),
  'work.start': (root: string, p: Params & { id?: string; take?: boolean; branch?: string }) =>
    ops.startItem(storeFor(root, options(root)), actor(root, p?.who), p?.id, { ...(p?.take ? { take: true } : {}), ...(p?.branch ? { branch: p.branch } : {}) }),
  'work.note': (root: string, p: Params & { text: string; id?: string }) => ops.noteItem(storeFor(root, options(root)), actor(root, p.who), p.text, p.id),
  'work.block': (root: string, p: Params & { id: string; reason: string }) => { ops.blockItem(storeFor(root, options(root)), actor(root, p.who), p.id, p.reason); return p.id; },
  'work.unblock': (root: string, p: Params & { id: string }) => { ops.unblockItem(storeFor(root, options(root)), actor(root, p.who), p.id); return p.id; },
  'work.sensitive': (root: string, p: Params & { id: string; on?: boolean }) => { return ops.markSensitive(storeFor(root, options(root)), actor(root, p.who), p.id, p.on !== false); },
  'work.claims': (root: string, p: Params & { share?: boolean }) => {
    const store = storeFor(root, options(root)); const a = actor(root, p?.who);
    if (p?.share !== undefined) ops.shareClaims(store, a, p.share);
    const q = store.load();
    return { shared: q.sharedClaims === true, waiting: q.sharedClaims ? ops.freeSharedClaims(store, a.session) : [], claims: q.sharedClaims ? sharedClaims(root) : [] };
  },
  'work.release': (root: string, p: Params & { id?: string }) => ops.releaseItem(storeFor(root, options(root)), actor(root, p?.who), p?.id),
  'work.drop': (root: string, p: Params & { id: string; reason: string }) => { ops.dropItem(storeFor(root, options(root)), actor(root, p.who), p.id, p.reason); return p.id; },
  'work.move': (root: string, p: Params & { id: string; where: 'top' | 'up' | 'down' | 'bottom' | { after: string } }) => { ops.moveItem(storeFor(root, options(root)), actor(root, p.who), p.id, p.where); return p.id; },
  'work.done': async (root: string, p: Params & { id?: string; force?: string; noCheck?: boolean }) => {
    const evidence = p?.noCheck ? { checks: 'skipped' as const, summary: 'checks not run (--no-check)' } : await evidenceFor(root);
    return { item: ops.doneItem(storeFor(root, options(root)), actor(root, p?.who), p?.id, evidence, p?.force), evidence };
  },
  'work.handoff': (root: string, p: Params & HandoffInput) => { const a = actor(root, p?.who); return writeHandoff(root, storeFor(root, options(root)), a.session, { ...(p ?? {}), agent: a.agent }); },
  'work.verify': (root: string) => {
    const store = storeFor(root, options(root));
    return { exists: store.exists(), broken: store.verifyJournal(), entries: store.journal(100000).length };
  },
  'work.journal': (root: string, p: { limit?: number }) => storeFor(root, options(root)).journal(p?.limit ?? 20),
  'work.sync': (root: string, p: Params & { repo?: string; labels?: string[]; assignee?: string }) => {
    const o = options(root);
    // A list kept on this computer only is not sent looking for a repository.
    if (o?.work.oneList && o.work.source !== 'github' && !p?.repo) return null;
    const repo = p?.repo ?? o?.work.repo ?? remoteRepo(root);
    const filter = { ...(repo ? { repo } : {}), ...(p?.labels ?? o?.work.labels ? { labels: p?.labels ?? o?.work.labels } : {}), ...(p?.assignee ?? o?.work.assignee ? { assignee: p?.assignee ?? o?.work.assignee } : {}) };
    const store = storeFor(root, o);
    if (!o?.work.push) return ops.syncGithub(store, actor(root, p?.who), root, filter);
    const found = fetchGithub(root, filter);
    return syncGithubBoth(store, actor(root, p?.who), found.repo, found.open, found.closed, ghExec, Boolean(store.load().sync?.writes));
  },
  'work.tasks': (root: string, p: Params) => (options(root)?.work.oneList ? syncTasksFile(storeFor(root, options(root)), actor(root, p?.who)) : null),
  'work.unsent': (root: string) => {
    const o = options(root);
    if (!o?.work.push || o.work.newIssues === 'never') return null;
    const q = storeFor(root, o).load();
    const repo = o.work.repo ?? remoteRepo(root);
    if (!repo) return null;
    return { repo, mode: o.work.newIssues ?? 'ask', agreed: Boolean(q.sync?.writes), items: unsent(q).map((i) => ({ id: i.id, title: i.title })) };
  },
  'work.visibility': (_root: string, p: { repo: string }) => (JSON.parse(ghExec(['repo', 'view', p.repo, '--json', 'visibility'])) as { visibility: string }).visibility,
  'work.publish': (root: string, p: Params & { repo: string; create: string[]; keep: string[] }) => {
    const store = storeFor(root, options(root));
    store.mutate(actor(root, p.who).session, null, (q) => {
      if (q.sync) q.sync.writes = true; else q.sync = { source: 'github', repo: p.repo, at: Date.now(), writes: true };
      for (const id of p.keep) if (q.items[id]) q.items[id]!.localOnly = true;
    });
    return p.create.map((id) => publishTask(store, actor(root, p.who), p.repo, id, ghExec));
  },
  'work.link': (root: string, p: Params & { id: string; issue?: number; pull?: number | null }) => {
    const o = options(root);
    const repo = o?.work.repo ?? remoteRepo(root);
    const store = storeFor(root, o);
    if (typeof p.issue === 'number') return { issue: linkIssue(store, actor(root, p.who), repo, p.id, p.issue, ghExec) };
    if (p.pull === null || typeof p.pull === 'number') return { pull: linkPull(store, actor(root, p.who), repo, p.id, p.pull, ghExec) };
    throw new WorkError('link to an issue (--issue n) or a pull request (--pr n, or --pr none to remove it)');
  },
  'work.import': (root: string, p: Params & { file: string }) => ops.importChecklist(storeFor(root, options(root)), actor(root, p.who), p.file),
  'work.snapshot': (root: string, p: Params) => { writeSnapshot(root, actor(root, p?.who).session); return true; },

  // toolbox
  'tool.pause': (root: string, p: Params & PauseInput) => pause(ctx(root, p?.who), p ?? {}),
  'tool.audit': (root: string, p: Params) => audit(ctx(root, p?.who)),
  'tool.governance': (root: string, p: Params) => governance(ctx(root, p?.who)),
  'tool.review': (root: string, p: Params & { mode?: 'working' | 'pr' }) => review(ctx(root, p?.who), p?.mode ?? 'working'),
  'tool.todos': (root: string, p: Params) => todos(ctx(root, p?.who)),
  'tool.insights': (root: string, p: Params & { name?: string }) => insights(root, p?.name),
  'tool.map': (root: string, p: Params) => repoMap(ctx(root, p?.who)),
  'tool.deps': (root: string, p: Params) => deps(ctx(root, p?.who)),
  'tool.clean': (root: string, p: Params) => clean(ctx(root, p?.who)),
  'tool.health': (root: string, p: Params) => health(ctx(root, p?.who)),
  'tool.standup': (root: string, p: Params & { hours?: number }) => standup(ctx(root, p?.who), p?.hours ?? 24),
  'tool.list': (root: string) => options(root)?.tools ?? [],
  'tool.decide': (root: string, p: { text: string; record?: string }) => decide(root, p.text, p.record),
  'tool.plan': (root: string, p: Params & { id?: string }) => planItem(root, actor(root, p?.who), p?.id),

  // git
  'git.status': (root: string, p?: { project?: string }) => { const d = gitDir(root, p?.project); return g.status(d.dir, d.scope); },
  'git.stage': (root: string, p: { files: string[] }) => g.stage(root, p.files),
  'git.unstage': (root: string, p: { files?: string[] }) => g.unstage(root, p?.files ?? []),
  'git.draft': (root: string) => g.draftMessage(root),
  'git.commit': (root: string, p: g.CommitOptions) => g.commit(root, options(root), p),
  'git.branches': (root: string) => g.branches(root, options(root)),
  'git.branchCreate': (root: string, p: { name: string; from?: string }) => g.createBranch(root, options(root), p.name, p.from),
  'git.switch': (root: string, p: { name: string; stash?: boolean }) => g.switchBranch(root, p.name, { ...(p.stash ? { stash: true } : {}) }),
  'git.branchDelete': (root: string, p: { name: string }) => { g.deleteBranch(root, options(root), p.name); return p.name; },
  'git.compare': (root: string, p: { branch?: string; against?: string }) => g.compare(root, options(root), str(p?.branch) ?? undefined, str(p?.against) ?? undefined),
  'git.fetch': (root: string) => g.fetch(root),
  'git.pull': (root: string, p: { rebase?: boolean }) => g.pull(root, { ...(p?.rebase ? { rebase: true } : {}) }),
  'git.push': (root: string, p: g.PushOptions) => g.push(root, options(root), p ?? {}),
  'git.log': (root: string, p?: { n?: number; project?: string }) => { const d = gitDir(root, p?.project); return g.log(d.dir, p?.n ?? 15, d.scope); },
  'git.diff': (root: string, p: { path?: string }) => g.diff(root, str(p?.path) ?? undefined),
  'git.show': (root: string, p: { ref?: string }) => g.show(root, p?.ref ?? 'HEAD'),
  'git.stash': (root: string, p: { action: 'list' | 'push' | 'pop' | 'apply' | 'drop'; message?: string; index?: number; yes?: boolean }) => g.stash(root, p.action, p),
  'git.tags': (root: string) => g.tags(root),
  'git.tag': (root: string, p: { name: string; message?: string }) => g.createTag(root, p.name, p.message ?? ''),
  'git.conflicts': (root: string) => g.conflicts(root),
  'git.conflict': (root: string, p: { file: string }) => g.showConflict(root, p.file),
  'git.resolve': (root: string, p: { file: string; side: g.Side; hunk?: number }) => g.resolveConflict(root, p.file, p.side, p.hunk),
  'git.continue': (root: string) => g.continueOperation(root),
  'git.abort': (root: string, p: { yes?: boolean }) => g.abortOperation(root, Boolean(p?.yes)),

  // GitHub
  'pr.draft': (root: string) => gh.draftPr(root, options(root)),
  'pr.list': (root: string, p: { state?: 'open' | 'closed' | 'merged' | 'all'; who?: gh.PrWho }) => gh.prList(ghFor(root), p?.state ?? 'open', p?.who ?? 'all'),
  'pr.view': (root: string, p: { ref?: string }) => gh.prView(ghFor(root), str(p?.ref) ?? currentPrRef(root)),
  'pr.checks': (root: string, p: { ref?: string }) => gh.prChecks(ghFor(root), str(p?.ref) ?? currentPrRef(root)),
  'pr.create': (root: string, p: { title?: string; body?: string; ready?: boolean; yes?: boolean }) => gh.prCreate(root, ghFor(root), options(root), p ?? {}),
  'pr.ready': (root: string, p: { ref?: string; yes?: boolean }) => gh.prReady(ghFor(root), str(p?.ref) ?? currentPrRef(root), p?.yes),
  'pr.merge': (root: string, p: { ref?: string; method?: 'squash' | 'merge' | 'rebase'; yes?: boolean }) => gh.prMerge(ghFor(root), str(p?.ref) ?? currentPrRef(root), p?.method ?? 'squash', p?.yes),
  'pr.close': (root: string, p: { ref: string; yes?: boolean }) => gh.prClose(ghFor(root), p.ref, p.yes),
  'pr.comment': (root: string, p: { ref?: string; text: string; yes?: boolean }) => gh.comment(ghFor(root), options(root), 'pr', str(p?.ref) ?? currentPrRef(root) ?? '', p.text, p.yes),
  'pr.review': (root: string, p: { ref?: string; verdict: gh.Verdict; text?: string; yes?: boolean }) => gh.prReview(ghFor(root), options(root), str(p?.ref) ?? currentPrRef(root) ?? '', p.verdict, p.text ?? '', p.yes),
  'pr.watch': (root: string, p: { ref?: string }) => gh.prChecksWatch(ghFor(root), str(p?.ref) ?? currentPrRef(root)),
  'pr.updates': (root: string, p: { peek?: boolean }) => prUpdates(ghFor(root), root, gh.ghCli(['api', 'user', '--jq', '.login']).trim(), { peek: p?.peek === true }),
  'pr.failed': (root: string, p: { ref?: string; lines?: number }) => gh.failedRuns(ghFor(root), str(p?.ref) ?? currentPrRef(root), p?.lines ?? 30),
  'run.rerun': (root: string, p: { run: string; yes?: boolean }) => gh.rerunFailed(ghFor(root), p.run, p.yes),
  'issue.list': (root: string, p: { state?: 'open' | 'closed' | 'all'; who?: gh.IssueWho }) => gh.issueList(ghFor(root), p?.state ?? 'open', p?.who ?? 'all'),
  'issue.view': (root: string, p: { ref: string }) => gh.issueView(ghFor(root), p.ref),
  'issue.create': (root: string, p: { title: string; body?: string; yes?: boolean }) => gh.issueCreate(ghFor(root), options(root), p),
  'issue.comment': (root: string, p: { ref: string; text: string; yes?: boolean }) => gh.comment(ghFor(root), options(root), 'issue', p.ref, p.text, p.yes),
  'issue.state': (root: string, p: { ref: string; to: 'completed' | 'not planned' | 'open'; yes?: boolean }) => gh.issueState(ghFor(root), p.ref, p.to, p.yes),
  'issue.label': (root: string, p: { ref: string; change: 'add' | 'remove'; label: string; yes?: boolean }) => gh.issueLabel(ghFor(root), p.ref, p.change, p.label, p.yes),
  'issue.assign': (root: string, p: { ref: string; change: 'add' | 'remove'; who: string; yes?: boolean }) => gh.issueAssign(ghFor(root), p.ref, p.change, p.who, p.yes),
  'release.draft': (root: string) => gh.draftRelease(root),
  'release.create': (root: string, p: { tag: string; yes?: boolean }) => gh.releaseCreate(root, ghFor(root), options(root), p),

  // tests
  'tests.detect': (root: string) => t.detectSuites(root),
  'tests.plan': (root: string, p: { base?: string }) => {
    const all = t.detectSuites(root);
    const chosen = planTests(root, all, 'changed', p ?? {});
    const ledger = ledgerFor(root, all);
    const planned = ledger ? sinceLast(root, chosen, all, ledger, options(root)?.tests?.rotate) : chosen;
    return { ...planned, estimateMs: t.measuredMs(planned.suites, t.history(root)) };
  },
  'tests.report': (root: string) => testReport(t.history(root), readLedger(ledgerFile(root))),
  'tests.flaky': (root: string) => t.flakyCases(t.history(root)),
  'tests.coverage': (root: string, p: { file?: string; tolerance?: number; accept?: boolean }) => {
    const file = join(root, '.onecrew', 'coverage.json');
    const found = readCoverage(root, p?.file);
    if (!found) throw new WorkError(p?.file ? `no coverage report at ${p.file}` : 'no coverage report found (coverage/coverage-summary.json or lcov.info); run the tests with coverage, or name the report with --file');
    let was: Coverage | null = null;
    if (existsSync(file)) was = JSON.parse(readFileSync(file, 'utf8')) as Coverage;
    const r = coverageFloor(found.coverage, was, p ?? {});
    if (!r.drops.length && JSON.stringify(r.floor) !== JSON.stringify(was)) { mkdirSync(join(root, '.onecrew'), { recursive: true }); writeFileSync(file, `${JSON.stringify(r.floor, null, 2)}\n`); }
    return { ...r, ...found, was };
  },
  'tests.advise': (root: string, p: { files?: string[] }) => {
    const base = g.isRepo(root) ? g.baseBranch(root, options(root)) : 'main';
    const files = p?.files ?? (g.isRepo(root) ? [...new Set([...g.status(root).staged, ...g.status(root).unstaged].map((f) => f.path).concat(g.status(root).untracked))] : []);
    return { files, base, ...t.advise(files) };
  },
  'tests.run': (root: string, p: Parameters<typeof runTests>[1]) => runTests(root, p ?? {}),
  'tests.history': (root: string) => t.history(root),
} satisfies Record<string, Method>;

export type RepoMethod = keyof typeof repoApi;

/** The branch's pull request, for commands given no number: gh resolves the current branch itself. */
function currentPrRef(root: string): string | undefined {
  try { return g.status(root).branch || undefined; } catch { return undefined; }
}

/** Which methods belong to which capability. A capability can be left out of a build without touching the others. */
export const CAPABILITIES: { id: string; title: string; prefixes: string[] }[] = [
  { id: 'standards', title: 'Standards kit', prefixes: ['standards.'] },
  { id: 'continuity', title: 'Session continuity', prefixes: ['work.'] },
  { id: 'toolbox', title: 'Toolbox', prefixes: ['tool.'] },
  { id: 'git', title: 'Git and GitHub', prefixes: ['git.', 'pr.', 'issue.', 'release.'] },
  { id: 'testing', title: 'Testing', prefixes: ['tests.'] },
];

/** Calls one method by name with JSON params, the way the daemon and the in-process client both do. */
export async function callRepo(root: string, method: string, params: unknown): Promise<unknown> {
  const fn = (repoApi as Record<string, Method>)[method];
  if (!fn) throw new Error(`unknown method '${method}'`);
  return fn(root, (params ?? {}) as never);
}

export type { Report };
