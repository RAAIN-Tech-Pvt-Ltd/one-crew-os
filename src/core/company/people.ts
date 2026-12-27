/**
 * The employee registry. GitHub is the identity provider: a person is matched by their GitHub numeric user id, never by
 * login (a login can be renamed or reused), and what they may reach comes from the org's teams as last imported, not from
 * a second set of credentials. Authority profiles are data. Where a registry exists, a sensitive operation needs an
 * identity that resolves to an active employee.
 *
 * The team data is a snapshot (`.onecrew/company/github-org.json`) that `company people import` reads from a file or from
 * `gh api`; this module never calls GitHub itself, so access changes when the snapshot changes and no code does.
 */
import { readRecord, writeJsonAtomic } from '../state.ts';
import { effectiveAccess, type Capped } from './access.ts';
import { companyRecord } from './home.ts';

export const PROFILES = ['employee', 'project_owner', 'department_lead', 'company_owner', 'system_administrator', 'auditor'] as const;
/** Reads the audit trail and never approves, rejects or answers anything: checking a decision is not making it. */
export const AUDITOR = 'auditor';
export type Profile = (typeof PROFILES)[number];
export type Permission = 'read' | 'triage' | 'write' | 'maintain' | 'admin';
const RANK: Record<Permission, number> = { read: 1, triage: 2, write: 3, maintain: 4, admin: 5 };

export interface Employee {
  id: string;
  /** GitHub's numeric user id: the stable key. */
  githubId: number;
  /** The login when last seen; informational. */
  login: string;
  email: string;
  department: string;
  position: string;
  manager?: string;
  status: 'active' | 'offboarding' | 'offboarded';
  authority: Profile;
  /** Who they are in a chat service, by that service's own id, so an answer given there can be theirs. */
  contact?: Contact;
  /** The Google account they open the company Drive with, when it is not their email here. It counts once an owner approved it. */
  drive?: { email: string; by: string; at: string; approved?: string };
  /** The approved hiring decision that added them; absent for the people added before the first company owner. */
  decision?: string;
  /** Who added them, verified against the registry. */
  addedBy?: string;
}
export const CHANNELS = ['slack', 'telegram', 'teams', 'whatsapp', 'discord'] as const;
export type Channel = (typeof CHANNELS)[number];
export type Contact = Partial<Record<Channel, string>>;
/** What an id looks like in each service: a Slack member id, a Telegram user id, an Entra object id, a phone number, a Discord user id. */
const CONTACT: Record<Channel, [RegExp, string]> = {
  slack: [/^[UW][A-Z0-9]{6,20}$/, 'a Slack member id, such as U012AB3CD'], telegram: [/^\d{4,20}$/, 'a numeric Telegram user id'],
  teams: [/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i, 'a Microsoft Entra object id'], whatsapp: [/^\+\d{7,15}$/, 'a phone number with its country code, such as +9779800000000'], discord: [/^\d{15,21}$/, 'a numeric Discord user id'],
};
export interface TeamGrant { repo: string; permission: Permission }
export interface Team { slug: string; members: number[]; repos: TeamGrant[] }
export interface OrgSnapshot { version: 1; org: string; importedAt: string; teams: Team[]; logins?: Record<string, number>;
  /** The organization's owners, whom GitHub gives every repository without a team, and those repositories. */
  owners?: number[]; repos?: OrgRepo[] }
export interface OrgRepo { repo: string; kb: number }
interface Registry { version: 1; employees: Employee[] }

const regFile = (root: string): string => companyRecord(root, 'employees.json');
const orgFile = (root: string): string => companyRecord(root, 'github-org.json');
const read = (root: string): Registry => readRecord<Registry>(regFile(root), { version: 1, employees: [] });

export const employees = (root: string): Employee[] => read(root).employees;
export const hasRegistry = (root: string): boolean => read(root).employees.length > 0;
export const snapshot = (root: string): OrgSnapshot | undefined => readRecord<OrgSnapshot | null>(orgFile(root), null) ?? undefined;

export function addEmployee(root: string, e: Omit<Employee, 'status'> & { status?: Employee['status'] }): Employee {
  if (!PROFILES.includes(e.authority)) throw new Error(`'${e.authority}' is not an authority profile (${PROFILES.join(', ')})`);
  if (!Number.isInteger(e.githubId) || e.githubId <= 0) throw new Error('githubId is the numeric GitHub user id (not the login)');
  if (!/^\S+@\S+\.\S+$/.test(e.email)) throw new Error(`'${e.email}' is not an email address`);
  const r = read(root);
  if (r.employees.some((x) => x.id === e.id)) throw new Error(`employee ${e.id} exists`);
  if (r.employees.some((x) => x.githubId === e.githubId)) throw new Error(`GitHub user ${e.githubId} is already employee ${r.employees.find((x) => x.githubId === e.githubId)!.id}`);
  const full: Employee = { ...e, status: e.status ?? 'active' };
  writeJsonAtomic(regFile(root), { ...r, employees: [...r.employees, full] });
  return full;
}

/** Says who a person is in a chat service; an empty id forgets it. One id belongs to one person. */
export function setContact(root: string, id: string, contact: Contact): Employee {
  const r = read(root);
  const e = r.employees.find((x) => x.id === id);
  if (!e) throw new Error(`no employee ${id}`);
  const next: Contact = { ...e.contact };
  for (const [ch, value] of Object.entries(contact) as [Channel, string][]) {
    if (!value) { delete next[ch]; continue; }
    const [shape, what] = CONTACT[ch];
    if (!shape.test(value)) throw new Error(`'${value}' is not ${what}`);
    const other = r.employees.find((x) => x.id !== id && x.contact?.[ch]?.toLowerCase() === value.toLowerCase());
    if (other) throw new Error(`that ${ch} id belongs to ${other.id}`);
    next[ch] = value;
  }
  const { contact: _, ...rest } = e;
  const full: Employee = { ...rest, ...(Object.keys(next).length ? { contact: next } : {}) };
  writeJsonAtomic(regFile(root), { ...r, employees: r.employees.map((x) => (x.id === id ? full : x)) });
  return full;
}

/** The active employee a chat service's id belongs to, or undefined. */
export const employeeByContact = (root: string, ch: Channel, id: string): Employee | undefined => (id ? employees(root).find((e) => e.status === 'active' && e.contact?.[ch]?.toLowerCase() === id.toLowerCase()) : undefined);

/** An address GitHub made up for someone who keeps theirs private. Nothing can be sent to it or shared with it. */
export const noAddress = (email: string): boolean => /@(users\.)?noreply\.github\.com$/i.test(email);
/** The address the Drive shares with, or undefined when none is known. */
export const driveAddress = (e: Pick<Employee, 'email' | 'drive'>): string | undefined => (e.drive?.approved ? e.drive.email : noAddress(e.email) ? undefined : e.email.toLowerCase());

/** Says which Google account someone uses for the Drive. From anyone but an owner it waits for one, because files are shared with it. */
export function setDriveAddress(root: string, id: string, email: string, by: string, approved: boolean, now = Date.now()): Employee {
  const r = read(root), e = r.employees.find((x) => x.id === id), at = email.trim().toLowerCase();
  if (!e || e.status !== 'active') throw new Error(`no active employee ${id}`);
  if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(at) || at.length > 254 || noAddress(at)) throw new Error(`'${email}' is not an address Google Drive can share with`);
  const other = r.employees.find((x) => x.id !== id && x.status !== 'offboarded' && (x.email.toLowerCase() === at || x.drive?.email === at));
  if (other) throw new Error(`that address belongs to ${other.id}`);
  const next: Employee = { ...e, drive: { email: at, by, at: new Date(now).toISOString(), ...(approved ? { approved: by } : {}) } };
  writeJsonAtomic(regFile(root), { ...r, employees: r.employees.map((x) => (x.id === id ? next : x)) });
  return next;
}

/** Where a person sits: their department, position and who they report to. An empty manager means no one. */
export function setPlace(root: string, id: string, o: { department?: string; position?: string; manager?: string }): Employee {
  const r = read(root);
  const e = r.employees.find((x) => x.id === id);
  if (!e) throw new Error(`no employee ${id}`);
  const next: Employee = { ...e, ...(o.department ? { department: o.department } : {}), ...(o.position ? { position: o.position.trim() } : {}), ...(o.manager ? { manager: o.manager } : {}) };
  if (o.manager === '') delete next.manager;
  writeJsonAtomic(regFile(root), { ...r, employees: r.employees.map((x) => (x.id === id ? next : x)) });
  return next;
}

export function setStatus(root: string, id: string, status: Employee['status']): Employee {
  const r = read(root);
  const e = r.employees.find((x) => x.id === id);
  if (!e) throw new Error(`no employee ${id}`);
  const next = { ...e, status };
  writeJsonAtomic(regFile(root), { ...r, employees: r.employees.map((x) => (x.id === id ? next : x)) });
  return next;
}

/** Whether two readings of the organization grant the same. */
export const sameGrants = (a: OrgSnapshot, b: OrgSnapshot): boolean => JSON.stringify([a.org, a.teams, a.owners, a.repos?.map((r) => r.repo)]) === JSON.stringify([b.org, b.teams, b.owners, b.repos?.map((r) => r.repo)]);

export function importSnapshot(root: string, s: OrgSnapshot): void {
  if (s.version !== 1 || !Array.isArray(s.teams)) throw new Error('not an org snapshot: expected { version: 1, org, teams: [{ slug, members: [id], repos: [{ repo, permission }] }] }');
  for (const t of s.teams) for (const g of t.repos) if (!(g.permission in RANK)) throw new Error(`team ${t.slug}: '${g.permission}' is not a permission`);
  writeJsonAtomic(orgFile(root), s);
}

export interface Resolved {
  employee: Employee;
  department: string;
  authority: Profile;
  teams: string[];
  /** Highest permission per repository across the person's teams, as GitHub grants it; empty for someone offboarded. */
  repos: Record<string, Permission>;
  /** What they may reach: `repos`, each held to the scope policy's cap (most restrictive wins). Use this to decide. */
  access: Record<string, Permission>;
  /** The grants the policy lowered or removed. */
  capped: Capped[];
}

/** The employee for a GitHub login (through the snapshot's login map) or numeric id, with access from the teams as imported. Undefined when nobody active matches. */
export function resolve(root: string, who: string | number): Resolved | undefined {
  const snap = snapshot(root);
  const githubId = typeof who === 'number' ? who : /^\d+$/.test(who) ? Number(who) : snap?.logins?.[who.toLowerCase()];
  const e = employees(root).find((x) => (typeof who === 'string' && x.id === who) || (githubId !== undefined && x.githubId === githubId) || (githubId === undefined && x.login.toLowerCase() === String(who).toLowerCase() && !snap));
  if (!e || (e.status !== 'active' && e.status !== 'offboarding')) return undefined;
  const mine = (snap?.teams ?? []).filter((t) => t.members.includes(e.githubId));
  const repos: Record<string, Permission> = {};
  for (const t of mine) for (const g of t.repos) if (!repos[g.repo] || RANK[g.permission] > RANK[repos[g.repo]!]) repos[g.repo] = g.permission;
  if (snap?.owners?.includes(e.githubId)) for (const r of snap.repos ?? []) repos[r.repo] = 'admin';
  return { employee: e, department: e.department, authority: e.authority, teams: mine.map((t) => t.slug), repos, ...effectiveAccess(root, e, repos) };
}

/**
 * The gate for a change to who can reach what (an org snapshot, a repository link, a repository's product): once the
 * registry has people, the person behind the change must be one of them. Before the first person is added there is
 * nobody to check against, which is how a company sets itself up.
 */
export function actingEmployee(root: string, who: string | undefined, what: string): void {
  if (!hasRegistry(root)) return;
  if (!who) throw new Error(`refused: ${what} needs --as <your id>, an active employee in the registry`);
  deciding(root, who);
}

/** The gate a sensitive operation calls: an identity that resolves to an active employee, or a refusal. With no registry there is nobody to verify against, so the operation is refused when `required`. */
export function verified(root: string, who: string | number | undefined, required = true): Resolved | undefined {
  if (!hasRegistry(root)) { if (required) throw new Error('refused: no employee registry exists, so no identity can be verified (onecrew company people add)'); return undefined; }
  const r = who === undefined ? undefined : resolve(root, who);
  if (!r) throw new Error(who ? `refused: ${who} is not an active employee` : 'refused: say who you are, with your employee id');
  return r;
}

/** The gate for a decision, an approval or a change to the company: a verified person who is not on their way out. Someone being offboarded still reads what they work on and records their hours, and decides nothing. */
export function deciding(root: string, who: string | number | undefined): Resolved {
  const r = verified(root, who)!;
  if (r.employee.status !== 'active') throw new Error(`refused: ${r.employee.id} is being offboarded and approves nothing`);
  return r;
}
