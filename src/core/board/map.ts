/**
 * Which status each state moves to, changed without editing JSON: setup's "map" choice, and the same choice afterwards
 * from the command line and the deck. Only an option the project already has can be chosen; nothing here creates a
 * status, so a mapping written here is one GitHub accepts at the first move.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BOARD_FILE, ROLES } from './config.ts';
import { DEFAULT_LABELS, DEFAULT_STATUSES, type BoardConfig, type Role, type StatusEntry } from './model.ts';

/** Each state in the words a person reads; the role ids stay in the file. */
export const STATE_WORDS: Record<Role, string> = {
  backlog: 'backlog',
  new: 'new',
  inProgress: 'in progress',
  prReview: 'pull request review',
  rework: 'needs rework',
  readyForQA: 'ready for QA',
  qa: 'QA',
  readyForStaging: 'ready for staging',
  staging: 'staging',
  readyForRelease: 'ready for release',
  released: 'released',
  dropped: 'dropped',
};

const flat = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** `inProgress`, `in-progress` and `In Progress` all name the same state; anything else is not one. */
export function roleOf(word: string): Role | undefined {
  const w = flat(word);
  return ROLES.find((r) => flat(r) === w || flat(STATE_WORDS[r]) === w);
}

export interface Suggestion {
  role: Role;
  /** The status the state should move to, or null when the project has nothing that fits. */
  status: string | null;
  /** `kept`: already mapped to an option the project has. `same name`: the default name matches an option. */
  how: 'kept' | 'same name' | 'none';
}

/**
 * For each state, the status it would use. A mapping that names a real option is kept; otherwise an option with the
 * default's name (ignoring case and spacing) is proposed; otherwise nothing, because guessing at a near name moves
 * issues somewhere the team did not mean.
 */
export function suggest(statuses: readonly StatusEntry[] | null, live: readonly string[]): Suggestion[] {
  const taken = new Set<string>();
  const out: Suggestion[] = [];
  for (const role of ROLES) {
    const mapped = statuses?.find((s) => s.role === role)?.name;
    if (mapped && live.includes(mapped)) { out.push({ role, status: mapped, how: 'kept' }); taken.add(mapped); continue; }
    out.push({ role, status: null, how: 'none' });
  }
  for (const s of out) {
    if (s.status) continue;
    const name = DEFAULT_STATUSES.find((d) => d.role === s.role)?.name ?? STATE_WORDS[s.role];
    const match = live.find((o) => !taken.has(o) && flat(o) === flat(name));
    if (match) { s.status = match; s.how = 'same name'; taken.add(match); }
  }
  return out;
}

/**
 * The statuses with one state moved onto `to` (or unmapped, when `to` is null), in the project's own order, which is
 * the forward order moves follow. The status that held the state keeps its place without it; a status that held
 * another state gives that state up, and the caller is told which.
 */
export function remap(statuses: readonly StatusEntry[], live: readonly string[], role: Role, to: string | null): { statuses: StatusEntry[]; displaced?: Role } {
  let displaced: Role | undefined;
  const next: StatusEntry[] = statuses.map((s) => (s.role === role ? { name: s.name } : { ...s }));
  if (to !== null) {
    const at = next.find((s) => s.name === to);
    if (at) {
      if (at.role && at.role !== role) displaced = at.role;
      at.role = role;
    } else {
      next.push({ role, name: to });
    }
  }
  return { statuses: ordered(next, live), ...(displaced ? { displaced } : {}) };
}

/** Every suggestion applied, and mapped names the project does not have dropped. */
export function applySuggestions(statuses: readonly StatusEntry[] | null, live: readonly string[]): StatusEntry[] {
  const kept = (statuses ?? []).filter((s) => live.includes(s.name)).map((s) => ({ name: s.name }));
  for (const s of suggest(statuses, live)) {
    if (!s.status) continue;
    const at = kept.find((k) => k.name === s.status);
    if (at) (at as StatusEntry).role = s.role; else kept.push({ role: s.role, name: s.status } as StatusEntry);
  }
  return ordered(kept as StatusEntry[], live);
}

function ordered(statuses: StatusEntry[], live: readonly string[]): StatusEntry[] {
  const rank = (s: StatusEntry) => { const i = live.indexOf(s.name); return i < 0 ? live.length : i; };
  return statuses
    .map((s, i) => ({ s, i }))
    .sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i)
    .map(({ s }) => (s.role ? { role: s.role, name: s.name } : { name: s.name }));
}

/**
 * Writes the statuses into `.onecrew/board.json`, keeping every other key the file has. A new file gets the project and
 * the default label. Each status sits on one line, so a change to the mapping is a one-line diff.
 */
export function writeMapping(root: string, config: Pick<BoardConfig, 'project' | 'statusField'>, statuses: readonly StatusEntry[]): string {
  const path = join(root, BOARD_FILE);
  let raw: Record<string, unknown> = {};
  if (existsSync(path)) {
    try { raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; } catch { raw = {}; }
  }
  const out: Record<string, unknown> = {
    project: raw.project ?? config.project,
    statusField: raw.statusField ?? config.statusField,
    ...raw,
    statuses: '__STATUSES__',
  };
  if (!('labels' in out)) out.labels = { ...DEFAULT_LABELS };
  const lines = statuses.map((s, i) => `    { ${s.role ? `"role": ${JSON.stringify(s.role)}, ` : ''}"name": ${JSON.stringify(s.name)} }${i < statuses.length - 1 ? ',' : ''}`);
  const text = JSON.stringify(out, null, 2).replace('"__STATUSES__"', statuses.length ? `[\n${lines.join('\n')}\n  ]` : '[]');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${text}\n`);
  return path;
}
