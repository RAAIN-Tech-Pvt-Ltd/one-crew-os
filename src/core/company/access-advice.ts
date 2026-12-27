/**
 * What the company could change about who opens what: access to end because nothing needs it, and access to give because the
 * person's department, role, team or work calls for it. Each says why and carries the exact change. Nothing here changes
 * anything: a company owner accepts a suggestion, and it is checked again when they do.
 */
import { createHash } from 'node:crypto';
import { capFor } from './access.ts';
import { sameDepartment } from './department-list.ts';
import { departmentName } from './departments.ts';
import { driveAddress, employees, snapshot, type Employee } from './people.ts';
import { above, LEVELS, type Change, type Finding, type Level } from './repo-access.ts';
import { inventory, links } from './repos.ts';
import { throughTeams, type OrgAccess, type OrgRepoRow } from './org-access.ts';
import { tree } from './scopes.ts';
import { passes } from '../drive/access.ts';
import { grantHolds, type DriveGrant } from '../drive/grants.ts';
import { pathName } from '../drive/structure.ts';
import { type DriveConfig, type Expanded } from '../drive/layout.ts';

export type Todo =
  | { do: 'repo'; repo: string; change: Change }
  | { do: 'team'; team: string; person: string; login: string; join: boolean }
  | { do: 'drive'; on: string; to: string; level: 'view' | 'edit' }
  | { do: 'drive-end'; grant: string }
  | { do: 'address'; person: string; email: string };
export interface Advice {
  id: string;
  /** End something, give something, or something only a person can settle outside OneCrew. */
  kind: 'close' | 'give' | 'tell';
  where: 'GitHub' | 'Google Drive';
  person?: string;
  text: string;
  why: string;
  todo?: Todo;
}
const idOf = (x: unknown): string => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 10);
const make = (a: Omit<Advice, 'id'>): Advice => ({ id: idOf(a.todo ?? a.text), ...a });
const names = (all: readonly string[], most = 6): string => `${all.slice(0, most).join(', ')}${all.length > most ? ` and ${all.length - most} more` : ''}`;
const MAY: Record<Level, string> = { none: 'cannot open', read: 'can read', triage: 'can read', write: 'can change', maintain: 'can change and manage', admin: 'can do everything on' };
const lead = (e: Employee): boolean => e.authority === 'company_owner' || e.authority === 'system_administrator';

/** The most the company's policy lets a person have on a repository; undefined when it sets none. */
export function capOn(root: string, e: Pick<Employee, 'authority' | 'department'>, repo: string): { level: Level; scope: string } | undefined {
  try { const c = capFor(tree(root), e, repo); return c && { level: c.cap as Level, scope: c.scope }; } catch { return undefined; }
}

export function githubAdvice(root: string, o: OrgAccess | undefined, company?: { repo: string; findings: readonly Finding[] }): Advice[] {
  const out: Advice[] = [], people = employees(root).filter((e) => e.status === 'active'), snap = snapshot(root);
  for (const f of company?.findings ?? []) out.push(make({ kind: f.fix ? 'close' : 'tell', where: 'GitHub', text: f.text, why: f.effect ?? 'It holds the company\'s records', ...(f.fix ? { todo: { do: 'repo', repo: company!.repo, change: f.fix } } : {}) }));
  if (!o) return out;
  const theirs = (r: OrgRepoRow): boolean => r.repo.toLowerCase() === company?.repo.toLowerCase();
  for (const r of o.repos) {
    if (theirs(r)) continue;
    for (const p of r.people) {
      const e = people.find((x) => x.githubId === p.githubId), who = e?.id ?? p.login, end = (to: Level): Todo => ({ do: 'repo', repo: r.repo, change: { kind: 'person', who: p.login, from: p.level, to } });
      if (snap?.owners?.includes(p.githubId)) continue;
      if (!e) { out.push(make({ kind: 'close', where: 'GitHub', text: `${p.login} ${MAY[p.level]} ${r.repo}`, why: p.person ? 'They are leaving the company' : p.outside ? 'They are not in your organization, and not in your company\'s people' : 'They are not in your company\'s people', todo: end('none') })); continue; }
      const team = throughTeams(root, p.githubId, r), cap = capOn(root, e, r.repo);
      if (cap && above(p.level, cap.level)) out.push(make({ kind: 'close', where: 'GitHub', person: e.id, text: `${who} ${MAY[p.level]} ${r.repo}`, why: `The policy at ${cap.scope} allows ${cap.level === 'none' ? 'no access' : cap.level}`, todo: end(cap.level) }));
      else if (team && !above(p.level, team.level)) out.push(make({ kind: 'close', where: 'GitHub', person: e.id, text: `${who} is on ${r.repo} by name too`, why: `The team ${team.team} gives them the same or more. By name it would stay when they leave the team`, todo: end('none') }));
      else if (p.level === 'admin' && !lead(e)) out.push(make({ kind: 'close', where: 'GitHub', person: e.id, text: `${who} can delete ${r.repo} and change who opens it`, why: 'Work needs Change, not Everything. They keep reading, writing and merging', todo: end('write') }));
    }
    for (const t of r.teams.filter((x) => x.level === 'admin')) {
      const others = people.filter((e) => !lead(e) && snap?.teams.find((x) => x.slug === t.team)?.members.includes(e.githubId)).map((e) => e.id);
      if (others.length) out.push(make({ kind: 'close', where: 'GitHub', text: `Team ${t.team} can delete ${r.repo} and change who opens it`, why: `In it: ${names(others)}. They keep reading, writing and merging`, todo: { do: 'repo', repo: r.repo, change: { kind: 'team', who: t.team, from: 'admin', to: 'maintain' } } }));
    }
  }
  const open = o.repos.filter((r) => r.open);
  if (open.length) out.push(make({ kind: 'tell', where: 'GitHub', text: `Changes reach the main branch without a review or a check on ${names(open.map((r) => r.repo))}`, why: 'On GitHub: Settings, Rules, Rulesets. One ruleset of the organization covers them all' }));
  if (o.oneStep) out.push(make({ kind: 'tell', where: 'GitHub', text: 'Members may sign in to GitHub with a password alone', why: 'On GitHub: the organization\'s Settings, Authentication security, Require two-factor authentication. Members without it lose access until they set it up' }));
  for (const e of people.filter((x) => !lead(x) && x.authority !== 'auditor')) out.push(...teamsFor(root, o, e, people));
  return out;
}

/** The teams their department is in, and the repositories that belong to it. */
function teamsFor(root: string, o: OrgAccess, e: Employee, people: readonly Employee[]): Advice[] {
  const teams = snapshot(root)?.teams ?? [], peers = people.filter((x) => x.id !== e.id && sameDepartment(x.department, e.department) && !lead(x)), out: Advice[] = [], joined = new Set<string>();
  const fits = (team: string): boolean => o.repos.every((r) => { const t = r.teams.find((x) => x.team === team), cap = t && capOn(root, e, r.repo); return !t || !cap || !above(t.level, cap.level); });
  for (const t of teams) {
    const there = peers.filter((p) => t.members.includes(p.githubId));
    if (t.members.includes(e.githubId) || there.length < 2 || there.length < peers.length * 0.6 || !fits(t.slug)) continue;
    joined.add(t.slug);
    const reach = o.repos.filter((r) => r.teams.some((x) => x.team === t.slug)).map((r) => r.repo);
    out.push(make({ kind: 'give', where: 'GitHub', person: e.id, text: `Put ${e.id} in the team ${t.slug}`, why: `${there.length} of ${peers.length} others in ${departmentName(root, e.department)} are in it.${reach.length ? ` It opens ${names(reach, 4)}` : ' It opens no repository yet'}`, todo: { do: 'team', team: t.slug, person: e.id, login: e.login, join: true } }));
  }
  const mine = new Set(links(root).filter((l) => { const [k, n = ''] = l.unit.split(':'); return k === 'department' && sameDepartment(n, e.department) && l.role !== 'restricted'; }).map((l) => l.repoId));
  const known = new Map((mine.size ? inventory(root) : []).map((r) => [r.fullName.toLowerCase(), r.id]));
  for (const r of o.repos) {
    if (!mine.has(known.get(r.repo.toLowerCase()) ?? -1) || r.archived || throughTeams(root, e.githubId, r) || r.people.some((p) => p.githubId === e.githubId) || r.teams.some((t) => joined.has(t.team)) || (o.everyone && o.everyone !== 'none')) continue;
    const cap = capOn(root, e, r.repo);
    if (cap?.level === 'none') continue;
    out.push(make({ kind: 'give', where: 'GitHub', person: e.id, text: `Let ${e.id} read ${r.repo}`, why: `It belongs to ${departmentName(root, e.department)}, and no team of theirs opens it`, todo: { do: 'repo', repo: r.repo, change: { kind: 'person', who: e.login, from: 'none', to: 'read' } } }));
  }
  return out;
}

export function driveAdvice(root: string, config: DriveConfig, layout: readonly Expanded[], now = Date.now()): Advice[] {
  const out: Advice[] = [], people = employees(root), active = people.filter((e) => e.status === 'active'), grants = config.grants ?? [];
  for (const e of active) {
    const at = driveAddress(e);
    if (e.drive && !e.drive.approved) out.push(make({ kind: 'give', where: 'Google Drive', person: e.id, text: `Share ${e.id}'s Drive folders with ${e.drive.email}`, why: e.drive.by === e.id ? 'They say this is their Google account. Be sure it is theirs: everything they may open is shared with it' : `It comes from ${e.drive.by}. Be sure it is theirs: everything they may open is shared with it`, todo: { do: 'address', person: e.id, email: e.drive.email } }));
    else if (!at) out.push(make({ kind: 'tell', where: 'Google Drive', person: e.id, text: `No Google account is known for ${e.id}, so nothing in the Drive reaches them`, why: 'GitHub keeps their address private. Add it on the People tab, or they add it under Access. A personal address works' }));
  }
  for (const g of grants) {
    const gone = g.to.startsWith('person:') && !active.some((e) => e.id === g.to.slice(7));
    if (gone && grantHolds(g, now)) out.push(make({ kind: 'close', where: 'Google Drive', text: `End what ${g.to.slice(7)} was given on ${g.name}`, why: 'They are not active in the company any more', todo: { do: 'drive-end', grant: g.id } }));
  }
  const opens = (e: Employee, on: string, write: boolean): boolean => { const x = layout.find((l) => l.key === on); return x !== undefined && passes(write ? x.write : x.read, e, x.template.includes('{employee}') ? x.key.split('/').pop() : undefined); };
  const folderOf = (d: string): Expanded | undefined => layout.find((l) => l.template === 'departments/{department}' && sameDepartment(l.key.split('/')[1]!, d));
  const give = (e: Employee, x: Expanded, level: 'view' | 'edit', why: string): void => {
    if (opens(e, x.key, level === 'edit') || out.some((a) => a.todo?.do === 'drive' && a.todo.on === x.key && a.todo.to === `person:${e.id}`)) return;
    out.push(make({ kind: 'give', where: 'Google Drive', person: e.id, text: `Let ${e.id} ${level} ${pathName(layout, x)}`, why, todo: { do: 'drive', on: x.key, to: `person:${e.id}`, level } }));
  };
  const byId = new Map(links(root).map((l) => [l.repoId, l.unit])), units = new Map(inventory(root).flatMap((r) => { const u = byId.get(r.id); return u?.startsWith('department:') ? [[r.fullName.toLowerCase(), u.slice(11)] as const] : []; })), snap = snapshot(root);
  for (const e of active.filter((x) => x.authority !== 'company_owner' && x.authority !== 'auditor')) {
    // Someone who looks after people of another department.
    for (const d of new Set(active.filter((x) => x.manager === e.id && !sameDepartment(x.department, e.department)).map((x) => x.department))) { const f = folderOf(d); if (f) give(e, f, 'view', `They look after ${names(active.filter((x) => x.manager === e.id && x.department === d).map((x) => x.id))} in ${d}`); }
    // Someone who changes the code of another department.
    for (const t of (snap?.teams ?? []).filter((x) => x.members.includes(e.githubId))) for (const g of t.repos) {
      const d = units.get(g.repo.toLowerCase()), f = d && !sameDepartment(d, e.department) ? folderOf(d) : undefined;
      if (f && LEVELS.indexOf(g.permission) >= LEVELS.indexOf('write')) give(e, f, 'view', `They work on ${g.repo}, which belongs to ${d}`);
    }
    // What most others with the same department and role were given by name.
    const peers = active.filter((x) => x.id !== e.id && sameDepartment(x.department, e.department) && x.authority === e.authority);
    const byFolder = new Map<string, DriveGrant[]>();
    for (const g of grants) if (!g.on.startsWith('file:') && !g.until && peers.some((p) => g.to === `person:${p.id}`)) byFolder.set(g.on, [...(byFolder.get(g.on) ?? []), g]);
    for (const [on, all] of byFolder) { const x = layout.find((l) => l.key === on); if (x && all.length >= 2 && all.length >= peers.length * 0.6) give(e, x, all.every((g) => g.level === 'edit') ? 'edit' : 'view', `${all.length} of ${peers.length} others in ${e.department} with the same role have it`); }
  }
  return out;
}
