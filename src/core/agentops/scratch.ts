/**
 * A throwaway copy of a project, for work that only reads but runs on an agent onecrew cannot hold to read-only: OpenCode,
 * as the free fallback or when a person names it (#82). Claude Code, Codex and Gemini have a read-only mode; OpenCode's
 * permission settings differ between its versions, so the copy is what keeps the person's files as they were. Whatever
 * the agent changes stays in the copy, which is removed when the run ends.
 *
 * A git project is cloned at its current commit, its uncommitted changes applied and its untracked files copied, so the
 * agent reads what the person sees, history included. Anything else is copied whole, without `node_modules` or `.git`.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

export interface Scratch {
  /** Where the agent runs: the same place inside the copy as the work's own folder inside the project. */
  cwd: string;
  remove: () => void;
}

/** Git with the person's diff settings set aside, so the patch it prints is one `git apply` reads. */
const git = (cwd: string, args: string[], input?: Buffer): Buffer =>
  execFileSync('git', ['-c', 'diff.noprefix=false', '-c', 'core.quotepath=false', ...args], { cwd, input, maxBuffer: 512 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });

const quiet = (cwd: string, args: string[]): string | undefined => {
  try { return git(cwd, args).toString().trim(); } catch { return undefined; }
};

const SKIP = /[\\/](node_modules|\.git)$/;

export function scratchCopy(cwd: string, parent: string = tmpdir()): Scratch {
  const dir = mkdtempSync(join(parent, 'onecrew-copy-'));
  const remove = (): void => rmSync(dir, { recursive: true, force: true });
  try {
    const top = quiet(cwd, ['rev-parse', '--show-toplevel']);
    const head = top ? quiet(top, ['rev-parse', '--verify', '--quiet', 'HEAD']) : undefined;
    if (!top || !head) {
      const copy = join(dir, 'project');
      cpSync(cwd, copy, { recursive: true, filter: (src) => !SKIP.test(src) });
      return { cwd: copy, remove };
    }
    const repo = join(dir, 'repo');
    // A clone reads none of the project's own settings, so its line-ending choice is passed on: else the copy differs.
    const eol = quiet(top, ['config', '--get', 'core.autocrlf']);
    git(top, ['clone', '--quiet', '--no-hardlinks', '--no-checkout', ...(eol ? ['--config', `core.autocrlf=${eol}`] : []), top, repo]);
    git(repo, ['checkout', '--quiet', '--detach', head]);
    const changes = git(top, ['diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', 'HEAD']);
    if (changes.length) git(repo, ['apply', '--binary', '--whitespace=nowarn'], changes);
    for (const file of git(top, ['ls-files', '--others', '--exclude-standard', '-z']).toString().split('\0').filter(Boolean)) {
      const to = join(repo, file);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(join(top, file), to, { recursive: true });
    }
    return { cwd: join(repo, relative(realpathSync(top), realpathSync(cwd))), remove };
  } catch (e) {
    remove();
    throw e;
  }
}
