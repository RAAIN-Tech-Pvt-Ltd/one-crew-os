/** Everything one person can open, and why: repositories, company documents and folders in the company Drive. */
import { departmentName } from './departments.ts';
import { heldOn, readDocAccess, toWords } from './doc-access.ts';
import { resolve, snapshot, type Resolved } from './people.ts';
import { passes } from '../drive/access.ts';
import { companyLayout } from '../drive/grants.ts';
import { readConfig, tree } from '../drive/layout.ts';
import { pathName } from '../drive/structure.ts';

export interface AccessOf {
  id: string; authority: Resolved['authority']; department: string; teams: string[]; status: string;
  repos: { repo: string; level: string; why: string }[]; documents: { path: string; level: string; why: string }[]; drive: { name: string; level: string }[];
}

export function accessOf(root: string, id: string, o: { drive: boolean; now: number }): AccessOf {
  const p = resolve(root, id);
  if (!p) throw Object.assign(new Error(`${id} is not in the people`), { status: 404 });
  const a = readDocAccess(root), parts = [...new Set(['', ...a.apart, ...a.rules.map((r) => r.path)])].sort(), layout = companyLayout(root, readConfig(root), o.now);
  const documents = p.authority === 'company_owner' ? [{ path: '', level: 'manage', why: 'Owns the company' }]
    : parts.flatMap((path) => { const h = heldOn(a, p, path, o.now); return h ? [{ path, level: h.level, why: `${toWords(h.rule!.to)}: given by ${h.rule!.by} on ${h.rule!.at.slice(0, 10)}${h.rule!.until ? `, until ${h.rule!.until}` : ''}` }] : []; });
  const active = p.employee.status === 'active', selfOf = (e: { key: string; template: string }): string | undefined => (e.template.includes('{employee}') ? e.key.split('/').pop() : undefined);
  return {
    id: p.employee.id, authority: p.authority, department: departmentName(root, p.employee.department), teams: p.teams, status: p.employee.status,
    repos: Object.entries(p.access).map(([repo, level]) => ({ repo, level, why: `GitHub teams: ${(snapshot(root)?.teams ?? []).filter((t) => p.teams.includes(t.slug) && t.repos.some((r) => r.repo === repo)).map((t) => t.slug).join(', ')}` })).sort((x, y) => x.repo.localeCompare(y.repo)),
    documents,
    drive: !o.drive || !active ? [] : tree(layout).filter((e) => !e.closed).flatMap((e) => { const w = passes(e.write, p.employee, selfOf(e)); return w || passes(e.read, p.employee, selfOf(e)) ? [{ name: pathName(layout, e), level: w ? 'edit' : 'view' }] : []; }),
  };
}
