/**
 * Every agent session of a workspace as data, for the web page: which account and project it is, how it stands, what it
 * was told and asked, the sub-agents it started and what is uncommitted in its folder.
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { renderChanges, type ChangeSet } from '../changes.ts';
import { RunStore, type RunRecord } from '../runs/store.ts';
import { findWorkspaceRoot } from '../workspace.ts';
import { pendingApprovals } from './approvals.ts';
import { lastExchange } from './context.ts';
import { stateOf, subAgentsOf } from './suggest.ts';
import type { PaneStore } from './sessions.ts';

const MOST_FILES = 50;
const MOST_RUNS = 5;
const MOST_STEPS = 30;
const MOST_DIFF = 200_000;

/** One request of a session, as the run record holds it. */
export interface BoardRun {
  id: string;
  state: string;
  request: string;
  startedAt: number;
  seconds?: number;
  tokens: { input: number; output: number };
  costUsd?: number;
  plan: NonNullable<RunRecord['plan']>;
  /** The last tool calls, only for the newest run. */
  steps: string[];
  modified: string[];
  tests: RunRecord['tests'];
  refused: string[];
  errors: string[];
  /**
   * What the newest run changed, in the same lines `runs changes` prints: per file, with anything outside its scope,
   * on top of the person's work or lost from it. Absent when the run recorded no change set.
   */
  changes?: string[];
  /** The paths of the files in that change set, so a screen can ask for one file's diff. */
  files?: string[];
}

export interface BoardSession {
  id: string;
  provider: string;
  account: string;
  title: string;
  /** The folder it works in, relative to the workspace; `.` is the workspace itself. */
  project: string;
  state: string;
  /** The daemon's entry to stop, when the session is running. */
  entry?: string;
  asks?: string;
  /** The terminal command that carries it on, when it is not running and not waiting for an answer. */
  resume?: string;
  agents: { title: string; state: string; steps: number }[];
  context: { model?: string; carries?: string; /** The session this one does a task for, and why it came here. */ parent?: { id: string; why: string }; /** The linked sessions that did tasks of this one. */ children?: { id: string; provider: string; why: string }[]; asked: string; said: string; edits: boolean };
  /**
   * Uncommitted files of its folder, as `git status --porcelain` lines, and the path each names, which
   * `sessionFileDiff` takes. Sessions sharing a folder share this list: a change is not attributed to one.
   */
  changed: { files: string[]; more: number; error?: string; paths?: string[] };
  /** Newest first. */
  runs: BoardRun[];
}

/** The run's recorded change set as `runs changes` prints it; nothing when the run kept none or it cannot be read. */
function changeLines(dir: string, run: string): { changes?: string[]; files?: string[] } {
  try {
    const set = JSON.parse(readFileSync(join(dir, run, 'changes.json'), 'utf8')) as ChangeSet;
    return { changes: renderChanges(set), files: set.files.map((f) => f.path) };
  } catch { return {}; }
}

export type StatusOf = (dir: string) => string;

const gitStatus: StatusOf = (dir) => execFileSync('git', ['-c', 'core.quotepath=false', 'status', '--porcelain', '--', '.'], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });

/** The path a `git status --porcelain` line names, from the top of the repository: a rename's new name, unquoted. */
export function porcelainPath(line: string): string {
  let path = line.slice(3);
  const arrow = path.indexOf(' -> ');
  if (arrow >= 0) path = path.slice(arrow + 4);
  if (path.startsWith('"') && path.endsWith('"')) {
    try { path = JSON.parse(path) as string; } catch { /* git's octal escapes: keep it as git printed it */ }
  }
  return path;
}

export type DiffOf = (dir: string, path: string, untracked: boolean) => string;

const run = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 10_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

/** The diff git shows against the last commit; a new file is shown whole, a new folder, a link or a binary file named. */
const gitDiff: DiffOf = (dir, path, untracked) => {
  const top = run(dir, ['rev-parse', '--show-toplevel']).trim();
  if (!untracked) return run(top, ['diff', '--no-color', '--no-ext-diff', 'HEAD', '--', path]);
  if (path.endsWith('/')) return `new folder ${path}: git lists it as one entry, so its files are not shown one by one`;
  const full = join(top, path);
  const info = lstatSync(full);
  if (info.isSymbolicLink()) return `new link ${path} -> ${readlinkSync(full)}`;
  const text = readFileSync(full);
  if (text.includes(0)) return `new binary file ${path} (${text.length} bytes)`;
  return [`new file ${path}`, ...text.toString('utf8').replace(/\n$/, '').split('\n').map((l) => `+${l}`)].join('\n');
};

/**
 * One uncommitted file of a session's folder, as a diff against the last commit. Only a file that `git status` lists
 * for that folder can be asked for, so the page cannot read anything else on the computer.
 */
export function sessionFileDiff(store: PaneStore, id: string, path: string, status: StatusOf = gitStatus, diffOf: DiffOf = gitDiff): { diff: string; truncated?: boolean } {
  const session = store.list().find((s) => s.id === id);
  if (!session) throw new Error(`no session ${id}`);
  return folderFileDiff(session.dir ?? store.root, path, status, diffOf);
}

/** One uncommitted file of a folder against its last commit. */
export function folderFileDiff(dir: string, path: string, status: StatusOf = gitStatus, diffOf: DiffOf = gitDiff): { diff: string; truncated?: boolean } {
  const line = status(dir).split('\n').filter(Boolean).find((l) => porcelainPath(l) === path);
  if (!line) throw new Error(`${path} is not uncommitted in the folder`);
  const diff = diffOf(dir, path, line.startsWith('??'));
  return cutDiff(diff);
}
export const cutDiff = (diff: string): { diff: string; truncated?: boolean } => (diff.length > MOST_DIFF ? { diff: diff.slice(0, MOST_DIFF), truncated: true } : { diff });

/** How much of one file's diff the terminal shows; the rest is named, so nothing is cut without a word. */
export const TERMINAL_DIFF_LINES = 400;

/**
 * `diff` in an account's tab: with no path, the uncommitted files of the session's folder, one to a line; with a path
 * that `git status` lists there, that file's diff against the last commit, cut to `TERMINAL_DIFF_LINES` lines.
 */
export function sessionDiffLines(store: PaneStore, id: string, path?: string, status: StatusOf = gitStatus, diffOf: DiffOf = gitDiff): string[] {
  const session = store.list().find((s) => s.id === id);
  if (!session) throw new Error(`no session ${id}`);
  const lines = status(session.dir ?? store.root).split('\n').filter(Boolean);
  if (!path) return lines.length ? [`Uncommitted in the folder of ${id}: diff <path> shows one`, ...lines.map((l) => `  ${l.slice(0, 2)} ${porcelainPath(l)}`)] : [`nothing is uncommitted in the folder of ${id}`];
  if (!lines.some((l) => porcelainPath(l) === path)) {
    return [`${path} is not uncommitted in the folder of ${id}`, ...(lines.length ? ['uncommitted there:', ...lines.slice(0, 20).map((l) => `  ${porcelainPath(l)}`)] : [])];
  }
  const { diff, truncated } = sessionFileDiff(store, id, path, status, diffOf);
  const all = diff.replace(/\n$/, '').split('\n');
  const shown = all.slice(0, TERMINAL_DIFF_LINES);
  const left = all.length - shown.length;
  if (!diff.trim()) return [`${path}: git shows no difference in its text`];
  return [...shown, ...(left > 0 || truncated ? [`… ${left > 0 ? `${left} more lines` : 'the rest'} not shown; the web Agents page or git diff in the Git tab shows all of it`] : [])];
}

export function sessionBoard(store: PaneStore, running: readonly string[], status: StatusOf = gitStatus): BoardSession[] {
  const asks = new Map(pendingApprovals(store).map((a) => [a.session, a.tool]));
  const folders = new Map<string, BoardSession['changed']>();
  const changedIn = (dir: string): BoardSession['changed'] => {
    let found = folders.get(dir);
    if (!found) {
      try {
        const all = status(dir).split('\n').filter(Boolean);
        const files = all.slice(0, MOST_FILES);
        found = { files, more: Math.max(0, all.length - MOST_FILES), paths: files.map(porcelainPath) };
      } catch (err) { found = { files: [], more: 0, error: (err as Error).message.split('\n')[0]! }; }
      folders.set(dir, found);
    }
    return found;
  };
  const runStore = new RunStore(findWorkspaceRoot(store.root) ?? store.root, store.home);
  const history = runStore.list();
  const runsOf = (session: string): BoardRun[] => history.filter((r) => r.session === session).slice(0, MOST_RUNS).map((r, i) => ({
    id: r.id, state: r.state, request: r.request.split('\n')[0]!.slice(0, 120), startedAt: r.startedAt,
    ...(r.endedAt ? { seconds: Math.round((r.endedAt - r.startedAt) / 1000) } : {}),
    tokens: { input: r.tokens.input, output: r.tokens.output },
    ...(r.costUsd === undefined ? {} : { costUsd: r.costUsd }),
    plan: r.plan ?? [],
    steps: i ? [] : runStore.events(r.id).filter((e) => e.type === 'tool').slice(-MOST_STEPS).map((e) => `${String(e.data.name ?? '')} ${String(e.data.detail ?? '')}`.trim()),
    modified: r.modified.slice(0, MOST_FILES),
    tests: r.tests,
    refused: r.approvals.filter((a) => a.decision === 'refused').map((a) => a.tool),
    errors: r.errors,
    ...(i ? {} : changeLines(runStore.dir, r.id)),
  }));
  const linked = (id: string): Pick<BoardSession['context'], 'children'> => {
    const of = store.list().flatMap((c) => (c.parent?.id === id ? [{ id: c.id, provider: c.provider, why: c.parent.why }] : []));
    return of.length ? { children: of } : {};
  };
  return store.list().filter((s) => store.used(s)).sort((a, b) => b.at - a.at).map((s) => {
    const entry = `agent:${s.id}`;
    const busy = running.includes(entry);
    const transcript = store.transcript(s.id);
    const ask = asks.get(s.id);
    const dir = s.dir ?? store.root;
    const model = s.model ?? s.activeModel;
    return {
      id: s.id, provider: s.provider, account: s.account, title: s.title,
      project: relative(store.root, dir).replace(/\\/g, '/') || '.',
      state: ask || s.handover?.packet ? 'asks you' : stateOf(transcript, busy).state,
      ...(busy ? { entry } : {}),
      ...(ask ? { asks: ask } : s.handover?.packet ? { asks: `hand-over to ${s.handover.to.provider}` } : {}),
      ...(!busy && !ask ? { resume: `continue ${s.id}` } : {}),
      agents: subAgentsOf(transcript).map((a) => { const { state, steps } = stateOf(a.lines, false); return { title: a.title, state, steps }; }),
      context: { ...(model ? { model } : {}), ...(s.from ? { carries: s.from } : {}), ...(s.parent ? { parent: s.parent } : {}), ...linked(s.id), ...lastExchange(store, s.id), edits: s.edits },
      changed: changedIn(dir),
      runs: runsOf(s.id),
    };
  });
}
