/**
 * The company repository on a company server. What people change through the web is committed as them, and sent to the
 * repository's origin when it has one, so the records on the server and in everyone's clone are the same history.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 120_000, env: { ...env, GIT_TERMINAL_PROMPT: '0' } });
  if (r.error) throw new Error(`git could not run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`git ${args.find((a) => !a.startsWith('-')) ?? ''} did not work: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ').slice(0, 300)}`);
  return r.stdout.trim();
}

const ONECREW = ['-c', 'user.name=onecrew', '-c', 'user.email=onecrew@localhost'];
const quiet = (cwd: string, args: string[]): string => { try { return git(cwd, args); } catch { return ''; } };
export const originOf = (root: string): string => quiet(root, ['remote', 'get-url', 'origin']);

export interface Synced { committed: boolean; pushed: boolean; problem?: string; held?: Held }

/** What someone pushed that decides who may do what. It waits here until the company owner takes it in or refuses it. */
export interface Held {
  commit: string;
  /** Who the commits say wrote them. Anyone can write any name there, so it is shown and never trusted. */
  by: string[];
  files: string[];
  /** The changes to people, in words. */
  people: string[];
}
/** Records computers send by themselves, which give nobody any access. Everything else in `.onecrew/` waits, so a new kind of record is guarded from its first day. */
const OPEN = [/^\.onecrew\/company\/agent-work\/[^/]+\/[^/]+\.jsonl$/, /^\.onecrew\/company\/objectives\.json$/];
const guarded = (f: string): boolean => /^\.onecrew(\/|$)/i.test(f) && !OPEN.some((x) => x.test(f));
const HELD = 'someone pushed a change to who may do what, so nothing was taken in or sent. The company owner decides on it under Server, Records and copies';

interface Row { id: string; authority?: string; status?: string; githubId?: number; department?: string }
function peopleAt(root: string, commit: string): Map<string, Row> | undefined {
  const t = quiet(root, ['show', `${commit}:.onecrew/company/employees.json`]);
  if (!t) return new Map();
  try { return new Map((JSON.parse(t) as { employees: Row[] }).employees.map((e) => [e.id, e])); } catch { return undefined; }
}
function peopleChanges(root: string, from: string, to: string): string[] {
  const was = peopleAt(root, from), is = peopleAt(root, to);
  if (!was || !is) return ['the list of people cannot be read'];
  const out: string[] = [], fields = [['authority', 'role'], ['status', 'status'], ['githubId', 'GitHub account'], ['department', 'department']] as const;
  for (const [id, e] of is) {
    const had = was.get(id);
    if (!had) out.push(`${id} is added as ${String(e.authority).replaceAll('_', ' ')}`);
    else for (const [f, name] of fields) if (had[f] !== e[f]) out.push(`${id}: ${name} ${String(had[f]).replaceAll('_', ' ')} becomes ${String(e[f]).replaceAll('_', ' ')}`);
  }
  for (const id of was.keys()) if (!is.has(id)) out.push(`${id} is removed`);
  return out;
}
/** What of the pushed commits must wait. A history that shares nothing with this one is compared as a whole. */
function heldIn(root: string, tip: string): Held | undefined {
  const base = quiet(root, ['merge-base', 'HEAD', tip]) || 'HEAD';
  const files = git(root, ['diff', '--name-only', '--no-renames', '-z', base, tip]).split('\0').filter((f) => f && guarded(f));
  if (!files.length) return undefined;
  const by = [...new Set(quiet(root, ['log', '--format=%an', `${base}..${tip}`]).split('\n').filter(Boolean))];
  return { commit: tip, by: by.slice(0, 10), files: files.slice(0, 50), people: peopleChanges(root, base, tip).slice(0, 50) };
}

/** Commits what changed as the person who changed it, then brings in and sends out. A failed push keeps the commit and says so. */
export function saveCompany(root: string, who: { id: string; githubId: number; login: string }, message: string): Synced {
  if (!existsSync(join(root, '.git'))) return { committed: false, pushed: false, problem: 'the company folder is not a git repository' };
  const me = { name: who.id, email: `${who.githubId}+${who.login}@users.noreply.github.com` };
  const committed = quiet(root, ['status', '--porcelain']) !== '';
  try {
    if (committed) {
      git(root, ['add', '-A']);
      git(root, ['-c', `user.name=${me.name}`, '-c', `user.email=${me.email}`, 'commit', '-q', '-m', message]);
    }
    return { committed, ...syncCompany(root) };
  } catch (e) { return { committed: false, pushed: false, problem: (e as Error).message }; }
}

/**
 * Takes in what others pushed and sends what this server has. Anyone who may push to the repository could otherwise make
 * themselves an owner, so a push that touches access is held. `accept` is the commit the owner looked at: a later one is held again.
 */
export function syncCompany(root: string, accept?: string): { pushed: boolean; problem?: string; held?: Held } {
  if (!originOf(root)) return { pushed: false };
  try {
    const branch = git(root, ['symbolic-ref', '--short', 'HEAD']);
    git(root, ['fetch', '-q', 'origin']);
    const tip = quiet(root, ['rev-parse', '--verify', `origin/${branch}`]);
    if (tip) {
      const held = tip === accept ? undefined : heldIn(root, tip);
      if (held) return { pushed: false, problem: HELD, held };
      try { git(root, [...ONECREW, 'rebase', '-q', tip]); }
      catch (e) { quiet(root, ['rebase', '--abort']); throw new Error(`the server and origin changed the same records, so nothing was sent: ${(e as Error).message}`); }
      if (git(root, ['rev-parse', 'HEAD']) === tip) return { pushed: true };
    }
    git(root, ['push', '-q', '-u', 'origin', `HEAD:${branch}`]);
    return { pushed: true };
  } catch (e) { return { pushed: false, problem: (e as Error).message }; }
}

/**
 * Refuses the held change: the other pushed work is taken in, the access records stay as this server has them, and that is
 * sent as a new commit, so the repository's history keeps both. It is put together in a folder of its own, so the
 * refused records are never in force, not even for a moment.
 */
export function refuseHeld(root: string, commit: string, who: { id: string; githubId: number; login: string }): { pushed: boolean; problem?: string; held?: Held } {
  const branch = git(root, ['symbolic-ref', '--short', 'HEAD']);
  git(root, ['fetch', '-q', 'origin']);
  if (quiet(root, ['rev-parse', '--verify', `origin/${branch}`]) !== commit) throw new Error('something else was pushed since you looked; look at it again');
  const held = heldIn(root, commit);
  if (!held) return syncCompany(root);
  if (quiet(root, ['status', '--porcelain'])) throw new Error('the server is saving a change right now; try again');
  const had = git(root, ['rev-parse', 'HEAD']), at = join(mkdtempSync(join(tmpdir(), 'onecrew-refuse-')), 'work');
  try {
    git(root, ['worktree', 'add', '-q', '--detach', at, had]);
    // In a rebase, "theirs" are this server's own commits.
    git(at, [...ONECREW, 'rebase', '-q', '-X', 'theirs', commit]);
    const wrong = git(at, ['diff', '--name-only', '--no-renames', '-z', had, 'HEAD']).split('\0').filter((f) => f && guarded(f));
    for (const f of wrong) git(at, quiet(at, ['cat-file', '-t', `${had}:${f}`]) ? ['checkout', '-q', had, '--', f] : ['rm', '-q', '-f', '--', f]);
    if (quiet(at, ['status', '--porcelain'])) git(at, ['-c', `user.name=${who.id}`, '-c', `user.email=${who.githubId}+${who.login}@users.noreply.github.com`, 'commit', '-q', '-m', `OneCrew: ${who.id} refused a pushed change to access (${commit.slice(0, 10)})`]);
    git(root, ['reset', '-q', '--hard', git(at, ['rev-parse', 'HEAD'])]);
  } finally {
    quiet(root, ['worktree', 'remove', '--force', at]);
    rmSync(join(at, '..'), { recursive: true, force: true });
    quiet(root, ['worktree', 'prune']);
  }
  return syncCompany(root);
}

export function connectOrigin(root: string, repo: string): { pushed: boolean; problem?: string; held?: Held } {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('name the repository as owner/name');
  const url = `https://github.com/${repo}.git`, had = originOf(root);
  if (had && had !== url) throw new Error(`the company repository is already ${had}`);
  if (!had) git(root, ['remote', 'add', 'origin', url]);
  const r = syncCompany(root);
  // Held is an answer: the repository is right, and the owner decides on what is in it.
  if (r.held) return r;
  // A wrong name must be correctable, so an address that did not answer is not kept.
  if (r.problem && !had) quiet(root, ['remote', 'remove', 'origin']);
  if (r.problem) throw new Error(r.problem);
  return r;
}
