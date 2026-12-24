/**
 * `--until-branch-merged` for personal rules (issue 221): a rule that ends once a branch is merged into the
 * repository's main line, or deleted. It reads only what git on this computer knows, so a merge on the forge shows
 * after the next fetch or pull; nothing is asked of the network.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/** The branch a rule waits on, the line it must reach, and where it left that line when the rule was added. */
export interface BranchEnd { repo: string; branch: string; into: string; fork: string }
export type BranchState = 'merged' | 'deleted' | 'open';
export type BranchCheck = (b: BranchEnd) => BranchState;

const git = (repo: string, args: string[]): string | null => {
  try {
    return execFileSync('git', ['-C', repo, ...args], { windowsHide: true, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return null; }
};
const ref = (repo: string, name: string): string | null => git(repo, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]);

/** The line a branch merges into: the remote's default branch, else the first of dev, main or master that exists. */
function mainLine(repo: string): string | null {
  const head = git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (head) return head.replace(/^origin\//, '');
  return ['dev', 'main', 'master'].find((b) => ref(repo, b) || ref(repo, `origin/${b}`)) ?? null;
}
const tipOf = (repo: string, branch: string): string | null => ref(repo, `refs/heads/${branch}`) ?? ref(repo, `refs/remotes/origin/${branch}`);
const lineOf = (repo: string, into: string): string | null => ref(repo, `refs/remotes/origin/${into}`) ?? ref(repo, `refs/heads/${into}`);

/** What a rule waits on, for `branch` or the branch checked out in `repo`; refuses what could never end. */
export function branchEndOf(repo: string, branch?: string): BranchEnd {
  const root = resolve(repo);
  if (git(root, ['rev-parse', '--is-inside-work-tree']) !== 'true') throw new Error('--until-branch-merged needs a git repository: run it inside one');
  const name = branch ?? git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (!name) throw new Error('--until-branch-merged needs a branch: none is checked out here, so name one');
  const into = mainLine(root);
  if (!into) throw new Error('--until-branch-merged could not tell which branch this repository merges into');
  if (name === into) throw new Error(`${name} is the branch others merge into, so it is never merged; name a feature branch`);
  const tip = tipOf(root, name);
  if (!tip) throw new Error(`there is no branch ${name} in this repository`);
  const line = lineOf(root, into)!;
  const fork = git(root, ['merge-base', tip, line]) ?? '';
  return { repo: root, branch: name, into, fork };
}

/**
 * Merged when the branch's newest commit is on the main line and is not where it started from (a branch with no work
 * of its own is not yet merged); deleted when neither this computer nor its copy of the remote has it. Anything git
 * cannot answer counts as open, so a rule never ends by accident.
 */
export const gitBranchCheck: BranchCheck = (b) => {
  if (git(b.repo, ['rev-parse', '--git-dir']) === null) return 'open';
  const tip = tipOf(b.repo, b.branch);
  if (!tip) return 'deleted';
  const line = lineOf(b.repo, b.into);
  if (!line || tip === b.fork) return 'open';
  try {
    execFileSync('git', ['-C', b.repo, 'merge-base', '--is-ancestor', tip, line], { windowsHide: true, timeout: 5000, stdio: 'ignore' });
    return 'merged';
  } catch { return 'open'; }
};
