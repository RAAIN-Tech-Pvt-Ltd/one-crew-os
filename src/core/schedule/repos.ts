/**
 * Where a job works. By default it works on a worktree of the repository it is in (local). A job can instead work on
 * a fresh clone of a GitHub repository (remote), so nothing needs to be checked out on the machine, and it can be
 * given other repositories it may also change (the website, the visuals, the internal docs, a dependency).
 * A repository is a GitHub name (`owner/name`, `github:owner/name`), a git URL, or the path of a local clone.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export interface Where { remote: boolean; url?: string; path?: string }
type Git = (args: string[], cwd: string) => { code: number; out: string };

const NAME = /^[\w.-]+\/[\w.-]+$/;
const URL_FORM = /^(https:\/\/|git@|ssh:\/\/)[^\s]+$/;

/** What a repository setting points at. A name that matches a folder next to this repository is that local clone. */
export function whereIs(spec: string, root: string): Where {
  const s = spec.trim().replace(/^github:/, '');
  if (URL_FORM.test(s)) return { remote: true, url: s };
  const local = isAbsolute(s) ? s : resolve(dirname(root), s);
  if (!NAME.test(s) || existsSync(join(local, '.git'))) {
    if (!existsSync(join(local, '.git'))) throw new Error(`${spec} is not a git repository on this machine, a GitHub name (owner/name) or a git URL`);
    return { remote: false, path: local };
  }
  return { remote: true, url: `https://github.com/${s}.git` };
}

/** A working copy on its own branch: a worktree of a local clone, or a fresh clone of a remote one. */
export function prepare(spec: string, root: string, dir: string, branch: string, git: Git): { dir: string; remote: boolean } {
  const at = whereIs(spec, root);
  mkdirSync(dirname(dir), { recursive: true });
  if (existsSync(dir)) return { dir, remote: at.remote };
  const made = at.remote
    ? git(['clone', '--quiet', '--depth', '50', at.url as string, dir], dirname(dir))
    : git(['worktree', 'add', '-b', branch, dir, 'HEAD'], at.path as string);
  if (made.code !== 0) throw new Error(`could not get ${spec} to work on: ${made.out.slice(-200)}`);
  if (at.remote) {
    const b = git(['checkout', '-q', '-b', branch], dir);
    if (b.code !== 0) throw new Error(`could not start a branch in ${spec}: ${b.out.slice(-200)}`);
  }
  return { dir, remote: at.remote };
}

/** Removes a working copy made by `prepare`. */
export function release(spec: string, root: string, dir: string, branch: string, keepBranch: boolean, git: Git): void {
  let at: Where | undefined;
  try { at = whereIs(spec, root); } catch { at = undefined; }
  if (at && !at.remote && at.path) {
    git(['worktree', 'remove', '--force', dir], at.path);
    if (!keepBranch) git(['branch', '-D', branch], at.path);
  }
}
