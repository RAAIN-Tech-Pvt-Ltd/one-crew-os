/**
 * The company repository on a company server. What people change through the web is committed as them, and sent to the
 * repository's origin when it has one, so the records on the server and in everyone's clone are the same history.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 120_000, env: { ...env, GIT_TERMINAL_PROMPT: '0' } });
  if (r.error) throw new Error(`git could not run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`git ${args.find((a) => !a.startsWith('-')) ?? ''} did not work: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ').slice(0, 300)}`);
  return r.stdout.trim();
}

const quiet = (cwd: string, args: string[]): string => { try { return git(cwd, args); } catch { return ''; } };
export const originOf = (root: string): string => quiet(root, ['remote', 'get-url', 'origin']);

export interface Synced { committed: boolean; pushed: boolean; problem?: string }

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

/** Takes in what others pushed and sends what this server has. */
export function syncCompany(root: string): { pushed: boolean; problem?: string } {
  if (!originOf(root)) return { pushed: false };
  try {
    const branch = git(root, ['symbolic-ref', '--short', 'HEAD']);
    git(root, ['fetch', '-q', 'origin']);
    if (quiet(root, ['rev-parse', '--verify', `origin/${branch}`])) {
      try { git(root, ['-c', 'user.name=onecrew', '-c', 'user.email=onecrew@localhost', 'rebase', '-q', `origin/${branch}`]); }
      catch (e) { quiet(root, ['rebase', '--abort']); throw new Error(`the server and origin changed the same records, so nothing was sent: ${(e as Error).message}`); }
      if (git(root, ['rev-parse', 'HEAD']) === git(root, ['rev-parse', `origin/${branch}`])) return { pushed: true };
    }
    git(root, ['push', '-q', '-u', 'origin', `HEAD:${branch}`]);
    return { pushed: true };
  } catch (e) { return { pushed: false, problem: (e as Error).message }; }
}

export function connectOrigin(root: string, repo: string): { pushed: boolean; problem?: string } {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('name the repository as owner/name');
  const url = `https://github.com/${repo}.git`, had = originOf(root);
  if (had && had !== url) throw new Error(`the company repository is already ${had}`);
  if (!had) git(root, ['remote', 'add', 'origin', url]);
  const r = syncCompany(root);
  // A wrong name must be correctable, so an address that did not answer is not kept.
  if (r.problem && !had) quiet(root, ['remote', 'remove', 'origin']);
  if (r.problem) throw new Error(r.problem);
  return r;
}
