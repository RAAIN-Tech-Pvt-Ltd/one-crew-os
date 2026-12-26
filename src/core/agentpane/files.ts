/** `@` in an account tab's input names a file of the workspace: the matching ones are offered while it is typed. */
import { execFileSync } from 'node:child_process';
import type { Slash } from './suggest.ts';

const MOST = 50;
const known = new Map<string, { at: number; files: string[] }>();

/** The tracked and new files of the workspace, read again after a few seconds; ignored files are not offered. */
function filesOf(root: string, now = Date.now()): string[] {
  const had = known.get(root);
  if (had && now - had.at < 5_000) return had.files;
  let files: string[] = [];
  try {
    files = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000, maxBuffer: 16 * 1024 * 1024 }).split('\0').filter(Boolean);
  } catch { /* not a repository: nothing is offered, and a typed path is still sent as it is */ }
  known.set(root, { at: now, files });
  return files;
}

/** The lines that completing the last `@word` would give. Nothing once a file is named in full. */
export function fileMenu(root: string, typed: string, list: (root: string) => string[] = filesOf): Slash[] {
  const m = /^(.*?)(?:^|(?<=\s))@([^\s@]*)$/.exec(typed);
  if (!m) return [];
  const [, before = '', word = ''] = m;
  const wanted = word.toLowerCase();
  const files = list(root);
  if (files.includes(word)) return [];
  // A name that starts with what was typed comes before a path that only holds it.
  const rank = (f: string) => (f.split('/').at(-1)!.toLowerCase().startsWith(wanted) ? 0 : 1);
  return files.filter((f) => f.toLowerCase().includes(wanted))
    .sort((a, b) => rank(a) - rank(b) || a.length - b.length)
    .slice(0, MOST)
    .map((f): Slash => ({ name: `${before}@${f}`, label: `@${f}`, about: '', where: 'here' }));
}
