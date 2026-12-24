/**
 * Who may open what in the company Drive through OneCrew (issue 171). Two things must both agree: the layout's rule for
 * the folder (from the person's department and authority in the employee registry), and the Drive's own sharing of the
 * file, read fresh at every check. A file the Drive shares only with certain people stays closed to everyone else, even
 * inside a folder the layout opens. Nothing is cached between checks, so a change on the Drive side counts at once.
 */
import type { Employee } from '../company/people.ts';
import type { DriveApi, DriveFile, DrivePermission } from './api.ts';
import { FOLDER } from './api.ts';
import type { DriveConfig, Expanded, Rule } from './layout.ts';

export type Person = Pick<Employee, 'id' | 'email' | 'department' | 'authority' | 'status'>;

/** Whether the person passes a layout rule. Someone offboarded passes none. */
export function passes(rule: Rule, p: Person, owner?: string): boolean {
  if (p.status === 'offboarded') return false;
  const dept = p.department.toLowerCase();
  if (rule.everyone) return true;
  if (rule.profiles?.includes(p.authority)) return true;
  if (rule.departments?.some((d) => d.toLowerCase() === dept)) return true;
  if (rule.leadsOf?.some((d) => d.toLowerCase() === dept) && (p.authority === 'department_lead' || p.authority === 'company_owner')) return true;
  if (rule.self && owner !== undefined && owner === p.id) return true;
  return false;
}

/** Whether the Drive itself shares the file with the person: to them, to their domain, to anyone, or to a group they are in. */
export function driveShares(perms: DrivePermission[], p: Person, groups: DriveConfig['groups'] = {}): boolean {
  const email = p.email.toLowerCase();
  const domain = email.split('@')[1] ?? '';
  return perms.some((x) => x.type === 'anyone'
    || (x.type === 'domain' && x.domain?.toLowerCase() === domain)
    || (x.type === 'user' && x.emailAddress?.toLowerCase() === email)
    || (x.type === 'group' && Boolean(x.emailAddress && (groups[x.emailAddress.toLowerCase()] ?? groups[x.emailAddress] ?? []).includes(p.id))));
}

export interface Verdict { ok: boolean; why: string; entry?: string }

/** The layout entry a folder id belongs to, from the company's map. */
const entryOf = (layout: Expanded[], config: DriveConfig, folderId: string): Expanded | undefined => {
  const key = Object.entries(config.folders).find(([, id]) => id === folderId)?.[0];
  return key ? layout.find((e) => e.key === key) : undefined;
};
const ownerOf = (e: Expanded): string | undefined => (e.template === 'hr/employees/{employee}' ? e.key.split('/').pop() : undefined);

/**
 * May the person open this file now? The file's folder (or the nearest mapped folder above it) gives the rule; the
 * file's own sharing, read now, must include them too. A file outside every mapped folder is closed.
 */
export async function mayOpen(api: DriveApi, layout: Expanded[], config: DriveConfig, p: Person, fileId: string, write = false): Promise<Verdict> {
  const file = await api.file(fileId);
  if (!file) return { ok: false, why: 'no such file, or the company Drive does not share it with OneCrew' };
  let entry: Expanded | undefined = entryOf(layout, config, file.id);
  let at: DriveFile | undefined = file;
  for (let hops = 0; !entry && at && hops < 20; hops++) {
    const up: string | undefined = at.parents[0];
    if (!up) break;
    entry = entryOf(layout, config, up);
    if (!entry) at = await api.file(up);
  }
  if (!entry) return { ok: false, why: 'it is outside every folder the company mapped for OneCrew' };
  const rule = write ? entry.write : entry.read;
  if (!passes(rule, p, ownerOf(entry))) return { ok: false, why: `${entry.name} (${entry.key}) is ${write ? 'changed' : 'opened'} only by ${describe(rule)}`, entry: entry.key };
  const perms = await api.permissions(file.id);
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
export function describe(rule: Rule): string {
  const parts: string[] = [];
  if (rule.everyone) return 'everyone';
  if (rule.self) parts.push('the person it belongs to');
  if (rule.departments?.length) parts.push(`the ${rule.departments.join(', ')} department${rule.departments.length > 1 ? 's' : ''}`);
  if (rule.leadsOf?.length) parts.push(`${rule.leadsOf.join(' and ')} lead${rule.leadsOf.length > 1 ? 's' : ''}`);
  if (rule.profiles?.length) parts.push(rule.profiles.map((x) => x.replace(/_/g, ' ')).join(', '));
  return parts.length ? parts.join(', ') : 'no one';
}
