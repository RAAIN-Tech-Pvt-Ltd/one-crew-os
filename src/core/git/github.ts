/**
 * GitHub through the user's own `gh` login. Reads are free; every write (create, ready, merge, close, issue, release)
 * needs `yes`, which a client sets only after the person confirmed. Pull request text is drafted from the change
 * record, the commits, the diff and the check evidence, and it says what was not verified.
 */
import { refused } from './refused.ts';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { findSecrets, signatureIn } from '../standards/checks.ts';
import type { StandardsOptions } from '../standards/options.ts';
import { lastChecks } from '../work/brief.ts';
import { clean } from '../work/model.ts';
import { GitError, baseBranch, runGit, status } from './git.ts';
import { checkState, type CheckState } from '../board/reconcile.ts';

export type Gh = (args: string[], input?: string) => string;

/** `gh` for one repository, whatever folder this process runs in: every command, also those that take no `-R`. */
export const ghIn = (cwd: string, repo?: string): Gh => (args, input) => gh(args, input, { cwd, ...(repo ? { env: { ...process.env, GH_REPO: repo } } : {}) });
export const ghCli: Gh = (args, input) => gh(args, input);

function gh(args: string[], input: string | undefined, at: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): string {
  try {
    return execFileSync('gh', args, {
      ...at,
      encoding: 'utf8', timeout: 120_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], ...(input === undefined ? {} : { input }),
    });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string };
    const said = e.code === 'ENOENT' ? 'ENOENT' : String(e.stderr || e.message), why = refused('', said).message;
    // What this names by itself is said; the rest stays in gh's own words, which say more than a line.
    throw new GitError(/^GitHub (refused|has no)/.test(why) ? `gh ${args.slice(0, 2).join(' ')}: ${said.trim().split(/\r?\n/).slice(0, 6).join('\n')}` : why);
  }
}

function needYes(yes: boolean | undefined, what: string): void {
  if (!yes) throw new GitError(`${what} writes to GitHub; confirm with --yes`);
}

function checkText(o: StandardsOptions | null, text: string, what: string): void {
  if (o?.forbidAgentSignatures) {
    const sig = signatureIn(text, o);
    if (sig) throw new GitError(`the ${what} carries an agent signature (${sig}), which this repository forbids`);
  }
  const secret = findSecrets(text);
  if (secret.length) throw new GitError(`the ${what} looks like it contains a ${secret[0]}; nothing was sent`);
}

// ---- drafting -----------------------------------------------------------------------------------------------------

/** The change record this branch added or changed most recently, if the repository keeps them in `.changes/`. */
export function changeRecord(root: string, base: string): { file: string; text: string } | null {
  const range = ['diff', '--name-only', `${mergeBase(root, base)}...HEAD`];
  let touched: string[] = [];
  try { touched = runGit(root, range).split(/\r?\n/).filter((f) => /^\.changes\/(?!_template|README).+\.md$/i.test(f)); } catch { touched = []; }
  let dirty: string[] = [];
  try {
    dirty = readdirSync(join(root, '.changes')).filter((f) => f.endsWith('.md') && !/^(_template|README)/i.test(f)).map((f) => `.changes/${f}`)
      .filter((f) => !touched.includes(f) && runGit(root, ['status', '--porcelain', '--', f]).trim());
  } catch { dirty = []; }
  const all = [...touched, ...dirty].sort((a, b) => mtime(join(root, b)) - mtime(join(root, a)));
  const file = all[0];
  if (!file) return null;
  try { return { file, text: readFileSync(join(root, file), 'utf8') }; } catch { return null; }
}

const mtime = (p: string): number => { try { return statSync(p).mtimeMs; } catch { return 0; } };

function mergeBase(root: string, base: string): string {
  for (const b of [`origin/${base}`, base]) {
    try { return runGit(root, ['merge-base', b, 'HEAD']).trim(); } catch { /* try the next */ }
  }
  return 'HEAD~1';
}

export interface PrDraft {
  title: string;
  body: string;
  base: string;
  branch: string;
  commits: string[];
  source: 'change record' | 'commits';
}

export function draftPr(root: string, o: StandardsOptions | null): PrDraft {
  const s = status(root);
  const base = baseBranch(root, o);
  if (s.branch === base) throw new GitError(`you are on the base branch ${base}; a pull request comes from another branch`);
  const mb = mergeBase(root, base);
  const commits = runGit(root, ['log', '--pretty=format:%s', `${mb}..HEAD`]).split(/\r?\n/).filter(Boolean).map((c) => clean(c, 120));
  const files = runGit(root, ['diff', '-z', '--name-only', `${mb}...HEAD`]).split('\0').filter(Boolean);
  const stat = runGit(root, ['diff', '--shortstat', `${mb}...HEAD`]).trim();
  const record = changeRecord(root, base);
  const areas = new Map<string, number>();
  for (const f of files) { const a = f.includes('/') ? (f.split('/')[0] as string) : '(root)'; areas.set(a, (areas.get(a) ?? 0) + 1); }
  const title = record ? (/^#\s+(.+)$/m.exec(record.text)?.[1] ?? commits.at(-1) ?? s.branch) : commits.length === 1 ? (commits[0] as string) : (commits.at(-1) ?? s.branch);
  const evidence = `## Evidence\n\n- onecrew checks: ${lastChecks(root)}\n- ${stat || 'no diff'}\n- areas: ${[...areas.entries()].map(([a, n]) => `${a} (${n})`).join(', ') || 'none'}`;
  const unverified = '## Not verified\n\n- **missing**: say what this change was not tested on (platforms, data, integrations).';
  const body = record
    ? `${record.text.replace(/^#\s+.+\n+/, '').trim()}\n\n${evidence}\n`
    : `## Summary\n\n**missing**: what this changes and why.\n\n## Commits\n\n${commits.map((c) => `- ${c}`).join('\n') || '- none'}\n\n${evidence}\n\n${unverified}\n`;
  return { title: clean(title, 120), body, base, branch: s.branch, commits, source: record ? 'change record' : 'commits' };
}

// ---- pull requests ------------------------------------------------------------------------------------------------

export interface PrSummary {
  number: number;
  title: string;
  state: string;
  isDraft: boolean;
  headRefName: string;
  url: string;
  /** The checks on its latest commit as one state, and GitHub's review decision ('' when none is needed or given). */
  checks: CheckState;
  review: string;
}

/** Which pull requests: everyone's, the person's own, the ones waiting for their review, or drafts. */
export type PrWho = 'all' | 'mine' | 'review' | 'draft';

export function prList(gh: Gh, state: 'open' | 'closed' | 'merged' | 'all' = 'open', who: PrWho = 'all'): PrSummary[] {
  const filter = who === 'mine' ? ['--author', '@me'] : who === 'review' ? ['--search', 'review-requested:@me'] : who === 'draft' ? ['--draft'] : [];
  type Raw = Omit<PrSummary, 'checks' | 'review'> & { statusCheckRollup?: unknown; reviewDecision?: unknown };
  return (JSON.parse(gh(['pr', 'list', '--state', state, ...filter, '--limit', '50', '--json', 'number,title,state,isDraft,headRefName,url,statusCheckRollup,reviewDecision'])) as Raw[])
    .map(({ statusCheckRollup, reviewDecision, ...p }) => ({
      ...p, title: clean(p.title, 120), checks: checkState(statusCheckRollup).state, review: typeof reviewDecision === 'string' ? reviewDecision : '',
    }));
}

export function prView(gh: Gh, ref?: string): Record<string, unknown> {
  const v = JSON.parse(gh(['pr', 'view', ...(ref ? [ref] : []), '--json', 'number,title,state,isDraft,url,baseRefName,headRefName,mergeable,reviewDecision,additions,deletions,changedFiles'])) as Record<string, unknown>;
  if (typeof v.title === 'string') v.title = clean(v.title, 120);
  return v;
}

export interface CheckRun { name: string; state: string; bucket?: string; link?: string }

export function prChecks(gh: Gh, ref?: string): CheckRun[] {
  try {
    return JSON.parse(gh(['pr', 'checks', ...(ref ? [ref] : []), '--json', 'name,state,bucket,link'])) as CheckRun[];
  } catch (err) {
    if (/no checks reported/i.test((err as Error).message)) return [];
    throw err;
  }
}

export function prCreate(root: string, gh: Gh, o: StandardsOptions | null, p: { title?: string; body?: string; ready?: boolean; yes?: boolean }): string {
  needYes(p.yes, 'creating a pull request');
  const s = status(root);
  if (!s.upstream) throw new GitError(`${s.branch} is not pushed yet: onecrew git push`);
  if (s.ahead > 0) throw new GitError(`${s.ahead} commit(s) are not pushed yet: onecrew git push`);
  const d = draftPr(root, o);
  const title = (p.title ?? d.title).trim();
  const body = p.body ?? d.body;
  checkText(o, `${title}\n${body}`, 'pull request text');
  return gh(['pr', 'create', '--base', d.base, '--head', d.branch, '--title', title, '--body-file', '-', ...(p.ready ? [] : ['--draft'])], body).trim();
}

export function prReady(gh: Gh, ref: string | undefined, yes?: boolean): string {
  needYes(yes, 'marking a pull request ready');
  return gh(['pr', 'ready', ...(ref ? [ref] : [])]).trim() || 'marked ready for review';
}

export function prMerge(gh: Gh, ref: string | undefined, method: 'squash' | 'merge' | 'rebase', yes?: boolean): string {
  needYes(yes, 'merging a pull request');
  const failing = prChecks(gh, ref).filter((c) => c.bucket === 'fail' || /fail|error|cancel/i.test(c.state));
  if (failing.length) throw new GitError(`checks fail on this pull request (${failing.map((c) => c.name).join(', ')}); nothing was merged`);
  return gh(['pr', 'merge', ...(ref ? [ref] : []), `--${method}`, '--delete-branch=false']).trim() || 'merged';
}

export function prClose(gh: Gh, ref: string, yes?: boolean): string {
  needYes(yes, 'closing a pull request');
  return gh(['pr', 'close', ref]).trim() || 'closed';
}

const number = (ref: string, what: string): string => {
  if (!/^#?\d+$/.test(ref.trim())) throw new GitError(`${what} needs a number, such as 12`);
  return ref.trim().replace(/^#/, '');
};

/** A comment on a pull request or an issue: checked for secrets and agent signatures before it is sent. */
export function comment(gh: Gh, o: StandardsOptions | null, kind: 'pr' | 'issue', ref: string, text: string, yes?: boolean): string {
  needYes(yes, `commenting on ${kind === 'pr' ? 'a pull request' : 'an issue'}`);
  const body = text.trim();
  if (!body) throw new GitError('a comment needs text');
  checkText(o, body, 'comment');
  return gh([kind, 'comment', number(ref, 'a comment'), '--body-file', '-'], body).trim() || 'commented';
}

export type Verdict = 'approve' | 'changes' | 'comment';

/** A review of a pull request: approve, ask for changes (which needs a reason) or comment. One summary, no line notes. */
export function prReview(gh: Gh, o: StandardsOptions | null, ref: string, verdict: Verdict, text: string, yes?: boolean): string {
  needYes(yes, 'reviewing a pull request');
  const body = text.trim();
  if (verdict !== 'approve' && !body) throw new GitError(verdict === 'changes' ? 'asking for changes needs the reason' : 'a review comment needs text');
  if (body) checkText(o, body, 'review');
  const flag = verdict === 'approve' ? '--approve' : verdict === 'changes' ? '--request-changes' : '--comment';
  return gh(['pr', 'review', number(ref, 'a review'), flag, ...(body ? ['--body-file', '-'] : [])], body || undefined).trim() || (verdict === 'approve' ? 'approved' : verdict === 'changes' ? 'changes requested' : 'review comment sent');
}

/** Wait for a pull request's checks to finish, then return them as they ended. */
export function prChecksWatch(gh: Gh, ref?: string): CheckRun[] {
  try { gh(['pr', 'checks', ...(ref ? [ref] : []), '--watch', '--fail-fast=false', '--interval', '15']); } catch (err) {
    if (/no checks reported/i.test((err as Error).message)) return [];
    // gh exits non-zero when a check failed; the list below says which.
  }
  return prChecks(gh, ref);
}

export interface FailedRun { id: number; name: string; url: string; log: string[] }

/**
 * The failed workflow runs behind a pull request's checks, each with the last lines of its failing steps' log, so the
 * cause is read in the terminal. Log text is untrusted output: it is shown, never acted on, and secrets are cut.
 */
export function failedRuns(gh: Gh, ref?: string, lines = 30): FailedRun[] {
  const ids = [...new Set(prChecks(gh, ref)
    .filter((c) => c.bucket === 'fail')
    .map((c) => /\/actions\/runs\/(\d+)/.exec(c.link ?? '')?.[1])
    .filter((x): x is string => Boolean(x)))];
  return ids.map((id) => {
    const v = JSON.parse(gh(['run', 'view', id, '--json', 'databaseId,name,url'])) as { databaseId: number; name: string; url: string };
    let log: string[] = [];
    try { log = gh(['run', 'view', id, '--log-failed']).split(/\r?\n/).filter(Boolean).slice(-lines).map((l) => (findSecrets(l).length ? '[a line that looked like a secret was left out]' : l.slice(0, 300))); } catch { log = ['(the log could not be read)']; }
    return { id: v.databaseId, name: clean(v.name, 120), url: v.url, log };
  });
}

/** Run a workflow's failed jobs again. One rerun per call; it never edits the workflow. */
export function rerunFailed(gh: Gh, runId: string, yes?: boolean): string {
  needYes(yes, 'running failed jobs again');
  return gh(['run', 'rerun', number(runId, 'a rerun'), '--failed']).trim() || `run ${runId}: failed jobs started again`;
}

// ---- issues and releases ------------------------------------------------------------------------------------------

/** Whose issues: all of them, the ones assigned to the person, or the ones that mention them. */
export type IssueWho = 'all' | 'assigned' | 'mentions';

export function issueList(gh: Gh, state: 'open' | 'closed' | 'all' = 'open', who: IssueWho = 'all'): { number: number; title: string; state: string; url: string }[] {
  const filter = who === 'assigned' ? ['--assignee', '@me'] : who === 'mentions' ? ['--mention', '@me'] : [];
  return (JSON.parse(gh(['issue', 'list', '--state', state, ...filter, '--limit', '50', '--json', 'number,title,state,url'])) as { number: number; title: string; state: string; url: string }[])
    .map((i) => ({ ...i, title: clean(i.title, 120) }));
}

export interface IssueComment { author: string; at: string; body: string }

export function issueView(gh: Gh, ref: string): Record<string, unknown> {
  // The body and comments are untrusted text; they are returned for a person to read, marked, and never stored.
  const v = JSON.parse(gh(['issue', 'view', ref, '--json', 'number,title,state,url,labels,assignees,body,comments'])) as Record<string, unknown>;
  const comments = ((v.comments as { author?: { login?: string }; createdAt?: string; body?: string }[] | undefined) ?? [])
    .slice(-10).map((c): IssueComment => ({ author: c.author?.login ?? 'unknown', at: c.createdAt ?? '', body: String(c.body ?? '').slice(0, 1500) }));
  return { ...v, title: clean(String(v.title ?? ''), 160), body: String(v.body ?? '').slice(0, 4000), comments, untrusted: true };
}

/** Close an issue as done or as not planned, or open it again. */
export function issueState(gh: Gh, ref: string, to: 'completed' | 'not planned' | 'open', yes?: boolean): string {
  needYes(yes, to === 'open' ? 'reopening an issue' : 'closing an issue');
  const n = number(ref, 'closing or reopening');
  return (to === 'open' ? gh(['issue', 'reopen', n]) : gh(['issue', 'close', n, '--reason', to])).trim() || (to === 'open' ? 'reopened' : `closed as ${to}`);
}

/**
 * Add or remove a label. Only a label the repository already has: labels are set up by people, and this never makes one.
 */
export function issueLabel(gh: Gh, ref: string, change: 'add' | 'remove', label: string, yes?: boolean): string {
  needYes(yes, 'changing an issue\'s labels');
  const n = number(ref, 'a label change');
  const name = label.trim();
  if (!name) throw new GitError('name the label');
  if (change === 'add') {
    const have = (JSON.parse(gh(['label', 'list', '--limit', '500', '--json', 'name'])) as { name: string }[]).map((l) => l.name);
    const match = have.find((h) => h.toLowerCase() === name.toLowerCase());
    if (!match) throw new GitError(`this repository has no label '${name}'; labels are set up by people, so none was made`);
    return gh(['issue', 'edit', n, '--add-label', match]).trim() || `#${n}: added ${match}`;
  }
  return gh(['issue', 'edit', n, '--remove-label', name]).trim() || `#${n}: removed ${name}`;
}

/** Assign an issue to people (a login, or @me), or take someone off it. */
export function issueAssign(gh: Gh, ref: string, change: 'add' | 'remove', who: string, yes?: boolean): string {
  needYes(yes, 'changing who an issue is assigned to');
  const n = number(ref, 'assigning');
  const login = who.trim();
  if (!/^@?[A-Za-z0-9-]{1,39}$/.test(login)) throw new GitError(`'${who}' is not a GitHub login`);
  return gh(['issue', 'edit', n, change === 'add' ? '--add-assignee' : '--remove-assignee', login]).trim() || `#${n}: ${change === 'add' ? 'assigned to' : 'taken off'} ${login}`;
}

export function issueCreate(gh: Gh, o: StandardsOptions | null, p: { title: string; body?: string; yes?: boolean }): string {
  needYes(p.yes, 'creating an issue');
  const title = p.title.trim();
  if (!title) throw new GitError('an issue needs a title');
  checkText(o, `${title}\n${p.body ?? ''}`, 'issue text');
  return gh(['issue', 'create', '--title', title, '--body-file', '-'], p.body ?? '').trim();
}

/** Release notes from the change records and commits since the last tag. */
export function draftRelease(root: string): { since: string | null; notes: string } {
  let since: string | null = null;
  try { since = runGit(root, ['describe', '--tags', '--abbrev=0']).trim() || null; } catch { since = null; }
  const range = since ? `${since}..HEAD` : 'HEAD';
  const commits = runGit(root, ['log', '--pretty=format:%s', range]).split(/\r?\n/).filter(Boolean).map((c) => clean(c, 120));
  let records: string[] = [];
  try { records = [...new Set(runGit(root, ['log', '--name-only', '--pretty=format:', range]).split(/\r?\n/).filter((f) => /^\.changes\/(?!_template|README).+\.md$/i.test(f)))]; } catch { records = []; }
  const titles = records.map((f) => { try { return /^#\s+(.+)$/m.exec(readFileSync(join(root, f), 'utf8'))?.[1] ?? f; } catch { return f; } });
  const group = (re: RegExp) => commits.filter((c) => re.test(c));
  const features = group(/^feat/); const fixes = group(/^fix/); const other = commits.filter((c) => !/^(feat|fix)/.test(c));
  const section = (t: string, xs: string[]) => (xs.length ? `## ${t}\n\n${xs.map((x) => `- ${x}`).join('\n')}\n\n` : '');
  return { since, notes: `${section('Changes', titles)}${section('Features', features)}${section('Fixes', fixes)}${section('Other', other)}`.trim() + '\n' };
}

export function releaseCreate(root: string, gh: Gh, o: StandardsOptions | null, p: { tag: string; yes?: boolean }): string {
  needYes(p.yes, 'creating a release');
  if (!/^[A-Za-z0-9._/-]+$/.test(p.tag)) throw new GitError(`'${p.tag}' is not a usable tag`);
  const { notes } = draftRelease(root);
  checkText(o, notes, 'release notes');
  return gh(['release', 'create', p.tag, '--draft', '--title', p.tag, '--notes-file', '-'], notes).trim();
}
