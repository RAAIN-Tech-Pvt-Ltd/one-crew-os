/**
 * How a finished change leaves the worktree. A job's `mode` says how far it goes:
 *
 *   report   keeps nothing and says what it would change
 *   propose  pushes a branch and opens a draft pull request
 *   branch   pushes a branch, with no pull request
 *   push     pushes straight to the branch named in `target`, any branch including main; never a force push
 *
 * Every kept change carries a change record in `.changes/` with the problem, the sources, the plan, the stages, the
 * files, the checks and what is left for a person. A job may set `unchecked` to skip the repository checks and the
 * commit and push hooks. That is written in the record, the commit, the summary and the pull request. Two things
 * are never skipped: the scan for secrets in the change, and the protected paths and file limit.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findSecrets } from '../standards/checks.ts';
import type { Job } from './schedule.ts';

export const MODES = ['report', 'propose', 'branch', 'push'] as const;
export type Mode = (typeof MODES)[number];
export const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/;

/** The files of the change that look like they hold a secret. */
export function secretsIn(dir: string, files: readonly string[]): string[] {
  const problems: string[] = [];
  for (const f of files) {
    let text: string;
    try { text = readFileSync(join(dir, f), 'utf8'); } catch { continue; }
    if (text.length > 2_000_000 || text.includes('\u0000')) continue;
    for (const name of findSecrets(text)) problems.push(`${f}: looks like a ${name}`);
  }
  return problems;
}

export interface RecordFacts {
  summary: readonly string[];
  files: readonly string[];
  plan?: string;
  review?: string;
  sources: string;
  unchecked: boolean;
  mode: Mode;
  target?: string;
}

/** The change record the template asks for, written by the job for a change it made. */
export function changeRecord(job: Job, date: string, f: RecordFacts): string {
  const where = f.mode === 'push' ? `pushed straight to ${f.target}` : f.mode === 'branch' ? 'pushed as a branch' : 'proposed as a draft pull request';
  return [
    `# ${date}: Scheduled job ${job.id}`,
    '',
    '- **Issue:** none',
    '- **Type:** chore',
    `- **Branch:** ${f.target ?? `onecrew/${job.id}`}`,
    '- **Release:** none',
    '- **Status:** partial',
    '',
    '## Problem',
    '',
    `The job worked from ${f.sources}.`,
    '',
    '## Options',
    '',
    f.plan ? `The plan the job made first:\n\n${f.plan}` : 'The job made no separate plan.',
    '',
    '## Summary of changes',
    '',
    '| Area | Change |',
    '| ---- | ------ |',
    ...f.files.map((file) => `| \`${file}\` | changed by the job |`),
    '',
    '## Verification',
    '',
    ...f.summary.filter((l) => /^(Checks|Result|Account and spend|Stages|Attempts):/.test(l)).map((l) => `- ${l}`),
    ...(f.unchecked ? ['', '**The job skipped the repository checks and the commit and push hooks by its own setting (`unchecked`). Nothing here was checked. The scan for secrets and the protected-path and file-limit rules still ran.**'] : []),
    '',
    ...(f.review ? ['## Review by a second agent', '', f.review, ''] : []),
    '**Not run:** a person has not read this change; it was made by an agent started by a schedule.',
    '',
    '## Release note',
    '',
    `None. ${where}.`,
    '',
  ].join('\n');
}

export function writeRecord(dir: string, job: Job, stamp: string, text: string): string {
  const rel = `.changes/${stamp.slice(0, 10)}-${job.id}-${stamp.slice(11).replace(/\D/g, '')}.md`;
  mkdirSync(join(dir, '.changes'), { recursive: true });
  writeFileSync(join(dir, rel), text, 'utf8');
  return rel;
}
