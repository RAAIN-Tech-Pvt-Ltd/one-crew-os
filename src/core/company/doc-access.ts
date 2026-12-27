/**
 * Who may open which part of the company's documents. Closed by default: a company owner may do everything, anyone else
 * only what a rule gives them. A rule gives a role, a department, a GitHub team, one person or everyone a level on a
 * folder or file, for good or until a day. It holds for everything beneath, except under a part that is kept apart:
 * rules from above stop there, so payroll can sit inside finance and stay closed to the rest of finance.
 *
 * Every way in asks `levelOn`: the pages, the terminal, search, the chat and the assistants.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { companyRecord } from './home.ts';
import { findDepartment, properName, sameDepartment } from './department-list.ts';
import { departments } from './departments.ts';
import { employees, PROFILES, snapshot, type Resolved } from './people.ts';

export const LEVELS = ['view', 'edit', 'manage'] as const;
export type Level = (typeof LEVELS)[number];
export interface DocRule {
  id: string;
  /** A folder or file of the company repository; empty for all of it. */
  path: string;
  /** `everyone`, `role:<authority>`, `department:<name>`, `team:<slug>` or `person:<id>`. */
  to: string;
  level: Level;
  /** The last day it holds. */
  until?: string;
  by: string;
  at: string;
}
export interface DocAccess { version: 1; rules: DocRule[]; /** Parts that rules from above do not reach. */ apart: string[] }

export const docAccessFile = (root: string): string => companyRecord(root, 'document-access.json');
/** Whether the company has begun to use rules. A company server applies them from the start, a computer once there are any. */
export const hasDocAccess = (root: string): boolean => existsSync(docAccessFile(root));
export const readDocAccess = (root: string): DocAccess => readRecord<DocAccess>(docAccessFile(root), { version: 1, rules: [], apart: [] });
const save = (root: string, a: DocAccess): void => writeJsonAtomic(docAccessFile(root), a);

/** A path as the rules hold it: forward slashes, no way out of the repository, nothing hidden. */
export function cleanPath(path: string): string {
  const parts = path.replaceAll('\\', '/').split('/').filter((p) => p !== '');
  if (parts.some((p) => p === '..' || p === '.' || p.startsWith('.') || /[\0-\x1f:*?"<>|]/.test(p))) throw new Error('that is not a folder or file of the company\'s documents');
  return parts.join('/');
}
const under = (path: string, folder: string): boolean => folder === '' || path === folder || path.startsWith(`${folder}/`);

function matches(to: string, p: Resolved): boolean {
  const at = to.indexOf(':'), kind = at < 0 ? to : to.slice(0, at), name = to.slice(at + 1).toLowerCase();
  if (kind === 'everyone') return true;
  if (kind === 'role') return p.authority === name;
  if (kind === 'department') return sameDepartment(p.employee.department, name);
  if (kind === 'person') return p.employee.id.toLowerCase() === name;
  return kind === 'team' && p.teams.some((t) => t.toLowerCase() === name);
}
export const holds = (r: DocRule, now = Date.now()): boolean => !r.until || new Date(now).toISOString().slice(0, 10) <= r.until;

/** Why a person has a level: the rule that gives it, or that they own the company. */
export interface Held { level: Level; rule?: DocRule }
export function heldOn(a: DocAccess, p: Resolved, path: string, now = Date.now()): Held | undefined {
  if (p.employee.status !== 'active') return undefined;
  if (p.authority === 'company_owner') return { level: 'manage' };
  if (path.split('/').some((x) => x.startsWith('.'))) return undefined;
  // The nearest part kept apart above the path: only rules at or below it count.
  const wall = a.apart.filter((x) => under(path, x)).sort((x, y) => y.length - x.length)[0];
  let best: Held | undefined;
  for (const r of a.rules) {
    if (!under(path, r.path) || (wall !== undefined && !under(r.path, wall)) || !holds(r, now) || !matches(r.to, p)) continue;
    if (!best || LEVELS.indexOf(r.level) > LEVELS.indexOf(best.level)) best = { level: r.level, rule: r };
  }
  return best;
}
export const levelOn = (a: DocAccess, p: Resolved, path: string, now = Date.now()): Level | undefined => heldOn(a, p, path, now)?.level;
export const mayDoc = (a: DocAccess, p: Resolved, path: string, need: Level, now = Date.now()): boolean => { const l = levelOn(a, p, path, now); return l !== undefined && LEVELS.indexOf(l) >= LEVELS.indexOf(need); };

/** A file filter for search and the chat, read once for a question. */
export function docFilter(root: string, p: Resolved, now = Date.now()): (path: string) => boolean {
  const a = readDocAccess(root);
  return (path) => mayDoc(a, p, path, 'view', now);
}

export const toWords = (to: string): string => {
  const [kind, name = ''] = to.split(/:(.*)/s);
  return kind === 'everyone' ? 'everyone' : kind === 'role' ? `every ${name.replaceAll('_', ' ')}` : kind === 'department' ? `the ${properName(name)} department` : kind === 'team' ? `the GitHub team ${name}` : name;
};
const place = (path: string): string => path || 'all company documents';

function known(root: string, to: string): string {
  const [kind, name = ''] = to.trim().split(/:(.*)/s);
  if (kind === 'everyone') return 'everyone';
  const people = employees(root);
  const found = kind === 'role' ? PROFILES.find((x) => x === name.toLowerCase())
    : kind === 'department' ? findDepartment(departments(root), name)?.id
      : kind === 'person' ? people.find((e) => e.id.toLowerCase() === name.toLowerCase() && e.status === 'active')?.id
        : kind === 'team' ? snapshot(root)?.teams.find((t) => t.slug.toLowerCase() === name.toLowerCase())?.slug : undefined;
  if (!found) throw new Error(`${to} is not a role, department, team or person of this company. Say everyone, role:<role>, department:<name>, team:<name> or person:<id>`);
  return `${kind}:${found}`;
}
/** Only someone who manages a part may change who opens it, so nobody can give away more than they hold. */
function manager(a: DocAccess, p: Resolved, path: string, now: number): void {
  if (!mayDoc(a, p, path, 'manage', now)) throw new Error(`you may not change who opens ${place(path)}`);
}

export function giveAccess(root: string, p: Resolved, i: { path: string; to: string; level: string; until?: string }, now = Date.now()): string {
  const a = readDocAccess(root), path = cleanPath(i.path), to = known(root, i.to), level = LEVELS.find((l) => l === i.level);
  if (!level) throw new Error('choose view, edit or manage');
  if (i.until && (!/^\d{4}-\d{2}-\d{2}$/.test(i.until) || Number.isNaN(Date.parse(i.until)) || i.until < new Date(now).toISOString().slice(0, 10))) throw new Error('the last day must be a date from today on, such as 2027-01-31');
  manager(a, p, path, now);
  const rule: DocRule = { id: randomUUID().slice(0, 8), path, to, level, ...(i.until ? { until: i.until } : {}), by: p.employee.id, at: new Date(now).toISOString() };
  save(root, { ...a, rules: [...a.rules.filter((r) => !(r.path === path && r.to === to)), rule] });
  return `${toWords(to)} may ${level} ${place(path)}${i.until ? ` until ${i.until}` : ''}`;
}

export function endAccess(root: string, p: Resolved, id: string, now = Date.now()): string {
  const a = readDocAccess(root), r = a.rules.find((x) => x.id === id);
  if (!r) throw new Error('that rule is not there any more');
  manager(a, p, r.path, now);
  save(root, { ...a, rules: a.rules.filter((x) => x !== r) });
  return `${toWords(r.to)} no longer has ${r.level} on ${place(r.path)} by that rule`;
}

export function keepApart(root: string, p: Resolved, path: string, on: boolean, now = Date.now()): string {
  const a = readDocAccess(root), at = cleanPath(path);
  if (!at) throw new Error('choose a folder or file to keep apart');
  // Whoever ends it must manage what lies above too, or they would open the part to people they do not decide on.
  manager(a, p, at, now);
  if (!on) manager({ ...a, apart: a.apart.filter((x) => x !== at) }, p, at.includes('/') ? at.slice(0, at.lastIndexOf('/')) : '', now);
  save(root, { ...a, apart: on ? [...new Set([...a.apart, at])].sort() : a.apart.filter((x) => x !== at) });
  return on ? `${at} is kept apart: only rules on it, or on something inside it, count` : `${at} follows the rules of the folders above it again`;
}

/** The rules in one person's own name, when they have left. */
export function endAllFor(root: string, id: string): void {
  const a = readDocAccess(root), rules = a.rules.filter((r) => r.to.toLowerCase() !== `person:${id.toLowerCase()}`);
  if (rules.length !== a.rules.length) save(root, { ...a, rules });
}

/** Rules follow a folder that moves, and end with one that is gone for good. */
export function moveRules(root: string, from: string, to: string): void {
  if (!hasDocAccess(root)) return;
  const a = readDocAccess(root), at = (p: string): string => (under(p, from) && from ? `${to}${p.slice(from.length)}` : p);
  save(root, { ...a, rules: a.rules.map((r) => ({ ...r, path: at(r.path) })), apart: a.apart.map(at) });
}
