/**
 * Access to the company Drive beyond the layout: a person, a role, a department or everyone may view or edit one folder of
 * the structure, or one file or folder inside it, for good or until a day. What is given on a folder reaches everything
 * in it, because Google Drive passes a folder's sharing on. Only a company owner gives it.
 */
import { randomUUID } from 'node:crypto';
import { findDepartment, properName, STANDARD, standardOf, type Named } from '../company/department-list.ts';
import { tree } from '../company/scopes.ts';
import { employees, PROFILES, type Employee } from '../company/people.ts';
import type { DriveApi, DriveFile } from './api.ts';
import { expand, parentKey, readConfig, slug, type DriveConfig, type Expanded, type Rule } from './layout.ts';

export interface DriveGrant {
  id: string;
  /** A folder of the structure by its key, or `file:<id>` for one file or folder inside it. */
  on: string;
  name: string;
  /** `everyone`, `role:<authority>`, `department:<name>` or `person:<id>`. */
  to: string;
  level: 'view' | 'edit';
  /** The last day it holds. */
  until?: string;
  by: string;
  at: string;
}
const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);
export const grantHolds = (g: Pick<DriveGrant, 'until'>, now = Date.now()): boolean => !g.until || dayOf(now) <= g.until;
/** A last day as it is typed: a date from today on, or none. */
export function lastDay(v: unknown, now = Date.now()): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)) || v < dayOf(now)) throw new Error('the last day must be a date from today on, such as 2027-01-31');
  return v;
}

const add = (r: Rule, to: string): Rule => {
  const [kind, name = ''] = to.split(/:(.*)/s);
  return kind === 'everyone' ? { ...r, everyone: true } : kind === 'person' ? { ...r, people: [...(r.people ?? []), name] } : kind === 'department' ? { ...r, departments: [...(r.departments ?? []), name] }
    : { ...r, profiles: [...(r.profiles ?? []), name as Employee['authority']] };
};
/** Whether a folder of the structure is this one or lies in it. */
export function within(layout: readonly Expanded[], key: string, top: string): boolean {
  for (let at: string | undefined = key, hops = 0; at !== undefined && hops < 20; hops++) {
    if (at === top) return true;
    const e = layout.find((x) => x.key === at);
    at = e && parentKey(e);
  }
  return false;
}

/** The structure with what was given beyond it added to its rules. */
export function withGrants(layout: Expanded[], grants: readonly DriveGrant[] = [], now = Date.now()): Expanded[] {
  const live = grants.filter((g) => !g.on.startsWith('file:') && grantHolds(g, now));
  return !live.length ? layout : layout.map((e) => live.filter((g) => !e.closed && within(layout, e.key, g.on)).reduce((x, g) => ({ ...x, read: add(x.read, g.to), ...(g.level === 'edit' ? { write: add(x.write, g.to) } : {}) }), e));
}
/** The departments the Drive has folders for: the company's own, and those it was given a folder for before. */
export function driveDepartments(root: string, config: DriveConfig): Named[] {
  const own: Named[] = tree(root).departments.map((d) => ({ id: d.id, name: d.name }));
  if (!own.length) own.push(...STANDARD.filter((s) => s.usual));
  for (const d of [...(config.departments ?? []), ...Object.keys(config.folders).flatMap((k) => /^departments\/([^/]+)$/.exec(k)?.[1] ?? [])]) if (!findDepartment(own, d)) own.push({ id: standardOf(d)?.id ?? slug(d), name: properName(d) });
  return own;
}
/** The structure for this company's departments and people, before anything given beyond it. */
export const structureOf = (root: string, config: DriveConfig = readConfig(root)): Expanded[] => expand(employees(root), driveDepartments(root, config));
/** The structure of this company as it counts now. */
export function companyLayout(root: string, config: DriveConfig = readConfig(root), now = Date.now()): Expanded[] {
  return withGrants(structureOf(root, config), config.grants, now);
}

/** Each file or folder given on its own, as a place of the structure with only those rules. */
export function filePlaces(config: DriveConfig, now = Date.now()): Expanded[] {
  return Object.entries(config.files ?? {}).map(([id, f]) => {
    const live = (config.grants ?? []).filter((g) => g.on === `file:${id}` && grantHolds(g, now));
    const rule = (all: readonly DriveGrant[]): Rule => all.reduce((r, g) => add(r, g.to), {} as Rule);
    return { key: `file:${id}`, template: 'file', name: f.name, purpose: '', sensitivity: 'internal' as const, read: rule(live), write: rule(live.filter((g) => g.level === 'edit')) };
  });
}

function known(people: readonly Employee[], layout: readonly Expanded[], to: string): string {
  const [kind, name = ''] = to.trim().split(/:(.*)/s);
  const found = kind === 'everyone' ? '' : kind === 'role' ? PROFILES.find((x) => x === name.toLowerCase())
    : kind === 'department' ? findDepartment(layout.filter((e) => e.template === 'departments/{department}').map((e) => ({ id: e.key.split('/')[1]!, name: e.name })), name)?.id
      : kind === 'person' ? people.find((e) => e.id.toLowerCase() === name.toLowerCase() && e.status === 'active')?.id : undefined;
  if (found === undefined) throw new Error(`${to} is not a role, department or person of this company. Say everyone, role:<role>, department:<name> or person:<id>`);
  return kind === 'everyone' ? 'everyone' : `${kind}:${found}`;
}

/** Whether the file lies in one of the company's own folders, by asking the Drive for what it sits in. */
async function inside(api: DriveApi, config: DriveConfig, file: DriveFile): Promise<boolean> {
  const own = new Set(Object.values(config.folders));
  for (let at: DriveFile | undefined = file, hops = 0; at && hops < 20; hops++) {
    const up: string | undefined = at.parents[0];
    if (!up) return false;
    if (own.has(up)) return true;
    at = await api.file(up);
  }
  return false;
}
/** A file's or folder's id, from its address in Google Drive. */
export const idIn = (v: string): string | undefined => /\/(?:folders|d)\/([\w-]{10,100})/.exec(v)?.[1] ?? /[?&]id=([\w-]{10,100})/.exec(v)?.[1];

/** The settings with one more thing given. `on` is a key of the structure, or the address of a file or folder inside it. */
export async function giveDrive(i: { api: DriveApi; config: DriveConfig; layout: Expanded[]; people: readonly Employee[]; by: string; now?: number }, g: { on: string; to: string; level: string; until?: unknown }): Promise<{ config: DriveConfig; grant: DriveGrant }> {
  const now = i.now ?? Date.now(), to = known(i.people, i.layout, g.to), until = lastDay(g.until, now);
  if (g.level !== 'view' && g.level !== 'edit') throw new Error('choose view or edit');
  let on = g.on.trim(), name: string, files = i.config.files;
  const entry = i.layout.find((e) => e.key === on);
  if (entry) {
    if (entry.closed) throw new Error(`${entry.name} only holds other folders. Choose one inside it: what a folder is shared with reaches everything in it`);
    // One wide rule on a private folder would undo what the structure is for.
    if (['restricted', 'personal'].includes(entry.sensitivity) && (to === 'everyone' || to === 'role:employee')) throw new Error(`${entry.name} is private. Give it to one person, a department or a role that needs it`);
    name = entry.name;
  } else {
    const id = on.startsWith('file:') ? on.slice(5) : idIn(on);
    if (!id) throw new Error('choose a folder of the structure, or paste the address of a file or folder in Google Drive');
    const mapped = Object.entries(i.config.folders).find(([, x]) => x === id)?.[0];
    if (mapped) return giveDrive(i, { ...g, on: mapped });
    const f = await i.api.file(id);
    if (!f || !(await inside(i.api, i.config, f))) throw new Error('that file is not in the company\'s folders in Google Drive, or OneCrew cannot see it');
    on = `file:${id}`; name = f.name; files = { ...files, [id]: { given: files?.[id]?.given ?? [], name } };
  }
  const grant: DriveGrant = { id: randomUUID().slice(0, 8), on, name, to, level: g.level, ...(until ? { until } : {}), by: i.by, at: new Date(now).toISOString() };
  return { grant, config: { ...i.config, ...(files ? { files } : {}), grants: [...(i.config.grants ?? []).filter((x) => !(x.on === on && x.to === to)), grant] } };
}
