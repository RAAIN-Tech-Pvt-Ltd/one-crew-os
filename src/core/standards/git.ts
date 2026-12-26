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
