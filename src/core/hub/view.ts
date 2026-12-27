/**
 * The hub's side: it reads every workspace report in the folder, re-checks each one, places it in the company's
 * scope tree from its repository (never from what the report says about itself), and shows a person the records of the
 * scopes they belong to and only totals for the rest.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chain, projectOf, tree, type Scope, type Tree } from '../company/scopes.ts';
import { findDepartment } from '../company/department-list.ts';
import { verified, type Resolved } from '../company/people.ts';
import { RUN_GROUPS, type RunGroup } from '../runs/api.ts';
import { REPORT_SUFFIX, secretIn, type HubReport, type ReportRun } from './report.ts';

export const STALE_DAYS = 7;
const NAME = /^[A-Za-z0-9][\w.-]{0,62}$/;
const REPO = /^[a-z0-9][\w.-]{0,99}\/[a-z0-9][\w.-]{0,99}$/;
const VERIFICATION = ['VERIFIED', 'PARTIALLY VERIFIED', 'UNVERIFIED', 'FAILED', 'BLOCKED'];
const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});

/** Rebuilds a report from what was read, keeping only the known fields in their known shapes; throws with the reason otherwise. */
export function sanitize(raw: unknown): HubReport {
  const r = obj(raw);
  if (r.version !== 1) throw new Error('not a version 1 hub report');
  for (const k of ['reporter', 'workspace'] as const) if (typeof r[k] !== 'string' || !NAME.test(r[k] as string)) throw new Error(`${k} is not a plain name`);
  if (r.repo !== undefined && (typeof r.repo !== 'string' || !REPO.test(r.repo))) throw new Error('repo is not owner/name');
  if (typeof r.at !== 'string' || Number.isNaN(Date.parse(r.at))) throw new Error('at is not a time');
  const runs = obj(r.runs);
  const groups = obj(runs.groups);
  const recent = Array.isArray(runs.recent) ? runs.recent.slice(0, 50) : [];
  const out: HubReport = {
    version: 1,
    reporter: r.reporter as string,
    workspace: r.workspace as string,
    ...(r.repo ? { repo: r.repo as string } : {}),
    at: new Date(Date.parse(r.at)).toISOString(),
    projects: (Array.isArray(r.projects) ? r.projects : []).map(obj).filter((p) => typeof p.name === 'string' && NAME.test(p.name)).map((p) => ({ name: p.name as string, kind: p.kind === 'dev-run' ? 'dev-run' as const : 'scripts' as const })),
    runs: {
      total: isNum(runs.total) ? runs.total : 0,
      groups: Object.fromEntries(RUN_GROUPS.map((g) => [g, isNum(groups[g]) ? groups[g] : 0])) as Record<RunGroup, number>,
      recent: recent.map(obj).filter((x) => typeof x.id === 'string' && /^[\w-]{1,40}$/.test(x.id) && RUN_GROUPS.includes(x.group as RunGroup)).map((x): ReportRun => ({
        id: x.id as string,
        group: x.group as RunGroup,
        provider: typeof x.provider === 'string' && /^[\w.-]{1,40}$/.test(x.provider) ? x.provider : 'other',
        startedAt: isNum(x.startedAt) ? x.startedAt : 0,
        ...(isNum(x.endedAt) ? { endedAt: x.endedAt } : {}),
        toolCalls: isNum(x.toolCalls) ? x.toolCalls : 0,
        ...(isNum(x.costUsd) ? { costUsd: x.costUsd } : {}),
        ...(x.changes ? { changes: { files: isNum(obj(x.changes).files) ? obj(x.changes).files as number : 0, added: isNum(obj(x.changes).added) ? obj(x.changes).added as number : 0, removed: isNum(obj(x.changes).removed) ? obj(x.changes).removed as number : 0 } } : {}),
        verification: (VERIFICATION.includes(x.verification as string) ? x.verification : 'UNVERIFIED') as ReportRun['verification'],
      })),
    },
    ...(r.check ? (() => { const c = obj(r.check); return { check: { at: isNum(c.at) ? c.at : 0, tier: typeof c.tier === 'string' && /^[a-z]{1,12}$/.test(c.tier) ? c.tier : 'other', ok: c.ok === true, passed: isNum(c.passed) ? c.passed : 0, failed: isNum(c.failed) ? c.failed : 0, skipped: isNum(c.skipped) ? c.skipped : 0 } }; })() : {}),
  };
  const found = secretIn(JSON.stringify(out));
  if (found) throw new Error(`it carries ${found}`);
  return out;
}

export interface Placed { report: HubReport; scope: Scope; chain: Scope[]; stale: boolean; file: string }
export interface Read { placed: Placed[]; refused: { file: string; why: string }[] }

/** The scope a report belongs to, from the hub's own tree: the project that lists its repository, otherwise the company. */
export function place(t: Tree, r: { repo?: string }): Scope[] {
  if (t.implicit || !r.repo) return ['company'];
  const p = projectOf(t, r.repo);
  try { return p ? chain(t, `project:${p.id}`) : ['company']; } catch { return ['company']; }
}

export function readReports(folder: string, t: Tree, now = Date.now()): Read {
  const out: Read = { placed: [], refused: [] };
  if (!existsSync(folder)) return out;
  for (const f of readdirSync(folder).filter((n) => n.endsWith(REPORT_SUFFIX)).sort()) {
    try {
      const report = sanitize(JSON.parse(readFileSync(join(folder, f), 'utf8')));
      const c = place(t, report);
      out.placed.push({ report, scope: c[0]!, chain: c, stale: now - Date.parse(report.at) > STALE_DAYS * 86_400_000, file: f });
    } catch (e) { out.refused.push({ file: f, why: e instanceof SyntaxError ? 'not JSON' : (e as Error).message }); }
  }
  return out;
}

/** The scopes whose records a person sees in full, or `all`. */
export function reachOf(t: Tree, who: Resolved): 'all' | Set<Scope> {
  const e = who.employee;
  if (e.authority === 'company_owner' || e.authority === 'system_administrator') return 'all';
  const mine = new Set<Scope>();
  for (const [kind, list] of [['department', t.departments], ['product', t.products], ['project', t.projects]] as const) for (const u of list) if (u.lead === e.id) mine.add(`${kind}:${u.id}`);
  const own = findDepartment(t.departments, e.department);
  if (e.authority === 'department_lead' && own) mine.add(`department:${own.id}`);
  // What the scope policy lets them reach, not only what GitHub grants: a project the policy closes to them is not theirs.
  const granted = new Set(Object.keys(who.access).map((r) => r.toLowerCase()));
  for (const p of t.projects) if ((p.repos ?? []).some((r) => granted.has(r.toLowerCase()))) mine.add(`project:${p.id}`);
  return mine;
}

export interface View {
  who: string;
  reach: 'all' | Scope[];
  records: Placed[];
  /** Everything the person may not read record by record, as totals only. */
  others: { workspaces: number; runs: Record<RunGroup, number> };
  /** Files in the folder that were not read as reports, with why; shown only to someone who sees every scope. */
  refused: { file: string; why: string }[];
}

/** What one person sees. The identity must resolve to an active employee in the company's registry. */
export function viewFor(companyRoot: string, folder: string, who: string, now = Date.now()): View {
  const person = verified(companyRoot, who)!;
  const t = tree(companyRoot);
  const read = readReports(folder, t, now);
  const reach = reachOf(t, person);
  const sees = (p: Placed): boolean => reach === 'all' || p.chain.some((s) => reach.has(s));
  const others = { workspaces: 0, runs: Object.fromEntries(RUN_GROUPS.map((g) => [g, 0])) as Record<RunGroup, number> };
  const records: Placed[] = [];
  for (const p of read.placed) {
    if (sees(p)) { records.push(p); continue; }
    others.workspaces += 1;
    for (const g of RUN_GROUPS) others.runs[g] += p.report.runs.groups[g];
  }
  return { who: person.employee.id, reach: reach === 'all' ? 'all' : [...reach].sort(), records, others, refused: reach === 'all' ? read.refused : [] };
}
