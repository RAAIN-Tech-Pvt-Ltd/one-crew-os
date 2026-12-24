/**
 * What the Git tab shows: the overview, the changed files, history, branches and pull requests. Pure; the deck feeds it
 * what the daemon's git methods return. Every action is the typed `git ...` command, which asks before anything that
 * publishes and refuses protected branches, so the tab never offers a second, weaker path.
 */
import type { BranchInfo, GitStatus } from '../core/git/git.ts';
import type { Update } from '../core/git/updates.ts';
import { blank, heading, line, summary, table, type Action, type TableRow, type ViewRow } from './table.ts';

export interface GitData {
  status: GitStatus;
  branches: BranchInfo[];
  commits: { hash: string; date: string; author: string; subject: string }[];
  /** Open pull requests; null when GitHub is not available, absent while they are being read. */
  pulls?: { number: number; title: string; isDraft: boolean; headRefName: string; checks?: string; review?: string }[] | null;
  /** Open issues assigned to the person; null when they could not be read. */
  issues?: { number: number; title: string }[] | null;
  /** What changed on their pull requests since they last marked it seen (read without marking); null when unread. */
  updates?: Update[] | null;
  /** True when `pr updates` has never been marked seen here, so the list is where things stand, not what changed. */
  updatesFirst?: boolean;
}

export type GitRow = ViewRow;
export type GitSection = 'changes' | 'history' | 'branches' | 'pulls';

const LETTER: Record<string, string> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed', U: 'unmerged' };
const quoted = (p: string): string => (/\s/.test(p) ? `"${p}"` : p);

const where = (s: GitStatus): string => (s.detached ? `detached at ${s.head.slice(0, 8)}` : s.branch);
const sync = (s: GitStatus): string => (s.upstream ? `${s.upstream}${s.ahead ? `, ${s.ahead} ahead` : ''}${s.behind ? `, ${s.behind} behind` : ''}${!s.ahead && !s.behind ? ', in sync' : ''}` : 'no upstream');
const counts = (s: GitStatus): string => (s.clean ? 'working tree clean'
  : [[s.conflicted.length, 'in conflict'], [s.staged.length, 'staged'], [s.unstaged.length, 'not staged'], [s.untracked.length, 'untracked']].filter(([n]) => n).map(([n, t]) => `${n} ${t}`).join(' · '));

function head(s: GitStatus, buttons: Action[], w: number): ViewRow[] {
  return [
    ...summary(`${where(s)}  ->  ${sync(s)}  ·  ${counts(s)}`, s.conflicted.length ? 'red' : 'green', buttons, w),
    ...(s.operation ? [line(`A ${s.operation} is in progress. Finish or abort it before anything else.`, 'red', w)] : []),
  ];
}

function fileRows(s: GitStatus): TableRow[] {
  const view = (path: string): Action => ({ label: 'view', command: `git diff ${quoted(path)}`, run: true });
  const one = (state: string, color: ViewRow['color'], path: string, shown: string, actions: Action[]): TableRow =>
    ({ cells: [{ t: state, c: color }, shown], actions, command: `git diff ${quoted(path)}` });
  return [
    ...s.conflicted.map((p) => one('conflict', 'red', p, p, [view(p), { label: 'resolve', command: `git conflict ${quoted(p)}`, run: true }])),
    ...s.staged.map((f) => one(`staged · ${LETTER[f.code] ?? f.code}`, 'green', f.path, f.from ? `${f.from} -> ${f.path}` : f.path, [view(f.path), { label: 'unstage', command: `git unstage ${quoted(f.path)}`, run: true }])),
    ...s.unstaged.map((f) => one(LETTER[f.code] ?? f.code, 'yellow', f.path, f.path, [view(f.path), { label: 'stage', command: `git stage ${quoted(f.path)}`, run: true }])),
    ...s.untracked.map((p) => one('untracked', 'gray', p, p, [{ label: 'stage', command: `git stage ${quoted(p)}`, run: true }])),
  ];
}

function changes(s: GitStatus, w: number): ViewRow[] {
  const buttons: Action[] = s.clean ? [] : [{ label: 'Stage all', command: 'git stage .', run: true }, { label: 'Commit', command: 'git commit -m ""' }, { label: 'Stash', command: 'git stash push' }];
  const rows = fileRows(s);
  return [
    ...head(s, buttons, w), blank(),
    ...(rows.length ? table([{ head: 'STATE', width: 18 }, { head: 'FILE' }], rows, w) : [line('Nothing has changed since the last commit.', 'darkgray', w)]),
    ...(s.stashes ? [blank(), ...summary(`${s.stashes} stash(es)`, 'darkgray', [{ label: 'List', command: 'git stash list', run: true }, { label: 'Bring back', command: 'git stash pop' }], w)] : []),
  ];
}

function history(d: GitData, w: number, most = d.commits.length): ViewRow[] {
  if (!d.commits.length) return [line('No commits yet', 'darkgray', w)];
  return table(
    [{ head: 'COMMIT', width: 8 }, { head: 'DATE', width: 10 }, { head: 'AUTHOR', width: 12 }, { head: 'SUBJECT' }],
    d.commits.slice(0, most).map((c) => ({ cells: [{ t: c.hash.slice(0, 8), c: 'yellow' as const }, c.date.slice(0, 10), c.author, c.subject], actions: [{ label: 'show', command: `git show ${c.hash}`, run: true }], command: `git show ${c.hash}` })),
    w,
  );
}

function branches(d: GitData, w: number): ViewRow[] {
  const s = d.status;
  return [
    ...summary(`${d.branches.length} branch(es)  ·  on ${where(s)}`, 'green', [{ label: 'New branch', command: 'git branch new ' }, { label: 'Fetch', command: 'git fetch', run: true }], w),
    blank(),
    ...table(
      [{ head: 'BRANCH', width: Math.min(28, Math.max(12, ...d.branches.map((b) => b.name.length + 2))) }, { head: 'TRACKS', width: 18 }, { head: 'LAST COMMIT' }],
      d.branches.map((b): TableRow => ({
        cells: [{ t: `${b.current ? '●' : ' '} ${b.name}`, c: b.current ? 'green' : 'gray' }, b.upstream ?? 'local only', b.last],
        actions: b.current ? [{ label: 'current', command: 'git status', run: true }]
          : [{ label: 'switch', command: `git switch ${b.name}` }, ...(b.merged ? [{ label: 'delete', command: `git branch delete ${b.name}` }] : [])],
      })),
      w,
    ),
  ];
}

const CHECKS: Record<string, { t: string; c: ViewRow['color'] }> = {
  pass: { t: 'passing', c: 'green' }, fail: { t: 'failing', c: 'red' }, pending: { t: 'running', c: 'yellow' }, none: { t: 'none', c: 'darkgray' },
};
const REVIEW: Record<string, { t: string; c: ViewRow['color'] }> = {
  APPROVED: { t: 'approved', c: 'green' }, CHANGES_REQUESTED: { t: 'changes asked', c: 'red' }, REVIEW_REQUIRED: { t: 'waiting', c: 'yellow' },
};
const UPDATE_COLOR: Partial<Record<Update['kind'], ViewRow['color']>> = { 'check-failed': 'red', 'checks-passed': 'green', 'review-requested': 'yellow' };

/** What changed since the person last ran `pr updates`. Showing it here marks nothing seen; the button does. */
function news(d: GitData, w: number): ViewRow[] {
  if (!d.updates?.length) return [];
  return [
    ...summary(d.updatesFirst ? `Where your pull requests stand: ${d.updates.length}` : `New since you last looked: ${d.updates.length}`, 'cyan', [{ label: 'Mark seen', command: 'pr updates', run: true }], w),
    ...table([{ head: 'NUMBER', width: 7 }, { head: 'WHAT CHANGED' }], d.updates.map((u): TableRow => ({
      cells: [`#${u.number}`, { t: `${u.text}  ·  ${u.title}`, c: UPDATE_COLOR[u.kind] ?? 'gray' }],
      ...(u.kind === 'closed' ? {} : { actions: [{ label: 'view', command: `pr view ${u.number}`, run: true }], command: `pr view ${u.number}` }),
    })), w),
    blank(),
  ];
}

function prActions(p: NonNullable<GitData['pulls']>[number]): Action[] {
  return [
    { label: 'checks', command: `pr checks ${p.number}`, run: true },
    ...(p.checks === 'fail' ? [{ label: 'why', command: `pr checks ${p.number} --failed`, run: true }] : []),
    { label: 'review', command: `pr review ${p.number} --approve` },
    { label: 'comment', command: `pr comment ${p.number} -m ""` },
  ];
}

function issueRows(d: GitData, w: number): ViewRow[] {
  if (d.issues === undefined) return [];
  if (d.issues === null) return [blank(), line('Your issues: not shown; GitHub did not answer', 'darkgray', w)];
  const top = [blank(), ...summary(`Issues assigned to you: ${d.issues.length}`, 'green', [{ label: 'New issue', command: 'issue create --title ""' }], w)];
  if (!d.issues.length) return [...top, line('None are open.', 'darkgray', w)];
  return [...top, ...table([{ head: 'NUMBER', width: 7 }, { head: 'TITLE' }], d.issues.map((i): TableRow => ({
    cells: [`#${i.number}`, i.title],
    actions: [{ label: 'view', command: `issue view ${i.number}`, run: true }, { label: 'comment', command: `issue comment ${i.number} -m ""` }, { label: 'close', command: `issue close ${i.number}` }],
    command: `issue view ${i.number}`,
  })), w)];
}

/**
 * Pull requests, their checks and reviews, the issues assigned to the person, and what changed: the GitHub work in
 * one place. Reads run at once; a write only fills the command line, and the command asks before it sends.
 */
function pulls(d: GitData, w: number): ViewRow[] {
  if (d.pulls === undefined) return [line('Reading pull requests...', 'darkgray', w)];
  if (d.pulls === null) return [line('Pull requests: not shown; they need the gh program, signed in to GitHub', 'darkgray', w)];
  const top = summary(`Open pull requests: ${d.pulls.length}`, 'green', [{ label: 'Open one', command: 'pr create' }, { label: 'Mine', command: 'pr list --mine', run: true }, { label: 'To review', command: 'pr list --review', run: true }], w);
  const list = d.pulls.length ? [blank(), ...table(
    [{ head: 'NUMBER', width: 7 }, { head: 'STATE', width: 6 }, { head: 'CHECKS', width: 8 }, { head: 'REVIEW', width: 13 }, { head: 'BRANCH', width: 22 }, { head: 'TITLE' }],
    d.pulls.map((p): TableRow => ({
      cells: [`#${p.number}`, p.isDraft ? 'draft' : 'open', CHECKS[p.checks ?? 'none'] ?? CHECKS.none!, REVIEW[p.review ?? ''] ?? { t: '', c: 'darkgray' }, p.headRefName, p.title],
      actions: prActions(p),
      command: `pr view ${p.number}`,
    })),
    w,
  )] : [line('None are open.', 'darkgray', w)];
  return [...news(d, w), ...top, ...list, ...issueRows(d, w)];
}

const NO_REPOSITORY = (w: number): ViewRow[] => [line('This workspace is not a git repository, or git did not answer.', 'yellow', w), line('Start one with: git init', 'darkgray', w)];

export function gitSectionRows(section: GitSection, d: GitData | null, w: number): GitRow[] {
  if (!d) return NO_REPOSITORY(w);
  return section === 'changes' ? changes(d.status, w) : section === 'history' ? history(d, w) : section === 'branches' ? branches(d, w) : pulls(d, w);
}

/** One line on the overview: how many pull requests are open, how many fail their checks, and what is new. */
function overviewLine(d: GitData): string {
  const open = d.pulls ?? [];
  const failing = open.filter((p) => p.checks === 'fail').length;
  const parts = [`Open pull requests: ${open.length}`];
  if (failing) parts.push(`${failing} failing checks`);
  if (d.updates?.length && !d.updatesFirst) parts.push(`${d.updates.length} new since you last looked`);
  if (d.issues?.length) parts.push(`${d.issues.length} issue(s) assigned to you`);
  return `${parts.join('  ·  ')}${parts.length > 1 ? '  (Pull requests)' : ''}`;
}

/** The overview: where the branch stands, what changed, the latest commits and the pull requests. */
export function gitRows(d: GitData | null, w: number, height: number): GitRow[] {
  if (!d) return NO_REPOSITORY(w);
  const s = d.status;
  const files = fileRows(s);
  const MOST = 6;
  const rows: GitRow[] = [
    ...head(s, [{ label: 'Pull', command: 'git pull' }, { label: 'Push', command: 'git push' }, { label: 'Commit', command: 'git commit -m ""' }], w),
    blank(),
    ...(files.length ? table([{ head: 'STATE', width: 18 }, { head: 'FILE' }], files.slice(0, MOST), w) : [line('Working tree clean.', 'darkgray', w)]),
    ...(files.length > MOST ? [line(`  and ${files.length - MOST} more on Changes`, 'darkgray', w)] : []),
    blank(), heading('Latest commits', w), ...history(d, w, 5),
    ...(d.pulls === undefined ? [] : [blank(), line(d.pulls === null ? 'Pull requests: not shown; they need the gh program, signed in to GitHub' : overviewLine(d), 'darkgray', w)]),
  ];
  return rows.slice(0, Math.max(2, height));
}
