/**
 * The schedule file, `.onecrew/schedule.json`: read and written whole, and checked each way. Kept apart from run.ts,
 * so what only edits the schedule (role triggers, the hub) does not load the runner and everything it sends through.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validate, type ScheduleFile } from './schedule.ts';

export const SCHEDULE_FILE = join('.onecrew', 'schedule.json');

export function readSchedule(root: string): ScheduleFile {
  const path = join(root, SCHEDULE_FILE);
  if (!existsSync(path)) return { version: 1, jobs: [] };
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new Error(`${SCHEDULE_FILE} is not valid JSON: ${(e as Error).message}`); }
  const v = validate(raw);
  if (!v.ok) throw new Error(`${SCHEDULE_FILE} has problems:\n${v.problems.map((p) => `  - ${p}`).join('\n')}`);
  return v.file;
}

export function writeSchedule(root: string, file: ScheduleFile): void {
  const v = validate(file);
  if (!v.ok) throw new Error(v.problems.join('; '));
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(join(root, SCHEDULE_FILE), `${JSON.stringify(file, null, 2)}\n`);
}
