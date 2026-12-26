/**
 * The numbers given to work items. Each branch and each worktree has its own copy of the work map, so the copy alone
 * cannot say which number is free. The next number is above every one in this repository's branches, as last fetched,
 * and above the last one given in any worktree, which is kept beside git's own data. Somebody working offline on another
 * computer can still take the same number; reading the merged map settles that (`queue-file.ts`).
 */
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { updateJson } from '../state.ts';

const git = (cwd: string, args: string[], input?: string): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, ...(input === undefined ? {} : { input }) });
  return r.status === 0 ? r.stdout : '';
};

/** The most branches looked at, the ones changed last first. */
const BRANCHES = 200;

function highestInBranches(root: string, file: string): number {
  const tips = [...new Set(git(root, ['for-each-ref', '--sort=-committerdate', `--count=${BRANCHES}`, '--format=%(objectname)', 'refs/heads', 'refs/remotes']).split('\n').filter(Boolean))];
  if (!tips.length) return 0;
  const found = git(root, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], tips.map((t) => `${t}:${file}\n`).join(''));
  const maps = [...new Set(found.split('\n').filter((l) => l.endsWith(' blob')).map((l) => l.split(' ')[0]!))];
  if (!maps.length) return 0;
  let most = 0;
  for (const m of git(root, ['cat-file', '--batch'], maps.map((b) => `${b}\n`).join('')).matchAll(/"nextId":\s*(\d+)/g)) most = Math.max(most, Number(m[1]));
  return most;
}

/** Gives numbers for one change to the map in `<root>/<dir>/queue.json`. */
export class Numbers {
  private readonly counter: string | null;
  private readonly key: string;
  private readonly root: string;
  private floor: number | undefined;

  constructor(root: string, dir: string) {
    this.root = root;
    const [common = '', prefix = ''] = git(root, ['rev-parse', '--git-common-dir', '--show-prefix']).split('\n');
    this.counter = common ? join(resolve(root, common), 'onecrew-work-numbers.json') : null;
    this.key = `${prefix}${dir}/queue.json`;
  }

  /** The next free number, at least `atLeast`; it is never given again, also when the change that asked is not saved. */
  take(atLeast: number): number {
    if (!this.counter) return atLeast;
    this.floor ??= highestInBranches(this.root, this.key);
    let n = 0;
    updateJson<Record<string, number>>(this.counter, {}, (next) => { n = Math.max(atLeast, this.floor!, next[this.key] ?? 0); next[this.key] = n + 1; });
    return n;
  }
}
