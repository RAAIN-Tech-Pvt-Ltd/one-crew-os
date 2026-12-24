/**
 * What a workspace sends the hub (#256): counts, states and names, never source code, file paths, requests, commands,
 * errors or secrets. The report is built from an allow-list, field by field, and the finished text is scanned once more
 * for secret shapes, so a field added later cannot carry one by accident. The hub re-checks every report it reads.
 *
 * Reports travel through a folder both machines reach (a shared drive), the same way role results do; the hub's own
 * listener comes later and waits for ADR 0013.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { repoFromRemote } from '../company/scopes.ts';
import { groupOf, RUN_GROUPS, type RunGroup } from '../runs/api.ts';
import type { RunRecord } from '../runs/store.ts';
import { verificationOf, type VerificationState } from '../runs/verification.ts';
import { SECRET_PATTERNS } from '../secret-patterns.ts';
import type { LastCheck } from '../work/brief.ts';

export const REPORT_SUFFIX = '.onecrew-hub.json';
export const RECENT = 20;
const NAME = /^[A-Za-z0-9][\w.-]{0,62}$/;
const REPO = /^[A-Za-z0-9][\w.-]{0,99}\/[A-Za-z0-9][\w.-]{0,99}$/;
const RUN_ID = /^[\w-]{1,40}$/;
const PROVIDER = /^[\w.-]{1,40}$/;

export interface ReportRun {
  id: string;
  group: RunGroup;
  provider: string;
  startedAt: number;
  endedAt?: number;
  toolCalls: number;
  costUsd?: number;
  changes?: { files: number; added: number; removed: number };
  verification: VerificationState;
}
export interface HubReport {
  version: 1;
  /** The machine or person that sent it, as named on that machine. */
  reporter: string;
  /** The workspace's folder name; informational. */
  workspace: string;
  /** The origin repository, `owner/name`, from which the hub works out the scope itself. */
  repo?: string;
  at: string;
  projects: { name: string; kind: 'dev-run' | 'scripts' }[];
  runs: { total: number; groups: Record<RunGroup, number>; recent: ReportRun[] };
  check?: { at: number; tier: string; ok: boolean; passed: number; failed: number; skipped: number };
}

export interface ReportInput {
  reporter: string;
  workspace: string;
  repo?: string;
  now?: number;
  projects: { name: string; kind: 'dev-run' | 'scripts' }[];
  runs: readonly RunRecord[];
  check?: LastCheck | null;
}

const num = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0);

/** The first secret shape the text carries, or undefined. */
export function secretIn(text: string): string | undefined {
  for (const [re, what] of SECRET_PATTERNS) if (re.test(text)) return what;
  return undefined;
}

/** A name that is safe to send: a short word with no path, no spaces and no secret shape; anything else is refused. */
function name(text: string, what: string): string {
  if (!NAME.test(text) || secretIn(text)) throw new Error(`refused: the ${what} '${text.slice(0, 40)}' is not a plain name, so it is not sent`);
  return text;
}

export function buildReport(i: ReportInput): HubReport {
  const runs = [...i.runs].sort((a, b) => b.startedAt - a.startedAt);
  const groups = Object.fromEntries(RUN_GROUPS.map((g) => [g, 0])) as Record<RunGroup, number>;
  for (const r of runs) groups[groupOf(r)] += 1;
  const recent: ReportRun[] = runs.slice(0, RECENT).filter((r) => RUN_ID.test(r.id)).map((r) => ({
    id: r.id,
    group: groupOf(r),
    provider: PROVIDER.test(r.provider) ? r.provider : 'other',
    startedAt: num(r.startedAt),
    ...(r.endedAt ? { endedAt: num(r.endedAt) } : {}),
    toolCalls: num(r.toolCalls),
    ...(r.costUsd !== undefined ? { costUsd: num(r.costUsd) } : {}),
    ...(r.changes ? { changes: { files: num(r.changes.files), added: num(r.changes.added), removed: num(r.changes.removed) } } : {}),
    verification: verificationOf(r).state,
  }));
  const report: HubReport = {
    version: 1,
    reporter: name(i.reporter, 'reporter name'),
    workspace: name(i.workspace.replace(/[^\w.-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '') || 'workspace', 'workspace name'),
    ...(i.repo && REPO.test(i.repo) ? { repo: i.repo.toLowerCase() } : {}),
    at: new Date(i.now ?? Date.now()).toISOString(),
    projects: i.projects.filter((p) => NAME.test(p.name) && !secretIn(p.name)).map((p) => ({ name: p.name, kind: p.kind === 'dev-run' ? 'dev-run' : 'scripts' })),
    runs: { total: runs.length, groups, recent },
    ...(i.check ? { check: { at: num(i.check.at), tier: /^[a-z]{1,12}$/.test(i.check.tier) ? i.check.tier : 'other', ok: Boolean(i.check.ok), passed: num(i.check.passed), failed: i.check.failed?.length ?? 0, skipped: num(i.check.skipped) } } : {}),
  };
  const found = secretIn(JSON.stringify(report));
  if (found) throw new Error(`refused: the report would carry ${found}, so it is not sent`);
  return report;
}

/** The origin repository of a checkout, `owner/name`, when it is on GitHub. */
export function originRepo(root: string): string | undefined {
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? repoFromRemote(r.stdout) : undefined;
}

export const reportFile = (folder: string, r: HubReport): string => join(folder, `${r.reporter}--${r.workspace}${REPORT_SUFFIX}`);

/** Writes the report into the folder, replacing this reporter's last one for the workspace in one step. */
export function writeReport(folder: string, r: HubReport): string {
  mkdirSync(folder, { recursive: true });
  const file = reportFile(folder, r);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(r, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return file;
}

export const workspaceName = (root: string): string => basename(root);
