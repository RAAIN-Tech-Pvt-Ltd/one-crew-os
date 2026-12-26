/**
 * The git layer: the daily loop from branch to merged pull request without a separate git client. Everything goes
 * through the `git` CLI (no library, no second implementation of git). The safety rules are enforced here, not in the
 * clients, so the terminal, the desktop app and the web app cannot disagree:
 *   - nothing destructive without an explicit flag (no reset --hard, no clean);
 *   - no plain force-push, only --force-with-lease when asked for by name;
 *   - pull never runs on a dirty tree or in the middle of a merge or rebase;
 *   - push runs the pull-request checks first and does not go to the base branch unless the repository allows it;
 *   - a commit message is refused when it carries an agent signature the repository forbids.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findSecrets, formatReport, runChecks, signatureIn } from '../standards/checks.ts';
import type { RunReport } from '../standards/checks.ts';
import type { StandardsOptions } from '../standards/options.ts';

export class GitError extends Error {}

/** Runs git and returns stdout; a failure throws with git's own message. */
export function runGit(root: string, args: string[], input?: string): string {
  try {
    // A path is printed as it is: quoted, a name with an accent would be missed by whatever looks for that file.
    return execFileSync('git', ['-C', root, '-c', 'core.quotepath=off', ...args], {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], ...(input === undefined ? {} : { input }),
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  } catch (err) {
    const e = err as { stderr?: string | Buffer; stdout?: string | Buffer; message: string };
    const msg = `${String(e.stderr ?? '')}${String(e.stdout ?? '')}`.trim() || e.message;
    throw new GitError(`git ${args.filter((a) => !a.includes('\n')).slice(0, 4).join(' ')}: ${msg.split(/\r?\n/).slice(0, 8).join('\n')}`);
  }
}

/**
 * Copies git's index with its time. Git reads a file again when the index is not newer than the file, so a copy with a
 * time of its own hides an edit that kept the file's size and was made in the second the index was written.
 */
export function copyIndex(from: string, to: string): void {
  const { atimeMs, mtimeMs } = statSync(from);
  copyFileSync(from, to);
  utimesSync(to, atimeMs / 1000, Math.floor(mtimeMs) / 1000);
}

const tryGit = (root: string, args: string[]): string => { try { return runGit(root, args); } catch { return ''; } };

// ---- status -------------------------------------------------------------------------------------------------------

export type Operation = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect' | null;

export interface FileChange {
  path: string;
  /** Porcelain letters: M modified, A added, D deleted, R renamed, C copied, T type changed, U unmerged. */
  code: string;
  from?: string;
}

export interface GitStatus {
  branch: string;
  detached: boolean;
  head: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  staged: FileChange[];
  unstaged: FileChange[];
  untracked: string[];
  conflicted: string[];
  operation: Operation;
  stashes: number;
  clean: boolean;
}

/** Parses `git status --porcelain=v2 --branch -z`. Pure, so every platform's output is tested the same way. */
export function parseStatusV2(text: string): Omit<GitStatus, 'operation' | 'stashes'> {
  const s: Omit<GitStatus, 'operation' | 'stashes'> = { branch: '', detached: false, head: '', upstream: null, ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], conflicted: [], clean: true };
  const parts = text.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i] ?? '';
    if (!line) continue;
    if (line.startsWith('# branch.oid ')) s.head = line.slice(13, 20);
    else if (line.startsWith('# branch.head ')) { const b = line.slice(14); s.detached = b === '(detached)'; s.branch = b; }
    else if (line.startsWith('# branch.upstream ')) s.upstream = line.slice(18);
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) { s.ahead = Number(m[1]); s.behind = Number(m[2]); }
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const f = line.split(' ');
      const xy = f[1] ?? '..';
      const path = line.startsWith('1 ') ? f.slice(8).join(' ') : f.slice(9).join(' ');
      const from = line.startsWith('2 ') ? parts[++i] : undefined;
      if (xy[0] !== '.') s.staged.push({ path, code: xy[0] as string, ...(from ? { from } : {}) });
      if (xy[1] !== '.') s.unstaged.push({ path, code: xy[1] as string });
    } else if (line.startsWith('u ')) s.conflicted.push(line.split(' ').slice(10).join(' '));
    else if (line.startsWith('? ')) s.untracked.push(line.slice(2));
  }
  s.clean = !s.staged.length && !s.unstaged.length && !s.untracked.length && !s.conflicted.length;
  return s;
}

export function gitDir(root: string): string {
  const d = runGit(root, ['rev-parse', '--git-dir']).trim();
  return /^([a-zA-Z]:)?[\\/]/.test(d) ? d : join(root, d);
}

export function operationInProgress(root: string): Operation {
  const d = gitDir(root);
  if (existsSync(join(d, 'rebase-merge')) || existsSync(join(d, 'rebase-apply'))) return 'rebase';
  if (existsSync(join(d, 'MERGE_HEAD'))) return 'merge';
  if (existsSync(join(d, 'CHERRY_PICK_HEAD'))) return 'cherry-pick';
  if (existsSync(join(d, 'REVERT_HEAD'))) return 'revert';
  if (existsSync(join(d, 'BISECT_LOG'))) return 'bisect';
  return null;
}

export function isRepo(root: string): boolean {
  return tryGit(root, ['rev-parse', '--is-inside-work-tree']).trim() === 'true';
}

export function topLevel(dir: string): string | null {
  return tryGit(dir, ['rev-parse', '--show-toplevel']).trim() || null;
}

/** The repository's state. With `scope`, only what changed under that path: one project's view of the repository. */
export function status(root: string, scope?: string): GitStatus {
  if (!isRepo(root)) throw new GitError(`${root} is not a git repository (git init creates one)`);
  const base = parseStatusV2(runGit(root, ['status', '--porcelain=v2', '--branch', '-z', ...(scope ? ['--', scope] : [])]));
  const stashes = tryGit(root, ['stash', 'list']).split(/\r?\n/).filter(Boolean).length;
  return { ...base, operation: operationInProgress(root), stashes };
}

/** The base branch: the configured one, else origin's default, else main or master, whichever exists. */
export function baseBranch(root: string, o: Pick<StandardsOptions, 'baseBranch'> | null): string {
  if (o?.baseBranch) return o.baseBranch;
  const head = tryGit(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).trim();
  if (head) return head.replace(/^origin\//, '');
  for (const b of ['main', 'master']) if (tryGit(root, ['rev-parse', '--verify', '--quiet', b]).trim()) return b;
  return 'main';
}

// ---- staging and commits ------------------------------------------------------------------------------------------

export function stage(root: string, files: string[]): string[] {
  if (!files.length) throw new GitError('say which files to stage, or "." for everything');
  runGit(root, ['add', '--', ...files]);
  return status(root).staged.map((f) => f.path);
}

export function unstage(root: string, files: string[]): string[] {
  const s = status(root);
  const hasHead = Boolean(tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).trim());
  const targets = files.length ? files : s.staged.map((f) => f.path);
  if (!targets.length) return [];
  // restore --staged keeps the working-tree edits; nothing the user wrote is lost.
  if (hasHead) runGit(root, ['restore', '--staged', '--', ...targets]);
  else runGit(root, ['rm', '--cached', '-r', '--quiet', '--', ...targets]);
  return targets;
}

export interface CommitOptions {
  message: string;
  amend?: boolean;
  /** Stage every tracked change first (like commit -a). */
  all?: boolean;
  /** Skip onecrew's checks (the git hooks still run). */
  noCheck?: boolean;
  /** Allow a commit on the base branch even when the repository does not. */
  toBase?: boolean;
}

export interface CommitResult {
  head: string;
  branch: string;
  checks: RunReport | null;
}

const CONVENTIONAL = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^)]+\))?!?: \S/;

export async function commit(root: string, o: StandardsOptions | null, c: CommitOptions): Promise<CommitResult> {
  const message = c.message.trim();
  if (!message) throw new GitError('a commit needs a message (onecrew git draft suggests one from the staged diff)');
  if (/<what this change does/.test(message)) throw new GitError('the message still has the draft\'s placeholder; write the subject');
  if (o?.forbidAgentSignatures) {
    const sig = signatureIn(message, o);
    if (sig) throw new GitError(`the message carries an agent signature (${sig}), which this repository forbids; remove it`);
  }
  const secret = findSecrets(message);
  if (secret.length) throw new GitError(`the message looks like it contains a ${secret[0]}; it was not committed`);
  const s = status(root);
  if (s.conflicted.length) throw new GitError(`resolve the conflicts first: ${s.conflicted.join(', ')} (onecrew git conflicts)`);
  const base = baseBranch(root, o);
  if (!c.toBase && !o?.directToBase && s.branch === base && !c.amend) {
    throw new GitError(`you are on the base branch ${base}, and this repository does not commit to it directly. Create a branch first (onecrew git branch new <name>), or pass --to-base if you really mean it.`);
  }
  if (c.amend && s.ahead === 0 && s.upstream) throw new GitError('the last commit is already pushed; amending it would rewrite shared history. Make a new commit instead.');
  if (c.all) runGit(root, ['add', '--update']);
  const after = c.all ? status(root) : s;
  if (!after.staged.length && !c.amend) throw new GitError('nothing is staged (onecrew git stage <files>, or commit --all)');
  let checks: RunReport | null = null;
  if (!c.noCheck && o) {
    checks = await runChecks(root, o, { tier: 'fast', staged: true, message });
    if (!checks.ok) throw new GitError(`the checks fail, so nothing was committed:\n${formatReport(checks)}\nFix them; never weaken a check to pass.`);
  }
  runGit(root, ['commit', ...(c.amend ? ['--amend'] : []), '-F', '-'], message + '\n');
  const now = status(root);
  return { head: now.head, branch: now.branch, checks };
}

const TEST = /(^|\/)(tests?|__tests__|spec|e2e)(\/|$)|\.(test|spec)\.[a-z]+$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$/i;

/** A conventional commit message drafted from the staged diff. It is a draft: the subject says what to fill in. */
export function draftMessage(root: string): { message: string; files: string[] } {
  const files = runGit(root, ['diff', '-z', '--cached', '--name-only']).split('\0').filter(Boolean);
  if (!files.length) throw new GitError('nothing is staged to describe');
  const all = (re: RegExp) => files.every((f) => re.test(f));
  const type = all(/\.(md|mdx|txt|rst|adoc)$/i) ? 'docs'
    : all(TEST) ? 'test'
      : all(/^\.github\/|(^|\/)\.gitlab-ci|Jenkinsfile|azure-pipelines/) ? 'ci'
        : all(/(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.(toml|lock)|go\.(mod|sum)|requirements[^/]*\.txt|poetry\.lock|uv\.lock|pyproject\.toml)$/) ? 'build'
          : 'feat';
  const tops = [...new Set(files.map((f) => (f.includes('/') ? f.split('/')[0] : '')))];
  const scope = tops.length === 1 && tops[0] ? `(${tops[0]?.replace(/^\./, '')})` : '';
  const stat = runGit(root, ['diff', '--cached', '--shortstat']).trim();
  const body = files.slice(0, 20).map((f) => `- ${f}`).join('\n') + (files.length > 20 ? `\n- and ${files.length - 20} more` : '');
  return { message: `${type}${scope}: <what this change does, in the imperative>\n\n<why it was needed>\n\n${stat}\n${body}\n`, files };
}

export function isConventional(subject: string): boolean {
  return CONVENTIONAL.test(subject);
}

// ---- branches -----------------------------------------------------------------------------------------------------

export interface BranchInfo {
  name: string;
  current: boolean;
  upstream: string | null;
  merged: boolean;
  /** The base branch itself, which is neither merged into itself nor waiting to be. */
  base?: boolean;
  last: string;
}

export function branches(root: string, o: StandardsOptions | null): BranchInfo[] {
  const base = baseBranch(root, o);
  const merged = new Set(tryGit(root, ['branch', '--format=%(refname:short)', '--merged', base]).split(/\r?\n/).filter(Boolean));
  return runGit(root, ['branch', '--format=%(HEAD)\t%(refname:short)\t%(upstream:short)\t%(contents:subject)']).split(/\r?\n/).filter(Boolean).map((l) => {
    const [head, name = '', up = '', subject = ''] = l.split('\t');
    return { name, current: head === '*', upstream: up || null, merged: merged.has(name) && name !== base, ...(name === base ? { base: true } : {}), last: subject.slice(0, 80) };
  });
}

export interface Compare {
  branch: string;
  against: string;
  ahead: number;
  behind: number;
  commits: { hash: string; subject: string }[];
  files: string[];
}

/** How a branch differs from another (the base branch by default): commits it has that the other lacks, and the reverse. */
export function compare(root: string, o: StandardsOptions | null, branch?: string, against?: string): Compare {
  const head = branch ?? status(root).branch;
  const base = against ?? baseBranch(root, o);
  for (const ref of [head, base]) if (!BRANCH_NAME.test(ref) || !tryGit(root, ['rev-parse', '--verify', '--quiet', ref]).trim()) throw new GitError(`no branch '${ref}'`);
  const [behind = '0', ahead = '0'] = runGit(root, ['rev-list', '--left-right', '--count', `${base}...${head}`]).trim().split(/\s+/);
  const commits = runGit(root, ['log', '--format=%h\t%s', '-n', '30', `${base}..${head}`]).split(/\r?\n/).filter(Boolean)
    .map((l) => { const [hash = '', subject = ''] = l.split('\t'); return { hash, subject: subject.slice(0, 100) }; });
  const files = runGit(root, ['diff', '-z', '--name-only', `${base}...${head}`]).split('\0').filter(Boolean).slice(0, 200);
  return { branch: head, against: base, ahead: Number(ahead), behind: Number(behind), commits, files };
}

const BRANCH_NAME = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._/-]+(?<![./])$/;

export function createBranch(root: string, o: StandardsOptions | null, name: string, from?: string): string {
  if (!BRANCH_NAME.test(name)) throw new GitError(`'${name}' is not a usable branch name (letters, digits, . _ - /)`);
  const s = status(root);
  const base = from ?? baseBranch(root, o);
  const remote = tryGit(root, ['rev-parse', '--verify', '--quiet', `origin/${base}`]).trim() ? `origin/${base}` : base;
  // Uncommitted work comes along to the new branch (git switch -c keeps it), which is what someone starting a branch wants.
  // --no-track: the new branch gets its own upstream on the first push, not the base branch's.
  runGit(root, ['switch', '--no-track', '-c', name, ...(s.head ? [remote] : [])]);
  return name;
}

export function switchBranch(root: string, name: string, o: { stash?: boolean } = {}): { branch: string; stashed: boolean } {
  const s = status(root);
  if (s.operation) throw new GitError(`a ${s.operation} is in progress; finish or abort it first (onecrew git continue | abort)`);
  const dirty = s.staged.length + s.unstaged.length > 0;
  if (dirty && !o.stash) throw new GitError(`you have uncommitted changes (${[...s.staged, ...s.unstaged].slice(0, 4).map((f) => f.path).join(', ')}). Commit them, or pass --stash to put them aside and bring them back later with: onecrew git stash pop`);
  let stashed = false;
  if (dirty) { runGit(root, ['stash', 'push', '--include-untracked', '-m', `onecrew: switching from ${s.branch} to ${name}`]); stashed = true; }
  runGit(root, ['switch', name]);
  return { branch: name, stashed };
}

/** Deletes only a branch already merged into the base branch. */
export function deleteBranch(root: string, o: StandardsOptions | null, name: string): void {
  const base = baseBranch(root, o);
  if (name === base) throw new GitError(`${name} is the base branch`);
  const b = branches(root, o).find((x) => x.name === name);
  if (!b) throw new GitError(`no branch '${name}'`);
  if (b.current) throw new GitError(`${name} is checked out; switch away first`);
  if (!b.merged) throw new GitError(`${name} is not merged into ${base}, so it is kept. Merge it, or delete it yourself with git if you are sure.`);
  runGit(root, ['branch', '-d', name]);
}

// ---- sync ---------------------------------------------------------------------------------------------------------

export function fetch(root: string): string {
  return runGit(root, ['fetch', '--prune']).trim() || 'fetched';
}

export function pull(root: string, o: { rebase?: boolean } = {}): string {
  const s = status(root);
  if (s.operation) throw new GitError(`a ${s.operation} is in progress; finish or abort it first`);
  if (s.staged.length || s.unstaged.length || s.conflicted.length) throw new GitError('the working tree has uncommitted changes; commit or stash them before pulling (onecrew git stash)');
  if (!s.upstream) throw new GitError(`${s.branch} has no upstream to pull from (push it first: onecrew git push)`);
  return runGit(root, ['pull', o.rebase ? '--rebase' : '--ff-only']).trim();
}

export interface PushOptions {
  forceWithLease?: boolean;
  toBase?: boolean;
  noCheck?: boolean;
}

export async function push(root: string, o: StandardsOptions | null, p: PushOptions = {}): Promise<{ branch: string; output: string; checks: RunReport | null }> {
  const s = status(root);
  if (s.detached) throw new GitError('HEAD is detached; switch to a branch first');
  if (s.operation) throw new GitError(`a ${s.operation} is in progress; finish it first`);
  const base = baseBranch(root, o);
  if (s.branch === base && !p.toBase && !o?.directToBase) {
    throw new GitError(`refusing to push to the base branch ${base}: this repository does not allow it (directToBase is off). Push a branch and open a pull request (onecrew pr create), or pass --to-base if you really mean it.`);
  }
  if (p.forceWithLease && s.branch === base) throw new GitError('a forced push to the base branch is never done');
  let checks: RunReport | null = null;
  if (!p.noCheck && o) {
    checks = await runChecks(root, o, { tier: 'pr' });
    if (!checks.ok) throw new GitError(`the pull-request checks fail, so nothing was pushed:\n${formatReport(checks)}`);
  }
  const args = ['push', ...(p.forceWithLease ? ['--force-with-lease'] : []), ...(s.upstream ? [] : ['--set-upstream', 'origin', s.branch])];
  return { branch: s.branch, output: runGit(root, args).trim() || 'pushed', checks };
}

// ---- history, stash, tags -----------------------------------------------------------------------------------------

/** The latest commits; with `scope`, only those that touched the path: one project's history. */
export function log(root: string, n = 15, scope?: string): { hash: string; date: string; author: string; subject: string }[] {
  return tryGit(root, ['log', `-${Math.min(Math.max(n, 1), 200)}`, '--pretty=format:%h\t%as\t%an\t%s', ...(scope ? ['--', scope] : [])]).split(/\r?\n/).filter(Boolean).map((l) => {
    const [hash = '', date = '', author = '', subject = ''] = l.split('\t');
    return { hash, date, author, subject };
  });
}

export function show(root: string, ref = 'HEAD'): string {
  if (!/^[\w./~^@{}-]+$/.test(ref)) throw new GitError(`'${ref}' is not a revision`);
  return runGit(root, ['show', '--stat', '--format=%h %s%n%an, %ad%n%n%b', ref]).trim();
}

/** One commit whole: its message, the files it touched and what changed in them. */
export function showWhole(root: string, ref: string): string {
  if (!/^[0-9a-f]{4,40}$/.test(ref)) throw new GitError(`'${ref}' is not a commit`);
  return runGit(root, ['show', '--no-color', '--no-ext-diff', '--stat', '--patch', '--format=%s%n%an, %ad%n%n%b', ref]).trim();
}

/** What changed since the last commit, staged or not; an untracked file has no diff yet. */
export function diff(root: string, path?: string): string {
  return runGit(root, ['diff', '--no-color', '--no-ext-diff', 'HEAD', '--', ...(path ? [path] : [])]).trimEnd();
}

export function stash(root: string, action: 'list' | 'push' | 'pop' | 'apply' | 'drop', o: { message?: string; index?: number; yes?: boolean } = {}): string {
  const ref = `stash@{${o.index ?? 0}}`;
  const kept = tryGit(root, ['stash', 'list']).trim();
  if (action !== 'push' && action !== 'list' && !kept.split('\n').some((l) => l.startsWith(`${ref}:`))) throw new GitError(kept ? `there is no ${ref}; onecrew git stash lists what is put aside` : 'nothing is put aside, so there is nothing to bring back or drop');
  switch (action) {
    case 'list': return kept || 'nothing is put aside. Put your changes aside with: onecrew git stash push';
    case 'push': return runGit(root, ['stash', 'push', '--include-untracked', ...(o.message ? ['-m', o.message] : [])]).trim();
    case 'pop': return runGit(root, ['stash', 'pop', ref]).trim();
    case 'apply': return runGit(root, ['stash', 'apply', ref]).trim();
    case 'drop':
      if (!o.yes) throw new GitError(`dropping ${ref} deletes it for good; pass --yes to confirm`);
      return runGit(root, ['stash', 'drop', ref]).trim();
  }
}

export function tags(root: string): string[] {
  return tryGit(root, ['tag', '--sort=-creatordate']).split(/\r?\n/).filter(Boolean).slice(0, 30);
}

export function createTag(root: string, name: string, message: string): string {
  if (!/^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(name)) throw new GitError(`'${name}' is not a usable tag name`);
  runGit(root, ['tag', '-a', name, '-m', message || name]);
  return name;
}

// ---- conflicts ----------------------------------------------------------------------------------------------------

export interface Hunk {
  index: number;
  /** 1-based line of the <<<<<<< marker. */
  line: number;
  ours: string[];
  base: string[] | null;
  theirs: string[];
  oursLabel: string;
  theirsLabel: string;
}

/** The conflict hunks in a file's text (also handles diff3 / zdiff3 style with a base section). */
export function parseConflicts(text: string): Hunk[] {
  const lines = text.split('\n');
  const hunks: Hunk[] = [];
  for (let i = 0; i < lines.length; i++) {
    const start = /^<{7}(?: (.*))?$/.exec((lines[i] ?? '').replace(/\r$/, ''));
    if (!start) continue;
    const h: Hunk = { index: hunks.length, line: i + 1, ours: [], base: null, theirs: [], oursLabel: start[1] ?? 'ours', theirsLabel: 'theirs' };
    let part: 'ours' | 'base' | 'theirs' = 'ours';
    let j = i + 1;
    for (; j < lines.length; j++) {
      const l = (lines[j] ?? '').replace(/\r$/, '');
      if (/^\|{7}/.test(l) && part === 'ours') { part = 'base'; h.base = []; continue; }
      if (/^={7}$/.test(l) && part !== 'theirs') { part = 'theirs'; continue; }
      const end = /^>{7}(?: (.*))?$/.exec(l);
      if (end && part === 'theirs') { h.theirsLabel = end[1] ?? 'theirs'; break; }
      (part === 'ours' ? h.ours : part === 'base' ? (h.base as string[]) : h.theirs).push(lines[j] ?? '');
    }
    if (j >= lines.length) break; // an unterminated marker is not a conflict hunk
    hunks.push(h);
    i = j;
  }
  return hunks;
}

export type Side = 'ours' | 'theirs' | 'both';

/** Replaces one hunk (or all of them) with the chosen side. Other hunks keep their markers. */
export function resolveText(text: string, side: Side, hunk?: number): { text: string; remaining: number } {
  const lines = text.split('\n');
  const out: string[] = [];
  let index = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = (lines[i] ?? '').replace(/\r$/, '');
    if (!/^<{7}( |$)/.test(l)) { out.push(lines[i] ?? ''); continue; }
    index++;
    const ours: string[] = []; const theirs: string[] = []; const raw: string[] = [lines[i] ?? ''];
    let part: 'ours' | 'base' | 'theirs' = 'ours';
    let j = i + 1;
    let closed = false;
    for (; j < lines.length; j++) {
      const x = (lines[j] ?? '').replace(/\r$/, '');
      raw.push(lines[j] ?? '');
      if (/^\|{7}/.test(x) && part === 'ours') { part = 'base'; continue; }
      if (/^={7}$/.test(x) && part !== 'theirs') { part = 'theirs'; continue; }
      if (/^>{7}( |$)/.test(x) && part === 'theirs') { closed = true; break; }
      if (part === 'ours') ours.push(lines[j] ?? ''); else if (part === 'theirs') theirs.push(lines[j] ?? '');
    }
    if (!closed) { out.push(...raw); i = j; continue; }
    if (hunk === undefined || hunk === index) out.push(...(side === 'ours' ? ours : side === 'theirs' ? theirs : [...ours, ...theirs]));
    else out.push(...raw);
    i = j;
  }
  const result = out.join('\n');
  return { text: result, remaining: parseConflicts(result).length };
}

export function conflicts(root: string): { file: string; hunks: number }[] {
  return status(root).conflicted.map((file) => {
    let n = 0;
    try { n = parseConflicts(readFileSync(join(root, file), 'utf8')).length; } catch { n = 0; }
    return { file, hunks: n };
  });
}

function conflictedFile(root: string, file: string): string {
  const s = status(root);
  const norm = file.replace(/\\/g, '/');
  if (!s.conflicted.includes(norm)) throw new GitError(`${file} is not conflicted. Conflicted: ${s.conflicted.join(', ') || 'none'}`);
  return norm;
}

export function showConflict(root: string, file: string): Hunk[] {
  const f = conflictedFile(root, file);
  // For display only: a CRLF file keeps its endings when resolved, which reads the file again.
  const shown = (lines: string[]) => lines.map((l) => l.replace(/\r$/, ''));
  return parseConflicts(readFileSync(join(root, f), 'utf8')).map((h) => ({ ...h, ours: shown(h.ours), theirs: shown(h.theirs), base: h.base && shown(h.base) }));
}

/** Resolves a hunk or a whole file. Once no marker is left the file is staged as resolved. */
export function resolveConflict(root: string, file: string, side: Side, hunk?: number): { remaining: number; staged: boolean } {
  const f = conflictedFile(root, file);
  const full = join(root, f);
  const before = readFileSync(full, 'utf8');
  const count = parseConflicts(before).length;
  if (hunk !== undefined && (hunk < 0 || hunk >= count)) throw new GitError(`${f} has ${count} hunk(s), numbered 0 to ${count - 1}`);
  if (count === 0) {
    // No markers (a delete/modify or binary conflict): take a whole side through git itself.
    if (side === 'both') throw new GitError(`${f} has no text hunks to combine; choose ours or theirs`);
    runGit(root, ['checkout', `--${side}`, '--', f]);
    runGit(root, ['add', '--', f]);
    return { remaining: 0, staged: true };
  }
  const r = resolveText(before, side, hunk);
  writeFileSync(full, r.text);
  if (r.remaining === 0) runGit(root, ['add', '--', f]);
  return { remaining: r.remaining, staged: r.remaining === 0 };
}

export function continueOperation(root: string): string {
  const op = operationInProgress(root);
  if (!op || op === 'bisect') throw new GitError('no merge, rebase, cherry-pick or revert is in progress');
  const left = status(root).conflicted;
  if (left.length) throw new GitError(`still conflicted: ${left.join(', ')}`);
  return runGit(root, ['-c', 'core.editor=true', op, '--continue']).trim() || `${op} continued`;
}

export function abortOperation(root: string, yes: boolean): string {
  const op = operationInProgress(root);
  if (!op || op === 'bisect') throw new GitError('no merge, rebase, cherry-pick or revert is in progress');
  if (!yes) throw new GitError(`aborting the ${op} throws away the resolutions made so far; pass --yes to confirm`);
  runGit(root, [op, '--abort']);
  return `${op} aborted`;
}
