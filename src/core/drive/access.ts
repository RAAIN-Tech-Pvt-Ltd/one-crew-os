/**
 * Who may open what in the company Drive through OneCrew. Two things must both agree: the layout's rule for
 * the folder (from the person's department and authority in the employee registry), and the Drive's own sharing of the
 * file, read fresh at every check. A file the Drive shares only with certain people stays closed to everyone else, even
 * inside a folder the layout opens. Nothing is cached between checks, so a change on the Drive side counts at once.
 */
import { properName, sameDepartment } from '../company/department-list.ts';
import { driveAddress, noAddress, type Employee } from '../company/people.ts';
import { filePlaces } from './grants.ts';
import type { DriveApi, DriveFile, DrivePermission } from './api.ts';
import { FOLDER } from './api.ts';
import type { DriveConfig, Expanded, Rule } from './layout.ts';

export type Person = Pick<Employee, 'id' | 'email' | 'department' | 'authority' | 'status' | 'drive'> & {
  /** The Google account this person proved is theirs, by signing in with it to connect the Drive. */
  account?: string;
};

/** Whether the person passes a layout rule. Someone offboarded passes none. */
export function passes(rule: Rule, p: Person, owner?: string): boolean {
  if (p.status === 'offboarded') return false;
  if (rule.everyone) return true;
  if (rule.people?.includes(p.id)) return true;
  if (rule.profiles?.includes(p.authority)) return true;
  if (rule.departments?.some((d) => sameDepartment(d, p.department))) return true;
  if (rule.leadsOf?.some((d) => sameDepartment(d, p.department)) && (p.authority === 'department_lead' || p.authority === 'company_owner')) return true;
  if (rule.self && owner !== undefined && owner === p.id) return true;
  return false;
}

/** Whether the Drive itself shares the file with the person: to them, to their domain, to anyone, or to a group they are in. */
export function driveShares(perms: DrivePermission[], p: Person, groups: DriveConfig['groups'] = {}): boolean {
  // An address waiting for an owner's approval counts for nothing yet.
  const mine = [...new Set([driveAddress(p), noAddress(p.email) ? undefined : p.email.toLowerCase(), p.account?.toLowerCase()].filter((x): x is string => Boolean(x)))];
  const domains = mine.map((m) => m.split('@')[1] ?? '');
  return perms.some((x) => x.type === 'anyone'
    || (x.type === 'domain' && domains.includes(x.domain?.toLowerCase() ?? '-'))
    || (x.type === 'user' && mine.includes(x.emailAddress?.toLowerCase() ?? ''))
    || (x.type === 'group' && Boolean(x.emailAddress && (groups[x.emailAddress.toLowerCase()] ?? groups[x.emailAddress] ?? []).includes(p.id))));
}

export interface Verdict { ok: boolean; why: string; entry?: string }

/** The layout entry a folder id belongs to, from the company's map. */
const entryOf = (layout: Expanded[], config: DriveConfig, folderId: string): Expanded | undefined => {
  const key = Object.entries(config.folders).find(([, id]) => id === folderId)?.[0];
  return key ? layout.find((e) => e.key === key) : undefined;
};
const ownerOf = (e: Expanded): string | undefined => (e.template === 'hr/employees/{employee}' ? e.key.split('/').pop() : undefined);

export interface Look {
  write?: boolean;
  /** Also answer for a file outside the mapped folders: read when the Drive shares it with the person, their group or their domain. A link anyone can open does not count, because the company never placed that file. */
  outside?: boolean;
  /** Folders already read for the same question, so their parents are not asked for again. Sharing is never kept here. */
  folders?: Map<string, Promise<DriveFile | undefined>>;
}

/**
 * May the person open this file now? The file's folder (or the nearest mapped folder above it) gives the rule; the
 * file's own sharing, read now, must include them too. A file outside every mapped folder is closed.
 */
export async function mayOpen(api: DriveApi, layout: Expanded[], config: DriveConfig, p: Person, fileId: string, write = false): Promise<Verdict> {
  const file = await api.file(fileId);
  return file ? mayOpenFile(api, layout, config, p, file, { write }) : { ok: false, why: 'no such file, or the company Drive does not share it with OneCrew' };
}

/** `mayOpen` for a file just read from the Drive, with its sharing when that came with it. */
export async function mayOpenFile(api: DriveApi, layout: Expanded[], config: DriveConfig, p: Person, file: DriveFile, look: Look = {}): Promise<Verdict> {
  const write = look.write === true;
  const folder = (id: string): Promise<DriveFile | undefined> => { const had = look.folders?.get(id); if (had) return had; const f = api.file(id); look.folders?.set(id, f); return f; };
  let entry: Expanded | undefined = entryOf(layout, config, file.id);
  let at: DriveFile | undefined = file;
  const chain = [file.id];
  for (let hops = 0; !entry && at && hops < 20; hops++) {
    const up: string | undefined = at.parents[0];
    if (!up) break;
    chain.push(up);
    entry = entryOf(layout, config, up);
    if (!entry) at = await folder(up);
  }
  // Given on the file itself, or on a folder above it that is not of the structure.
  const alone = filePlaces(config).filter((f) => chain.includes(f.key.slice(5))).find((f) => passes(write ? f.write : f.read, p));
  if (alone && entry) {
    const ok = driveShares(file.permissions ?? await api.permissions(file.id), p, config.groups);
    return ok ? { ok: true, why: `it was given to ${describe(write ? alone.write : alone.read)}`, entry: entry.key } : { ok: false, why: 'it was given to them, and the Drive does not share it with them yet', entry: entry.key };
  }
  if (!entry) {
    if (!look.outside || write || p.status === 'offboarded') return { ok: false, why: 'it is outside every folder the company mapped for OneCrew' };
    const named = (file.permissions ?? await api.permissions(file.id)).filter((x) => x.type !== 'anyone');
    return driveShares(named, p, config.groups) ? { ok: true, why: 'the Drive shares it with them' } : { ok: false, why: 'the Drive does not share this file with them' };
  }
  const rule = write ? entry.write : entry.read;
  if (!passes(rule, p, ownerOf(entry))) return { ok: false, why: `${entry.name} (${entry.key}) is ${write ? 'changed' : 'opened'} only by ${describe(rule)}`, entry: entry.key };
  const perms = file.permissions ?? await api.permissions(file.id);
  if (!driveShares(perms, p, config.groups)) return { ok: false, why: 'the Drive does not share this file with them', entry: entry.key };
  return { ok: true, why: `${entry.name} lets ${describe(rule)} ${write ? 'change' : 'open'} it, and the Drive shares it with them`, entry: entry.key };
}

/** Every file the person may open, folder by folder; each one checked as `mayOpen` checks it. */
export async function index(api: DriveApi, layout: Expanded[], config: DriveConfig, p: Person): Promise<{ entry: string; file: DriveFile }[]> {
  const out: { entry: string; file: DriveFile }[] = [];
  const seen = new Set<string>();
  for (const e of layout) {
    const id = config.folders[e.key];
    if (!id || !passes(e.read, p, ownerOf(e))) continue;
    for (const f of await api.children(id)) {
      if (f.mimeType === FOLDER || seen.has(f.id)) continue;
      seen.add(f.id);
      if ((await mayOpen(api, layout, config, p, f.id)).ok) out.push({ entry: e.key, file: f });
    }
  }
  return out;
}

/** A rule in words, for the layout listing and a refusal. */
export function describe(rule: Rule, nameOf: (department: string) => string = properName): string {
  const parts: string[] = [];
  if (rule.everyone) return 'everyone';
  if (rule.self) parts.push('the person it belongs to');
  if (rule.people?.length) parts.push(rule.people.join(', '));
  if (rule.departments?.length) parts.push(`the ${rule.departments.map(nameOf).join(', ')} department${rule.departments.length > 1 ? 's' : ''}`);
  if (rule.leadsOf?.length) parts.push(`${rule.leadsOf.map(nameOf).join(' and ')} lead${rule.leadsOf.length > 1 ? 's' : ''}`);
  if (rule.profiles?.length) parts.push(rule.profiles.map((x) => x.replace(/_/g, ' ')).join(', '));
  return parts.length ? parts.join(', ') : 'no one';
}
