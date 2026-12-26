/** A git command's output, or empty when git fails or is missing; kept apart so the checks and the layers both use it. */
import { execFileSync } from 'node:child_process';

export function git(root: string, args: string[]): string {
  try {
    // Paths are printed as they are: quoted, a file with an accent in its name would pass every check unread.
    return execFileSync('git', ['-C', root, '-c', 'core.quotepath=off', ...args], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return '';
  }
}

/**
 * The files a git command names. Git puts a name with a quote, a tab or a line break in quotes and escapes it, and then
 * nothing finds that file: `-z` gives every name as it is.
 */
export function paths(root: string, args: readonly string[]): string[] {
  return git(root, [args[0]!, '-z', ...args.slice(1)]).split('\0').filter(Boolean);
}
