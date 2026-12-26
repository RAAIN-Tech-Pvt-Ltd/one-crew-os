/**
 * The board mapping, one file per repository at `.onecrew/board.json`. Written by setup later; this reads it and says
 * what is missing rather than guessing, because a mapping that is wrong is a move GitHub refuses at the first event.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_LABELS, DEFAULT_STATUSES, type BoardConfig, type Role, type StatusEntry } from './model.ts';

export const BOARD_FILE = join('.onecrew', 'board.json');

export const ROLES: readonly Role[] = ['backlog', 'new', 'inProgress', 'prReview', 'rework', 'readyForQA', 'qa', 'readyForStaging', 'staging', 'readyForRelease', 'released', 'dropped'];

/** A role spelled out in a config, kept only when this code knows it; an unknown one is reported, not dropped silently. */
function statusesOf(raw: unknown): { statuses: StatusEntry[]; unknown: string[] } {
  const unknown: string[] = [];
  if (!Array.isArray(raw)) return { statuses: DEFAULT_STATUSES.map((s) => ({ ...s })), unknown };
  const statuses: StatusEntry[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string') { statuses.push({ name: entry }); continue; }
    if (!entry || typeof entry !== 'object') { unknown.push(String(entry)); continue; }
    const e = entry as { role?: unknown; name?: unknown };
    if (typeof e.name !== 'string' || !e.name.trim()) { unknown.push(JSON.stringify(entry)); continue; }
    const role = typeof e.role === 'string' ? e.role : undefined;
    if (role && !ROLES.includes(role as Role)) { unknown.push(role); statuses.push({ name: e.name.trim() }); continue; }
    statuses.push({ name: e.name.trim(), ...(role ? { role: role as Role } : {}) });
  }
  return { statuses: statuses.length ? statuses : DEFAULT_STATUSES.map((s) => ({ ...s })), unknown };
}

export interface LoadedConfig {
  config: BoardConfig | null;
  /** Where it was read from, for the message that says what to write. */
  path: string;
  /** Why there is no usable config, or what was ignored in one. */
  problems: string[];
}

export function readBoardConfig(root: string): LoadedConfig {
  const path = join(root, BOARD_FILE);
  if (!existsSync(path)) return { config: null, path, problems: ['no .onecrew/board.json; create it, or pass --project <owner>/<number> to report without one'] };
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (err) {
    return { config: null, path, problems: [`.onecrew/board.json is not valid JSON: ${(err as Error).message}`] };
  }
  const o = raw as { project?: { owner?: unknown; number?: unknown }; statusField?: unknown; statuses?: unknown; labels?: { rework?: unknown; qaPassed?: unknown } } | null;
  const owner = typeof o?.project?.owner === 'string' ? o.project.owner.trim() : '';
  const number = Number(o?.project?.number);
  const problems: string[] = [];
  if (!owner || !Number.isInteger(number) || number <= 0) problems.push(`${BOARD_FILE} needs project.owner and project.number`);
  const { statuses, unknown } = statusesOf(o?.statuses);
  for (const u of unknown) problems.push(`${BOARD_FILE} names '${u}', which is not a state this code moves; it is kept by name only`);
  const config: BoardConfig | null = problems.length && (!owner || !Number.isInteger(number) || number <= 0) ? null : {
    project: { owner, number },
    statusField: typeof o?.statusField === 'string' && o.statusField.trim() ? o.statusField.trim() : 'Status',
    statuses,
    labels: { rework: typeof o?.labels?.rework === 'string' && o.labels.rework.trim() ? o.labels.rework.trim() : DEFAULT_LABELS.rework, qaPassed: typeof o?.labels?.qaPassed === 'string' && o.labels.qaPassed.trim() ? o.labels.qaPassed.trim() : DEFAULT_LABELS.qaPassed },
  };
  return { config, path, problems };
}

/** The smallest file that works, printed when there is none; the project's own statuses are read, never invented. */
export function exampleConfig(owner: string, number: number): string {
  return JSON.stringify({
    project: { owner, number },
    statusField: 'Status',
    statuses: DEFAULT_STATUSES,
    labels: DEFAULT_LABELS,
  }, null, 2);
}
