/**
 * Ready-made project boards. A template names the statuses with the state each stands for, the fields, the repository's
 * labels and milestones, and the views. `plan` compares one with what GitHub holds and `apply` makes what is missing;
 * nothing that exists is changed, renamed or removed, so a second run finds nothing to do.
 *
 * The statuses are written only on a project created here, while it is empty: GitHub replaces a field's whole option
 * list at once, and on a board with cards that could empty their status. On an existing board they are reported for a
 * person to add.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Gh } from '../git/github.ts';
import type { ProjectRef } from './github.ts';
import { ROLES } from './config.ts';
import { DEFAULT_STATUSES, type Role, type StatusEntry } from './model.ts';

export interface View { name: string; layout: 'table' | 'board' | 'roadmap'; filter?: string }
export interface Template {
  id: string;
  what: string;
  statuses: StatusEntry[];
  /** A field with options is a choice of one; without them it is a date. */
  fields: { name: string; options?: string[] }[];
  labels: { name: string; color: string; description: string }[];
  milestones: string[];
  views: View[];
}

const PRIORITY = { name: 'Priority', options: ['P0', 'P1', 'P2', 'P3'] };
const EFFORT = { name: 'Effort', options: ['S', 'M', 'L', 'XL'] };
const RISK = { name: 'Risk', options: ['Low', 'Medium', 'High'] };
const SEVERITY = { name: 'Severity', options: ['Critical', 'Major', 'Minor'] };
/** Issue types belong to an organization and personal accounts have none, so the kind of work is a field that works on both. */
const TYPE = { name: 'Work type', options: ['Bug', 'Feature', 'Task'] };
const TARGET = { name: 'Target date' };
const LABELS = [
  { name: 'rework', color: 'd93f0b', description: 'A check failed or QA sent it back' },
  { name: 'qa-passed', color: '0e8a16', description: 'QA checked it against its acceptance criteria' },
  { name: 'blocked', color: 'b60205', description: 'Waits on something outside this issue' },
];
const status = (name: string, role?: StatusEntry['role']): StatusEntry => ({ name, ...(role ? { role } : {}) });
const OPEN = 'is:open';

export const TEMPLATES: readonly Template[] = [
  {
    id: 'kanban', what: 'continuous flow',
    statuses: [status('Backlog', 'backlog'), status('Ready', 'new'), status('In Progress', 'inProgress'), status('In Review', 'prReview'), status('Needs Rework', 'rework'), status('Ready for QA', 'readyForQA'), status('Ready to Release', 'readyForStaging'), status('Done', 'released')],
    fields: [PRIORITY, EFFORT, TYPE], labels: LABELS, milestones: [],
    views: [{ name: 'Board', layout: 'board', filter: OPEN }, { name: 'Priority', layout: 'board', filter: `${OPEN} priority:P0,P1` }, { name: 'Table', layout: 'table' }],
  },
  {
    id: 'scrum', what: 'work in iterations',
    statuses: [status('Backlog', 'backlog'), status('Sprint', 'new'), status('In Progress', 'inProgress'), status('In Review', 'prReview'), status('Needs Rework', 'rework'), status('Ready for QA', 'readyForQA'), status('Ready to Release', 'readyForStaging'), status('Done', 'released')],
    fields: [PRIORITY, EFFORT, TYPE, TARGET], labels: LABELS, milestones: ['Sprint 1'],
    views: [{ name: 'Backlog', layout: 'table', filter: `${OPEN} status:Backlog` }, { name: 'Sprint board', layout: 'board', filter: `${OPEN} -status:Backlog` }, { name: 'Roadmap', layout: 'roadmap' }],
  },
  {
    id: 'delivery', what: 'a team with development, QA and releases',
    statuses: DEFAULT_STATUSES.map((s) => ({ ...s })),
    fields: [PRIORITY, SEVERITY, EFFORT, RISK, TYPE, TARGET], labels: LABELS, milestones: ['MVP', 'Piloting', 'Post-pilot'],
    views: [
      { name: 'Dev', layout: 'board', filter: `${OPEN} status:New,"In Progress","PR Review","Needs Rework"` }, { name: 'QA', layout: 'board', filter: `${OPEN} status:"Ready for QA",Testing` },
      { name: 'Backlog', layout: 'table', filter: `${OPEN} status:Backlog` }, { name: 'Release', layout: 'board', filter: 'status:"Ready to Release","Ready for Launch",Launching,Released' },
      { name: 'Priority', layout: 'board', filter: `${OPEN} priority:P0,P1` }, { name: 'My items', layout: 'table', filter: `${OPEN} assignee:@me` }, { name: 'Team table', layout: 'table' }, { name: 'Roadmap', layout: 'roadmap' },
    ],
  },
  {
    id: 'support', what: 'intake, bugs and answers to customers',
    statuses: [status('Triage', 'backlog'), status('Accepted', 'new'), status('In Progress', 'inProgress'), status('In Review', 'prReview'), status('Needs Rework', 'rework'), status('Ready for QA', 'readyForQA'), status('Ready to Release', 'readyForStaging'), status('Resolved', 'released'), status('Not planned', 'dropped')],
    fields: [SEVERITY, PRIORITY, TARGET], labels: [...LABELS, { name: 'waiting-on-customer', color: 'fbca04', description: 'Asked the person who reported it' }], milestones: [],
    views: [{ name: 'Triage', layout: 'table', filter: `${OPEN} status:Triage` }, { name: 'Severity board', layout: 'board', filter: `${OPEN} severity:Critical,Major` }, { name: 'Due', layout: 'table', filter: OPEN }],
  },
  {
    id: 'open-source', what: 'a public repository with contributors',
    statuses: [status('Triage', 'backlog'), status('Up for grabs', 'new'), status('In Progress', 'inProgress'), status('In Review', 'prReview'), status('Needs Rework', 'rework'), status('Merged', 'readyForQA'), status('Released', 'released'), status('Not planned', 'dropped')],
    fields: [PRIORITY, EFFORT, TYPE], labels: [...LABELS, { name: 'good first issue', color: '7057ff', description: 'Small, described and ready for a newcomer' }, { name: 'help wanted', color: '008672', description: 'A contribution is welcome' }], milestones: [],
    views: [{ name: 'Triage', layout: 'table', filter: `${OPEN} status:Triage` }, { name: 'Good first issues', layout: 'table', filter: `${OPEN} label:"good first issue"` }, { name: 'Release', layout: 'board', filter: 'status:Merged,Released' }],
  },
  {
    id: 'solo', what: 'one person',
    statuses: [status('Next', 'new'), status('Doing', 'inProgress'), status('Done', 'readyForQA')],
    fields: [PRIORITY], labels: [], milestones: [],
    views: [{ name: 'Board', layout: 'board', filter: OPEN }],
  },
];

/** A repository's own template, in the shape `board template <name> --json` prints. */
export const TEMPLATE_FILE = join('.onecrew', 'project.json');

function own(root: string): Template {
  const path = join(root, TEMPLATE_FILE);
  if (!existsSync(path)) throw new Error(`there is no ${TEMPLATE_FILE}; start one with: onecrew board template delivery --json`);
  let raw: Partial<Template>;
  try { raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Template>; } catch (err) { throw new Error(`${TEMPLATE_FILE} is not valid JSON: ${(err as Error).message}`); }
  const names = <T extends { name: string }>(key: string, list: unknown): T[] => {
    if (list === undefined) return [];
    if (!Array.isArray(list) || list.some((x) => typeof (x as { name?: unknown } | null)?.name !== 'string' || !(x as { name: string }).name.trim())) throw new Error(`${TEMPLATE_FILE}: "${key}" is a list, and each entry has a "name"`);
    return list as T[];
  };
  const statuses = names<StatusEntry>('statuses', raw.statuses);
  const odd = statuses.find((s) => s.role && !ROLES.includes(s.role as Role));
  if (!statuses.length) throw new Error(`${TEMPLATE_FILE} needs "statuses"`);
  if (odd) throw new Error(`${TEMPLATE_FILE}: '${odd.role}' is not a state; use one of ${ROLES.join(', ')}`);
  const fields = names<Template['fields'][number]>('fields', raw.fields), views = names<View>('views', raw.views);
  if (fields.some((f) => f.options && (!Array.isArray(f.options) || f.options.some((o) => typeof o !== 'string' || o.includes(','))))) throw new Error(`${TEMPLATE_FILE}: a field's "options" are words without a comma`);
  if (views.some((v) => !['table', 'board', 'roadmap'].includes(v.layout))) throw new Error(`${TEMPLATE_FILE}: a view's "layout" is table, board or roadmap`);
  if (raw.milestones && (!Array.isArray(raw.milestones) || raw.milestones.some((m) => typeof m !== 'string'))) throw new Error(`${TEMPLATE_FILE}: "milestones" is a list of names`);
  return { id: 'own', what: raw.what ?? "this repository's own", statuses, fields, views, milestones: raw.milestones ?? [], labels: names<Template['labels'][number]>('labels', raw.labels).map((l) => ({ name: l.name, color: l.color ?? 'ededed', description: l.description ?? '' })) };
}

export function templateNamed(id: string, root: string): Template {
  if (id === 'own') return own(root);
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) throw new Error(`there is no template '${id}'; choose one of ${TEMPLATES.map((x) => x.id).join(', ')}, or own for ${TEMPLATE_FILE}`);
  return t;
}

function json<T>(text: string, what: string): T {
  try { return JSON.parse(text) as T; } catch { throw new Error(`${what} returned output that is not JSON`); }
}
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What GitHub holds of what a template names. */
export interface Live {
  id: string;
  /** Whether an organization or a person owns the project; its views have another address for each. */
  owner: { kind: 'organization' | 'user'; id: number };
  /** Items on the project: its statuses are only written while this is 0. */
  items: number;
  fields: { id: string; name: string; options?: string[] }[];
  labels: string[];
  milestones: string[];
  views: { name: string; layout: string; filter: string }[];
}

const VIEWS = (kind: string): string => `query($login:String!,$number:Int!){${kind}(login:$login){databaseId projectV2(number:$number){id items(first:1){totalCount} views(first:50){nodes{name layout filter}}}}}`;

export function readLive(gh: Gh, project: ProjectRef): Live {
  type Answer = { databaseId?: number; projectV2?: { id?: string; items?: { totalCount?: number }; views?: { nodes?: { name?: string; layout?: string; filter?: string | null }[] } } | null };
  let found: { kind: 'organization' | 'user'; a: Answer } | undefined;
  let last = '';
  for (const kind of ['organization', 'user'] as const) {
    try {
      const a = json<{ data?: Record<string, Answer | null> }>(gh(['api', 'graphql', '-f', `query=${VIEWS(kind)}`, '-f', `login=${project.owner}`, '-F', `number=${project.number}`]), 'the project query').data?.[kind];
      if (a?.projectV2?.id) { found = { kind, a }; break; }
    } catch (err) { last = (err as Error).message; }
  }
  if (!found) throw new Error(last || `there is no project ${project.owner}/${project.number}, or your sign-in may not see it`);
  const p = found.a.projectV2!;
  const fields = json<{ fields?: { id?: string; name?: string; options?: { name?: string }[] }[] }>(gh(['project', 'field-list', String(project.number), '--owner', project.owner, '--limit', '100', '--format', 'json']), 'gh project field-list').fields ?? [];
  return {
    id: p.id!, owner: { kind: found.kind, id: found.a.databaseId ?? 0 }, items: p.items?.totalCount ?? 0,
    fields: fields.map((f) => ({ id: String(f.id), name: String(f.name), ...(f.options ? { options: f.options.map((o) => String(o.name)) } : {}) })),
    labels: json<{ name?: string }[]>(gh(['label', 'list', '--limit', '500', '--json', 'name']), 'gh label list').map((l) => String(l.name)),
    milestones: json<{ title?: string }[]>(gh(['api', 'repos/{owner}/{repo}/milestones?state=all&per_page=100']), 'the milestones').map((m) => String(m.title)),
    views: (p.views?.nodes ?? []).map((v) => ({ name: String(v.name), layout: String(v.layout ?? ''), filter: v.filter ?? '' })),
  };
}

export interface Step { what: string; run: (gh: Gh) => void }
export interface Plan { steps: Step[]; /** What a person has to do on GitHub, with the reason. */ byHand: string[] }

const COLORS = ['GRAY', 'BLUE', 'YELLOW', 'PURPLE', 'RED', 'ORANGE', 'PINK', 'GREEN'];

/** What the template asks for and the project does not have, each as one write. Nothing that exists is touched. */
export function plan(t: Template, live: Live, project: ProjectRef): Plan {
  const steps: Step[] = [];
  const byHand: string[] = [];
  const at = ['--owner', project.owner];
  const field = live.fields.find((f) => same(f.name, 'Status'));
  const missing = t.statuses.filter((s) => !field?.options?.some((o) => same(o, s.name))).map((s) => s.name);
  if (missing.length && field && live.items === 0) {
    const input = { fieldId: field.id, singleSelectOptions: t.statuses.map((s, i) => ({ name: s.name, color: COLORS[i % COLORS.length], description: '' })) };
    steps.push({
      what: `statuses: ${t.statuses.map((s) => s.name).join(', ')} (the project is empty, so its list is replaced)`,
      run: (gh) => {
        const query = 'mutation($input:UpdateProjectV2FieldInput!){updateProjectV2Field(input:$input){projectV2Field{... on ProjectV2SingleSelectField{id}}}}';
        const said = json<{ errors?: { message?: string }[] }>(gh(['api', 'graphql', '--input', '-'], JSON.stringify({ query, variables: { input } })), 'the status update');
        if (said.errors?.length) throw new Error(said.errors[0]!.message ?? 'GitHub refused the statuses');
      },
    });
  } else if (missing.length) {
    byHand.push(`add the status${missing.length === 1 ? '' : 'es'} ${missing.join(', ')} in the project's settings on GitHub: the project has cards, and writing the list from here could empty their status`);
  }
  for (const f of t.fields) {
    const had = live.fields.find((x) => same(x.name, f.name));
    if (!had) {
      const type = f.options ? ['--data-type', 'SINGLE_SELECT', '--single-select-options', f.options.join(',')] : ['--data-type', 'DATE'];
      steps.push({ what: `field ${f.name}${f.options ? `: ${f.options.join(', ')}` : ' (a date)'}`, run: (gh) => { gh(['project', 'field-create', String(project.number), ...at, '--name', f.name, ...type]); } });
    } else {
      const lacks = (f.options ?? []).filter((o) => !had.options?.some((x) => same(x, o)));
      if (lacks.length) byHand.push(`the field ${had.name} has its own choices and lacks ${lacks.join(', ')}; it is left as it is`);
    }
  }
  for (const l of t.labels) if (!live.labels.some((x) => same(x, l.name))) steps.push({ what: `label ${l.name}`, run: (gh) => { gh(['label', 'create', l.name, '--color', l.color, '--description', l.description]); } });
  for (const m of t.milestones) if (!live.milestones.some((x) => same(x, m))) steps.push({ what: `milestone ${m}`, run: (gh) => { gh(['api', '-X', 'POST', 'repos/{owner}/{repo}/milestones', '-f', `title=${m}`]); } });
  for (const v of t.views) {
    if (live.views.some((x) => same(x.name, v.name))) continue;
    const base = live.owner.kind === 'organization' ? `orgs/${project.owner}` : `users/${live.owner.id}`;
    steps.push({ what: `view ${v.name} (${v.layout})`, run: (gh) => { gh(['api', '-X', 'POST', `${base}/projectsV2/${project.number}/views`, '-f', `name=${v.name}`, '-f', `layout=${v.layout}`, ...(v.filter ? ['-f', `filter=${v.filter}`] : [])]); } });
  }
  return { steps, byHand };
}

/** A new, empty project for the repository this runs in. */
export function createProject(gh: Gh, owner: string, title: string): ProjectRef {
  const made = json<{ number?: number }>(gh(['project', 'create', '--owner', owner, '--title', title, '--format', 'json']), 'gh project create');
  if (!Number.isInteger(made.number)) throw new Error('GitHub made the project but gave no number; find it on the Projects page');
  return { owner, number: made.number! };
}

/** Makes each step in turn; one that fails is said and the rest still run. */
export function apply(gh: Gh, steps: readonly Step[]): { done: string[]; failed: string[] } {
  const done: string[] = [], failed: string[] = [];
  for (const s of steps) {
    try { s.run(gh); done.push(s.what); } catch (err) { failed.push(`${s.what}: ${(err as Error).message.split('\n')[0]}`); }
  }
  return { done, failed };
}
