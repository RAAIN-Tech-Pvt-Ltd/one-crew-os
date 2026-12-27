/**
 * Role packs. A role is a `SKILL.md` file in the Agent Skills format: front matter that declares what the
 * role reads, what it may produce, when it runs, how far it may go and what it may spend, then the instructions. Packs
 * come from three places, later replacing earlier by name: the built-in packs, the person's own folder and the
 * repository's `.onecrew/roles/`. A pack is checked when it loads; a bad one is refused with the field named, never
 * half loaded.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseCadence } from '../schedule/schedule.ts';
import { companyHome } from '../company/home.ts';
import { hasObjectives, objectiveTitles, setObjectives } from '../company/objectives.ts';
import { writeJsonAtomic } from '../state.ts';

/** What a role can read. Local sources need no connection; the others are connected per workspace. */
export const SOURCES = ['repository', 'docs', 'work-map', 'company-records', 'ci', 'pull-requests', 'issues', 'releases', 'dependency-alerts', 'calendar', 'drive', 'messages'] as const;
export const LOCAL_SOURCES: readonly string[] = ['repository', 'docs', 'work-map', 'company-records'];
/** What a role can produce. The Inbox is always there; the others write to a connected tool. */
export const OUTPUTS = ['inbox', 'github-issue', 'repo-doc', 'drive-doc', 'message', 'qa-script', 'agent-rework'] as const;
export const EVENTS = ['ci-failed', 'release-published', 'issue-labelled', 'date'] as const;
export const AUTONOMY = ['report', 'propose', 'act'] as const;
export const MODELS = ['small', 'medium', 'large'] as const;
export const ORIGINS = ['built-in', 'user', 'repository'] as const;

export type Source = (typeof SOURCES)[number];
export type Output = (typeof OUTPUTS)[number];
export type Autonomy = (typeof AUTONOMY)[number];
export type Origin = (typeof ORIGINS)[number];

export interface Pack {
  name: string;
  description: string;
  title: string;
  sources: Source[];
  outputs: Output[];
  cadence?: string;
  /** The pack's own time, where the company chose another; `manual` when it had none. */
  usual?: string;
  events: string[];
  autonomy: Partial<Record<Output, Autonomy>>;
  /** Where each document output is written: `repo-doc` names a folder in the repository. */
  folders: Partial<Record<Output, string>>;
  /** Dollars. */
  budget: { run: number; month: number };
  model: (typeof MODELS)[number];
  /** `agent`: the instructions go to an agent. `builtin:<id>`: the engine's own reader runs (no model, no spend). */
  runner: string;
  /** Set when the role may change files, and then only in a workflow step a person let it take; every other role reads. */
  edits?: 'workflow';
  /** The roles this role reports to, as a person in the job would: its findings go to them as short notes. */
  reportsTo: string[];
  /** The kinds of finding this role hears about whoever raises them, as a copy. */
  watches: string[];
  instructions: string;
  origin: Origin;
  path?: string;
  /** The pack's version: a built-in goes up when its text changes. Absent in a pack that does not say. */
  version?: number;
  /** The built-in a team's copy was made from, and its version then. */
  basedOn?: { name: string; version: number };
  /** Set on load when the built-in this copy is based on is newer than the copy's `based-on`. */
  behind?: { name: string; title: string; had: number; now: number };
}

type Value = string | number | string[] | Record<string, string | number>;

const scalar = (v: string): string | number => {
  const t = v.trim().replace(/^(['"])(.*)\1$/, '$2');
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : t;
};

/**
 * The front matter of a `SKILL.md`: the YAML subset packs use (a scalar, an inline `[a, b]` list, a `- item` list, or
 * one level of `key: value` under a key). Anything else is an error naming the line, so a pack never loads by guess.
 */
export function frontMatter(text: string): { fields: Record<string, Value>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error('no front matter: a pack starts with --- and the fields, then --- and the instructions');
  const fields: Record<string, Value> = {};
  let open: string | undefined;
  for (const raw of m[1]!.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const item = /^\s+-\s+(.*)$/.exec(raw);
    const nested = /^\s+([a-z][a-z0-9-]*):\s*(.*)$/.exec(raw);
    const top = /^([a-z][a-z0-9-]*):\s*(.*)$/.exec(raw);
    if (item && open) {
      const cur = fields[open];
      if (cur !== undefined && !Array.isArray(cur)) throw new Error(`front matter: '${open}' mixes a list and fields`);
      fields[open] = [...((cur as string[] | undefined) ?? []), String(scalar(item[1]!))];
    } else if (nested && open) {
      const cur = fields[open];
      if (Array.isArray(cur)) throw new Error(`front matter: '${open}' mixes a list and fields`);
      fields[open] = { ...((cur as Record<string, string | number> | undefined) ?? {}), [nested[1]!]: scalar(nested[2]!) };
    } else if (top) {
      const [, key, v] = top;
      if (key! in fields) throw new Error(`front matter: '${key}' is given twice`);
      open = undefined;
      if (!v!.trim()) { open = key; continue; }
      const list = /^\[(.*)\]$/.exec(v!.trim());
      fields[key!] = list ? list[1]!.split(',').map((x) => String(scalar(x))).filter(Boolean) : scalar(v!);
    } else throw new Error(`front matter: cannot read the line '${raw.trim()}'`);
  }
  return { fields, body: m[2]!.trim() };
}

const KNOWN = ['name', 'description', 'title', 'sources', 'outputs', 'cadence', 'events', 'autonomy', 'budget', 'model', 'runner', 'folders', 'reports-to', 'watches', 'version', 'based-on', 'edits'];
/** A role's name, as packs and notes spell it. */
export const ROLE_NAME = /^[a-z][a-z0-9-]{1,40}$/;
const KIND = /^[a-z][a-z0-9-]{1,60}$/;
/** A folder in a repository: relative, inside it, in plain path characters. */
const FOLDER = /^(?!\/)(?!.*(^|\/)\.\.?(\/|$))[\w.\/-]{1,120}$/;
const REQUIRED = ['name', 'description', 'sources', 'outputs', 'autonomy', 'budget', 'model'];

/** A pack from its text, or every problem with it. `act` is accepted only for the Inbox: a write elsewhere waits for a person. */
export function parsePack(text: string, origin: Origin, path?: string): { pack: Pack } | { errors: string[] } {
  let parsed: ReturnType<typeof frontMatter>;
  try { parsed = frontMatter(text); } catch (e) { return { errors: [(e as Error).message] }; }
  const f = parsed.fields;
  const errors: string[] = [];
  for (const k of Object.keys(f)) if (!KNOWN.includes(k)) errors.push(`unknown field '${k}' (known: ${KNOWN.join(', ')})`);
  for (const k of REQUIRED) if (f[k] === undefined) errors.push(`missing field '${k}'`);
  const list = (k: string): string[] => { const v = f[k]; if (v === undefined) return []; if (!Array.isArray(v)) { errors.push(`'${k}' must be a list`); return []; } return v; };
  const name = String(f.name ?? '');
  if (f.name !== undefined && !ROLE_NAME.test(name)) errors.push(`'name' must be lowercase letters, digits and dashes: '${name}'`);
  if (f.description !== undefined && String(f.description).trim().split(/\s+/).length < 4) errors.push("'description' must say in a sentence what the role does");
  const sources = list('sources');
  for (const s of sources) if (!(SOURCES as readonly string[]).includes(s)) errors.push(`'sources': unknown source '${s}' (known: ${SOURCES.join(', ')})`);
  const outputs = list('outputs');
  for (const o of outputs) if (!(OUTPUTS as readonly string[]).includes(o)) errors.push(`'outputs': unknown output '${o}' (known: ${OUTPUTS.join(', ')})`);
  if (f.outputs !== undefined && !outputs.includes('inbox')) errors.push("'outputs' must include inbox: every result reaches a person there first");
  const events = list('events');
  for (const e of events) if (!(EVENTS as readonly string[]).includes(e)) errors.push(`'events': unknown event '${e}' (known: ${EVENTS.join(', ')})`);
  if (f.cadence !== undefined) { try { parseCadence(String(f.cadence)); } catch (e) { errors.push(`'cadence': ${(e as Error).message}`); } }
  const autonomy: Partial<Record<Output, Autonomy>> = {};
  if (f.autonomy !== undefined) {
    if (typeof f.autonomy !== 'object' || Array.isArray(f.autonomy)) errors.push("'autonomy' must name each output with report, propose or act");
    else for (const [o, a] of Object.entries(f.autonomy)) {
      if (!outputs.includes(o)) errors.push(`'autonomy': '${o}' is not one of this pack's outputs`);
      else if (!(AUTONOMY as readonly string[]).includes(String(a))) errors.push(`'autonomy': '${o}' must be report, propose or act, not '${a}'`);
      else if (a === 'act' && o !== 'inbox') errors.push(`'autonomy': '${o}' cannot be act yet: a person approves every write outside the Inbox`);
      else autonomy[o as Output] = a as Autonomy;
    }
  }
  const budget = { run: 0, month: 0 };
  if (f.budget !== undefined) {
    const b = f.budget;
    if (typeof b !== 'object' || Array.isArray(b)) errors.push("'budget' must give run and month in dollars");
    else for (const k of ['run', 'month'] as const) {
      const v = b[k];
      if (typeof v !== 'number' || v < 0) errors.push(`'budget': '${k}' must be a number of dollars, 0 or more`);
      else budget[k] = v;
    }
    if (typeof b === 'object' && !Array.isArray(b)) for (const k of Object.keys(b)) if (k !== 'run' && k !== 'month') errors.push(`'budget': unknown field '${k}'`);
    if (budget.run > budget.month && errors.every((e) => !e.startsWith("'budget'"))) errors.push("'budget': one run cannot cost more than the month");
  }
  const folders: Partial<Record<Output, string>> = {};
  if (f.folders !== undefined) {
    if (typeof f.folders !== 'object' || Array.isArray(f.folders)) errors.push("'folders' must name a folder for each document output");
    else for (const [o, v] of Object.entries(f.folders)) {
      if (o !== 'repo-doc' && o !== 'drive-doc') errors.push(`'folders': '${o}' is not a document output`);
      else if (!outputs.includes(o)) errors.push(`'folders': '${o}' is not one of this pack's outputs`);
      else if (!FOLDER.test(String(v))) errors.push(`'folders': '${v}' must be a folder inside the repository, such as .docs/reviews`);
      else folders[o] = String(v).replace(/\/+$/, '');
    }
  }
  if (outputs.includes('repo-doc') && !folders['repo-doc']) errors.push("'folders': a pack that writes repo-doc names the folder its documents go to");
  if (f.model !== undefined && !(MODELS as readonly string[]).includes(String(f.model))) errors.push(`'model' must be ${MODELS.join(', ')}`);
  const runner = String(f.runner ?? 'agent');
  if (runner !== 'agent' && !/^builtin:[a-z][a-z0-9-]*$/.test(runner)) errors.push("'runner' must be agent or builtin:<id>");
  if (runner === 'agent' && !parsed.body) errors.push('an agent pack needs instructions after the front matter');
  if (f.edits !== undefined && f.edits !== 'workflow') errors.push("'edits' can only be workflow: a role changes files in a workflow step and nowhere else");
  const reportsTo = list('reports-to');
  for (const r of reportsTo) if (!ROLE_NAME.test(r)) errors.push(`'reports-to': '${r}' is not a role name`);
  if (reportsTo.includes(name)) errors.push("'reports-to': a role does not report to itself");
  const watches = list('watches');
  for (const k of watches) if (!KIND.test(k)) errors.push(`'watches': '${k}' is not a kind of finding (lowercase letters, digits and dashes, such as pipeline-broken)`);
  // A version is a whole number of 1 or more; based-on names a role and the version of it the copy was made from.
  const version = f.version;
  if (version !== undefined && (typeof version !== 'number' || !Number.isInteger(version) || version < 1)) errors.push(`'version' must be a whole number of 1 or more, not '${String(version)}'`);
  const based = f['based-on'];
  const basedMatch = typeof based === 'string' ? /^([a-z][a-z0-9-]{1,40})@([1-9]\d{0,5})$/.exec(based) : null;
  if (based !== undefined && !basedMatch) errors.push(`'based-on' must be a role and its version, such as cto@2, not '${Array.isArray(based) ? based.join(', ') : String(based)}'`);
  if (errors.length) return { errors };
  return {
    pack: {
      name, description: String(f.description), title: String(f.title ?? name), sources: sources as Source[], outputs: outputs as Output[],
      ...(f.cadence !== undefined ? { cadence: String(f.cadence) } : {}), events, autonomy, folders, budget, ...(f.edits === 'workflow' ? { edits: 'workflow' as const } : {}),
      model: String(f.model) as Pack['model'], runner, reportsTo: [...new Set(reportsTo)], watches: [...new Set(watches)], instructions: parsed.body, origin, ...(path ? { path } : {}),
      ...(typeof version === 'number' ? { version } : {}), ...(basedMatch ? { basedOn: { name: basedMatch[1]!, version: Number(basedMatch[2]) } } : {}),
    },
  };
}

/**
 * What the workspace has connected and switched on: `.onecrew/roles.json`. `repositories` are the GitHub repositories
 * (owner/name) the roles read and file to; `issues` says how each one's issues are filed (its form's headings, type,
 * labels and milestone).
 */
export interface RoleSettings {
  connections: string[];
  enabled: string[];
  repositories?: string[];
  /** Where each role runs when it is not this computer: role name to runner name (`onecrew schedule serve --runner`). */
  placement?: Record<string, string>;
  /** What each runner has connected for itself, by runner name. A role moves to a runner only if it has the role's connections. */
  runners?: Record<string, string[]>;
  issues?: Record<string, { headings: string[]; type?: string; labels?: string[]; milestone?: number }>;
  /** What the company is working toward: the active objectives of the company record, in rank order. The file holds none. */
  objectives?: string[];
  /** The spending sheet the CFO role reads: a CSV of month (YYYY-MM) and amount in the repository, and the monthly budget. */
  finance?: { file: string; monthBudget: number };
  /** When a role runs instead of the pack's own time, by role name: a schedule such as `weekdays 09:00`, or `manual` for only when somebody asks. */
  schedules?: Record<string, string>;
  /** A lower monthly budget than the pack's, by role name, in dollars. A role never spends more than either. */
  budgets?: Record<string, number>;
  /** When a role's scheduled run tells the person, by role name (the schedule's notify modes). */
  notify?: Record<string, 'always' | 'findings' | 'failure' | 'never'>;
  /** What the company tells a role in its own words, by role name; it is added to the pack's instructions. */
  instructions?: Record<string, string>;
  /** The account, model and thinking a role works with, by role name; unset, they are chosen as for any task. */
  agents?: Record<string, { account?: string; model?: string; effort?: 'low' | 'medium' | 'high' }>;
  /** How long a role has to answer a note before it moves up, by severity, as 30m, 4h or 2d. */
  escalation?: Record<string, string>;
  /** The most the scheduled reports of one person may cost the company in a month, in US dollars. */
  briefingLimit?: number;
  /** The company's own length limits and roll-up counts, each replacing the default of that name. */
  limits?: Partial<Record<'title' | 'detail' | 'brief' | 'line' | 'questions' | 'decisions' | 'digest', number>>;
}
export const settingsFile = (root: string): string => join(root, '.onecrew', 'roles.json');

export function readSettings(root: string): RoleSettings {
  const at = (f: string): Partial<RoleSettings> => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) as Partial<RoleSettings> : {});
  const v = at(settingsFile(root)), os = companyHome(root);
  const company = os === root ? {} : at(settingsFile(os));
  for (const k of ['objectives', 'finance'] as const) if (company[k] !== undefined) Object.assign(v, { [k]: company[k] });
  // The company record is the one place; a list an earlier version kept in this file counts until the next save moves it.
  if (hasObjectives(root)) v.objectives = objectiveTitles(root);
  return { ...v, connections: v.connections ?? [], enabled: v.enabled ?? [] };
}

/** Saves the settings. What the company works toward and spends is the company's, so it goes to the company repository when there is one. */
export function writeSettings(root: string, s: RoleSettings): void {
  const os = companyHome(root), { objectives, finance, ...own } = s;
  if (objectives !== undefined) setObjectives(root, objectives);
  if (os === root) { writeJsonAtomic(settingsFile(root), { ...own, ...(finance !== undefined ? { finance } : {}) }); return; }
  if (objectives !== undefined || finance !== undefined) {
    const f = settingsFile(os), before = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) as object : {};
    const { objectives: _, ...rest } = before as Partial<RoleSettings>;
    const after = { ...(objectives !== undefined ? rest : before), ...(finance !== undefined ? { finance } : {}) };
    if (JSON.stringify(after) !== JSON.stringify(before)) writeJsonAtomic(f, after);
  }
  writeJsonAtomic(settingsFile(root), own);
}

/** Why a pack cannot run here: a source or output it declares that this workspace has not connected. */
export function unconnected(pack: Pack, settings: RoleSettings): string[] {
  const have = new Set([...LOCAL_SOURCES, 'inbox', ...settings.connections]);
  return [
    ...pack.sources.filter((s) => !have.has(s)).map((s) => `reads ${s}, which is not connected`),
    ...pack.outputs.filter((o) => !have.has(o)).map((o) => `writes ${o}, which is not connected`),
  ];
}

export interface Loaded { packs: Pack[]; refused: { path: string; errors: string[] }[] }

function folder(dir: string, origin: Origin, into: Loaded): Pack[] {
  if (!existsSync(dir)) return [];
  const out: Pack[] = [];
  for (const n of readdirSync(dir).sort()) {
    const file = join(dir, n, 'SKILL.md');
    if (!statSync(join(dir, n)).isDirectory() || !existsSync(file)) continue;
    const r = parsePack(readFileSync(file, 'utf8'), origin, file);
    if ('errors' in r) into.refused.push({ path: file, errors: r.errors });
    else if (r.pack.name !== n) into.refused.push({ path: file, errors: [`the folder is '${n}' but the pack is named '${r.pack.name}'`] });
    else out.push(r.pack);
  }
  return out;
}

/** Every pack, by name: built-in, then the person's (`<home>/roles`), then the repository's (`.onecrew/roles`). */
export function loadPacks(root: string, home: string, builtIn: readonly string[]): Loaded {
  const into: Loaded = { packs: [], refused: [] };
  const byName = new Map<string, Pack>();
  for (const text of builtIn) {
    const r = parsePack(text, 'built-in');
    if ('errors' in r) throw new Error(`a built-in pack is broken: ${r.errors.join('; ')}`);
    byName.set(r.pack.name, r.pack);
  }
  for (const p of byName.values()) {
    const errors = chartErrors(p, byName);
    if (errors.length) throw new Error(`a built-in pack is broken: ${errors.join('; ')}`);
  }
  const builtIns = new Map([...byName.values()].map((p) => [p.name, { version: p.version ?? 1, title: p.title }]));
  // The person's packs, then the repository's; a later pack of the same name replaces an earlier one.
  const pending = new Map<string, Pack>();
  for (const p of [...folder(join(home, 'roles'), 'user', into), ...folder(join(root, '.onecrew', 'roles'), 'repository', into)]) pending.set(p.name, p);
  // A pack whose reports-to names a role nobody defined, or leads round a loop back to it, would send notes nobody
  // reads: it is refused and the pack it would have replaced stays. Packs that report to each other are taken in turns.
  for (let progress = true; progress && pending.size;) {
    progress = false;
    for (const p of [...pending.values()]) {
      const trial = new Map(byName).set(p.name, p);
      if (chartErrors(p, trial).length) continue;
      byName.set(p.name, p);
      pending.delete(p.name);
      progress = true;
    }
  }
  for (const p of pending.values()) into.refused.push({ path: p.path ?? p.name, errors: chartErrors(p, new Map(byName).set(p.name, p)) });
  // A team's copy that says which built-in it came from is told when that built-in has moved on; nothing in it changes.
  for (const p of byName.values()) {
    if (!p.basedOn) continue;
    const b = builtIns.get(p.basedOn.name);
    if (b && b.version > p.basedOn.version) p.behind = { name: p.basedOn.name, title: b.title, had: p.basedOn.version, now: b.version };
  }
  into.packs = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return into;
}

/** What a person is told about a copy that fell behind its built-in, such as "based on CTO assistant 2; the built-in is now 3". */
export const behindNote = (p: Pick<Pack, 'behind'>): string | undefined => (p.behind ? `based on ${p.behind.title} ${p.behind.had}; the built-in is now ${p.behind.now}` : undefined);

/** Why a pack's place in the reporting chart is wrong, given every other pack. */
function chartErrors(p: Pack, byName: ReadonlyMap<string, Pack>): string[] {
  return [
    ...p.reportsTo.filter((r) => !byName.has(r)).map((r) => `'reports-to': there is no role '${r}'`),
    ...(loops(p.name, byName) ? [`'reports-to': ${p.name} reports round a loop back to itself`] : []),
  ];
}

/** Whether following `reports-to` from a role comes back to it. */
function loops(start: string, byName: ReadonlyMap<string, Pick<Pack, 'reportsTo'>>): boolean {
  const seen = new Set<string>();
  const walk = (n: string): boolean => {
    for (const up of byName.get(n)?.reportsTo ?? []) {
      if (up === start) return true;
      if (seen.has(up)) continue;
      seen.add(up);
      if (walk(up)) return true;
    }
    return false;
  };
  return walk(start);
}
