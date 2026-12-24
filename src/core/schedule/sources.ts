/**
 * What an agent job works from. A job names one or more sources and may mix them:
 *
 *   fromCheck  a check's finding (find and fix: the job starts only when the check finds something)
 *   item       one or more work items, comma separated
 *   issues     one or more GitHub issues; a closed issue is skipped
 *   files      one or more documents in the repository (a todo list, a plan, notes); a path outside it is refused
 *   prompt     the owner's own instruction, written into the job
 *
 * The owner's prompt is an instruction. Everything else (a finding, an issue, a document) is data about the
 * repository: it can be wrong or hostile, so it is handed over marked as data and never as instructions.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Job } from './schedule.ts';

export interface Gathered {
  /** There is something to do. A job with only a check starts when the check finds something; the others, when they are open. */
  found: boolean;
  /** The owner's instruction, if the job has one. */
  task?: string;
  /** What the job works on, marked by source. */
  data: string;
  /** Why a source was left out, for the summary. */
  skipped: string[];
}

export interface SourceIo {
  check(job: Job): Promise<{ found: boolean; text: string }>;
  item(id: string): { open: boolean; text: string } | undefined;
  /** `gh issue view`; undefined when it cannot be read. */
  issue(n: number): { open: boolean; text: string } | undefined;
  root: string;
}

export const MAX_FILE_BYTES = 200_000;
const PER_SOURCE = 6000;

export const list = (v: string | undefined): string[] => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);

export function readDocument(root: string, name: string): { text: string } | { problem: string } {
  const path = resolve(root, name);
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel.startsWith('..') || rel.split(sep).includes('..')) return { problem: `${name} is outside the repository` };
  if (!existsSync(path) || !statSync(path).isFile()) return { problem: `${name} does not exist` };
  if (statSync(path).size > MAX_FILE_BYTES) return { problem: `${name} is larger than ${MAX_FILE_BYTES / 1000} KB` };
  return { text: readFileSync(path, 'utf8').slice(0, PER_SOURCE) };
}

export async function gather(job: Job, io: SourceIo): Promise<Gathered> {
  const data: string[] = [];
  const skipped: string[] = [];
  let found = false;
  let anyOpenSource = false;

  if (job.fromCheck) {
    const r = await io.check(job);
    if (r.found) { found = true; data.push(`Finding of the ${job.fromCheck} check:\n${r.text}`); } else skipped.push(`the ${job.fromCheck} check found nothing`);
  }
  for (const id of list(job.item)) {
    const it = io.item(id);
    if (!it) skipped.push(`work item ${id} does not exist`);
    else if (!it.open) skipped.push(`work item ${id} is closed`);
    else { anyOpenSource = true; data.push(`Work item ${id}:\n${it.text}`); }
  }
  for (const n of job.issues ?? []) {
    const it = io.issue(n);
    if (!it) skipped.push(`issue #${n} could not be read`);
    else if (!it.open) skipped.push(`issue #${n} is closed`);
    else { anyOpenSource = true; data.push(`GitHub issue #${n}:\n${it.text}`); }
  }
  for (const f of job.files ?? []) {
    const d = readDocument(io.root, f);
    if ('problem' in d) skipped.push(d.problem); else { anyOpenSource = true; data.push(`Document ${f}:\n${d.text}`); }
  }
  if (anyOpenSource || job.prompt || job.session) found = true;
  const task = [job.prompt, job.task ? `The task of the job owner:\n${job.task}` : ''].filter(Boolean).join('\n\n');
  return { found, ...(task ? { task } : {}), data: data.join('\n\n---\n\n'), skipped };
}

/** The sources of a job, in words, for the summary and the list. */
export function describeSources(job: Job): string {
  return [
    job.fromCheck ? `a finding of the ${job.fromCheck} check` : '',
    job.item ? `work item ${list(job.item).join(', ')}` : '',
    job.issues?.length ? `issue ${job.issues.map((n) => `#${n}`).join(', ')}` : '',
    job.files?.length ? `document ${job.files.join(', ')}` : '',
    job.session ? `the conversation of session ${job.session}` : '',
    job.prompt ? 'its own instruction' : '',
  ].filter(Boolean).join(' and ');
}
