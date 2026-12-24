/**
 * The accounts a repository and its work tools use, for `account list`: the GitHub login from the GitHub CLI, and where
 * work items come from. Only names are read; the GitHub CLI keeps its token, which is never read here.
 */
import { runCapture } from '../proc.ts';
import { findStandardsRoot } from '../standards/checks.ts';
import { loadOptions } from '../standards/options.ts';

export interface AccountLine { label: string; detail: string }

/** Logins the GitHub CLI reports for github.com. Empty when gh is missing or nobody is logged in. */
export async function githubLogins(): Promise<AccountLine[]> {
  const r = await runCapture('gh', ['auth', 'status', '--hostname', 'github.com'], 20000);
  const text = `${r.stdout}\n${r.stderr}`;
  if (r.code !== 0 && !/Logged in/i.test(text)) return [{ label: 'GitHub', detail: 'not signed in: gh auth login' }];
  const names = [...text.matchAll(/account\s+(\S+)/g)].map((m) => m[1]!.replace(/[.,]$/, ''));
  return names.length ? names.map((n) => ({ label: 'GitHub', detail: `${n} (gh login)` })) : [{ label: 'GitHub', detail: 'signed in' }];
}

/** Where this workspace's work items come from, from its standards settings. */
export function workTracker(cwd: string): AccountLine[] {
  const root = findStandardsRoot(cwd);
  const o = root ? loadOptions(root) : null;
  const source = o?.work?.source ?? 'manual';
  const detail = source === 'github' ? `GitHub issues${o?.work?.repo ? ` in ${o.work.repo}` : ''} (read through gh)` : source === 'markdown' ? `checklist ${o?.work?.markdownFile ?? ''}` : 'added by hand (work add)';
  return [{ label: 'Work items', detail }];
}
