/**
 * The company Drive layout: one structure every company gets, the folder each record kind lives in, and who
 * may open or change each. The company connects its Drive once; people never connect their own. What a person can
 * reach through OneCrew comes from this layout and their place in the employee registry, and never goes beyond what
 * the Drive itself shares (see access.ts).
 *
 * The map from a layout key to a real folder id is kept in `.onecrew/drive.json`, so it changes without a code change.
 */
import { readRecord, writeJsonAtomic } from '../state.ts';
import type { Employee, Profile } from '../company/people.ts';
import { findDepartment, properName, STANDARD, standardOf, type Named } from '../company/department-list.ts';
import { companyFile, companyRecord } from '../company/home.ts';
import type { DriveGrant } from './grants.ts';

/** Who passes a rule: anyone matching one of its clauses. An empty rule lets no one in. */
export interface Rule {
  everyone?: boolean;
  profiles?: Profile[];
  /** Members of these departments. */
  departments?: string[];
  /** Department leads of these departments. */
  leadsOf?: string[];
  /** The person a per-person folder belongs to (employees/<id>). */
  self?: boolean;
  /** These people by their id: given beyond the structure (grants.ts). */
  people?: string[];
}

export type Sensitivity = 'open' | 'internal' | 'department' | 'restricted' | 'personal';

export interface Entry {
  /** The layout key: a path such as `hr/contracts`; `{department}` and `{employee}` are filled per department and person. */
  key: string;
  /** The entry it sits in; without one, the entry its key begins with. */
  in?: string;
  /** Only holds other folders: the Drive shares it with nobody, because what a folder is shared with reaches all inside it. */
  closed?: boolean;
  name: string;
  purpose: string;
  sensitivity: Sensitivity;
  read: Rule;
  write: Rule;
  /** Files kept in it, by the name pattern OneCrew writes: a Sheet per month for the timeclock, for example. */
  files?: { name: string; type: 'sheet' | 'doc'; what: string }[];
}

const OWNER: Profile[] = ['company_owner'];

/** The standard layout. Departments and people are filled in by `expand`. */
export const LAYOUT: Entry[] = [
  { key: 'onecrew', name: 'OneCrew OS', purpose: 'The top folder. Everything OneCrew looks after is in here, and nothing else in the Drive is touched', sensitivity: 'internal', closed: true, read: { profiles: OWNER }, write: { profiles: OWNER } },
  { key: 'start-here', in: 'onecrew', name: 'Start here', purpose: 'What each folder is for, and where to begin', sensitivity: 'internal', read: { everyone: true }, write: { profiles: OWNER } },
  { key: 'company', in: 'onecrew', name: 'Company', purpose: 'What everyone at the company reads', sensitivity: 'internal', read: { everyone: true }, write: { profiles: OWNER } },
  { key: 'company/knowledge', name: 'Knowledge base', purpose: 'How the company works: guides, processes, product knowledge', sensitivity: 'internal', read: { everyone: true }, write: { everyone: true } },
  { key: 'company/policies', name: 'Policies and handbook', purpose: 'The employee handbook, policies and code of conduct', sensitivity: 'internal', read: { everyone: true }, write: { profiles: OWNER, leadsOf: ['HR'] } },
  { key: 'hr/onboarding', in: 'company', name: 'Onboarding', purpose: 'Checklists and welcome material for new people', sensitivity: 'internal', read: { everyone: true }, write: { leadsOf: ['HR'], profiles: OWNER }, files: [{ name: 'Onboarding checklist', type: 'sheet', what: 'One row per step, per new person' }] },
  { key: 'teams', in: 'onecrew', name: 'Teams', purpose: 'One folder for each department', sensitivity: 'internal', closed: true, read: { profiles: OWNER }, write: { profiles: OWNER } },
  { key: 'departments/{department}', in: 'teams', name: '{department}', purpose: "The department's own work", sensitivity: 'department', read: { departments: ['{department}'], profiles: OWNER }, write: { departments: ['{department}'] } },
  { key: 'departments/{department}/shared', name: 'Shared', purpose: 'What the department publishes to the whole company', sensitivity: 'internal', read: { everyone: true }, write: { departments: ['{department}'] } },
  { key: 'departments/{department}/private', name: 'Private', purpose: 'For the department alone', sensitivity: 'department', read: { departments: ['{department}'], profiles: OWNER }, write: { departments: ['{department}'] } },
  { key: 'projects', in: 'onecrew', name: 'Projects', purpose: 'One folder per project, for documents that live outside the repository', sensitivity: 'internal', read: { everyone: true }, write: { profiles: ['company_owner', 'project_owner', 'department_lead'] } },
  { key: 'projects/active', name: 'Active', purpose: 'Projects being worked on, a folder for each', sensitivity: 'internal', read: { everyone: true }, write: { profiles: ['company_owner', 'project_owner', 'department_lead'] } },
  { key: 'projects/archive', name: 'Archive', purpose: 'Projects that ended', sensitivity: 'internal', read: { everyone: true }, write: { profiles: ['company_owner', 'project_owner', 'department_lead'] } },
  { key: 'restricted', in: 'onecrew', name: 'Restricted', purpose: 'People, money and legal papers. Each folder in it is open to the few who need it', sensitivity: 'restricted', closed: true, read: { profiles: OWNER }, write: { profiles: OWNER } },
  { key: 'hr', in: 'restricted', name: 'People (HR)', purpose: 'People records; only HR leads and the company owner open it', sensitivity: 'restricted', read: { leadsOf: ['HR'], profiles: OWNER }, write: { leadsOf: ['HR'], profiles: OWNER } },
  { key: 'hr/employees', name: 'Employee records', purpose: 'One folder per person', sensitivity: 'restricted', read: { leadsOf: ['HR'], profiles: OWNER }, write: { leadsOf: ['HR'], profiles: OWNER } },
  { key: 'hr/employees/{employee}', name: '{employee}', purpose: "One person's records: offer, contract copy, reviews, documents; the person may read their own", sensitivity: 'personal', read: { self: true, leadsOf: ['HR'], profiles: OWNER }, write: { leadsOf: ['HR'], profiles: OWNER } },
  { key: 'hr/contracts', name: 'Contracts', purpose: 'Signed employment and contractor contracts', sensitivity: 'restricted', read: { leadsOf: ['HR'], profiles: OWNER }, write: { leadsOf: ['HR'], profiles: OWNER } },
  { key: 'hr/timeclock', name: 'Timeclock', purpose: 'Hours worked, exported from OneCrew timesheets as a Sheet per week', sensitivity: 'restricted', read: { leadsOf: ['HR', 'Finance'], profiles: OWNER }, write: { leadsOf: ['HR'], profiles: OWNER }, files: [{ name: 'Timeclock {week}', type: 'sheet', what: 'Each person, day and project: in, out, minutes' }] },
  { key: 'hr/leave', name: 'Leave', purpose: 'Leave taken and booked, exported from OneCrew', sensitivity: 'restricted', read: { leadsOf: ['HR'], profiles: OWNER }, write: { leadsOf: ['HR'], profiles: OWNER }, files: [{ name: 'Leave {year}', type: 'sheet', what: 'Each request: person, dates, kind, state' }] },
  { key: 'finance', in: 'restricted', name: 'Finance', purpose: 'Budgets, invoices and reports', sensitivity: 'restricted', read: { departments: ['Finance'], profiles: ['company_owner', 'auditor'] }, write: { departments: ['Finance'], profiles: OWNER } },
  // Beside Finance and not in it: a Drive folder passes its sharing on to what is inside, and pay is not for the whole department.
  { key: 'finance/payroll', in: 'restricted', name: 'Payroll', purpose: 'Pay runs, one Sheet per month', sensitivity: 'restricted', read: { leadsOf: ['Finance'], profiles: ['company_owner', 'auditor'] }, write: { leadsOf: ['Finance'], profiles: OWNER }, files: [{ name: 'Payroll {month}', type: 'sheet', what: 'Each person: hours from the timeclock, pay, deductions' }] },
  { key: 'company/legal', in: 'restricted', name: 'Legal', purpose: 'Registration, certificates, licences, legal agreements and board papers', sensitivity: 'restricted', read: { profiles: ['company_owner', 'auditor'] }, write: { profiles: OWNER } },
];

export interface Expanded extends Entry { template: string }

/** The layout for these departments and people. Without departments, the usual ones; one that only a person's entry names counts too. */
export function expand(people: Pick<Employee, 'id' | 'department' | 'status'>[], departments: readonly Named[] = STANDARD.filter((s) => s.usual)): Expanded[] {
  const depts = departments.map((d) => ({ id: d.id, name: d.name }));
  for (const p of people) if (p.department && p.status !== 'offboarded' && !findDepartment(depts, p.department)) depts.push({ id: standardOf(p.department)?.id ?? slug(p.department), name: properName(p.department) });
  const fill = (r: Rule, d: string): Rule => ({ ...r, ...(r.departments ? { departments: r.departments.map((x) => x.replace('{department}', d)) } : {}), ...(r.leadsOf ? { leadsOf: r.leadsOf.map((x) => x.replace('{department}', d)) } : {}) });
  return LAYOUT.flatMap((e): Expanded[] => {
    if (e.key.includes('{department}')) return depts.map((d) => ({ ...e, template: e.key, key: e.key.replace('{department}', slug(d.id)), name: e.name.replace('{department}', d.name), read: fill(e.read, d.id), write: fill(e.write, d.id) }));
    if (e.key.includes('{employee}')) return people.filter((p) => p.status !== 'offboarded').map((p) => ({ ...e, template: e.key, key: e.key.replace('{employee}', p.id), name: e.name.replace('{employee}', p.id) }));
    return [{ ...e, template: e.key }];
  });
}

export const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const parentKey = (e: Pick<Entry, 'key' | 'in'>): string | undefined => e.in ?? (e.key.includes('/') ? e.key.slice(0, e.key.lastIndexOf('/')) : undefined);
/** The name of the top folder. A company folder with this name is the top folder itself. */
export const TOP = 'OneCrew OS';
/** Every folder under the one it sits in, for showing. */
export const tree = (layout: readonly Expanded[], under?: string): Expanded[] => layout.filter((e) => parentKey(e) === under).flatMap((e) => [e, ...tree(layout, e.key)]);
/** How deep a folder sits, so a parent is always made before what is in it. */
export const depthOf = (layout: readonly Entry[], e: Entry): number => { const up = layout.find((x) => x.key === parentKey(e)); return up ? 1 + depthOf(layout, up) : 0; };

/** The company's own settings: which Drive, the folder id for each key, and group memberships Drive shares to. */
export interface DriveConfig {
  version: 1;
  backend: 'stand-in' | 'google';
  /** The top folder or Shared Drive the company gave OneCrew; nothing outside it is read. */
  root?: string;
  folders: Record<string, string>;
  /** A Google group the Drive shares with, and the employee ids in it, so a share to the group counts for them. */
  groups?: Record<string, string[]>;
  departments?: string[];
  /** What a company owner gave beyond the structure. */
  grants?: DriveGrant[];
  /** Files and folders given one by one: their name, and whom OneCrew shared them with, so only that is ended. */
  files?: Record<string, { name: string; given: string[] }>;
}

export const configFile = (root: string): string => companyFile(root, '.onecrew', 'drive.json');
/** What was given beyond the structure names people and their addresses, so it is kept with the staff records. */
const givenFile = (root: string): string => companyRecord(root, 'drive-access.json');
type Given = Pick<DriveConfig, 'grants' | 'files'>;
export const readConfig = (root: string): DriveConfig => {
  const { grants, files } = readRecord<Given>(givenFile(root), {});
  return { ...readRecord<DriveConfig>(configFile(root), { version: 1, backend: 'stand-in', folders: {} }), ...(grants ? { grants } : {}), ...(files ? { files } : {}) };
};
export const writeConfig = (root: string, c: DriveConfig): void => {
  const { grants, files, ...rest } = c;
  writeJsonAtomic(configFile(root), rest);
  if (grants || files) writeJsonAtomic(givenFile(root), { version: 1, ...(grants ? { grants } : {}), ...(files ? { files } : {}) });
};
