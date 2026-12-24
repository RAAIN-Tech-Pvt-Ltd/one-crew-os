/**
 * Where a company's records are kept (attendance, timesheets, leave, and workflow runs as workflow execution state): the
 * provider the storage plan chooses for each, opened through the storage port. SQLite is one file under the onecrew data folder, never in a repository, so
 * nobody's hours are committed to git. PostgreSQL is the provider for a team sharing one set of records; its connection
 * string comes from the environment variable ONECREW_RECORDS_URL and its driver (`pg`) is installed separately.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { dataHome, workspaceId } from '../paths.ts';
import { openStorage, sameValue, type Json, type Storage } from '../storage/index.ts';
import { DEFAULTS, PROVIDERS, readPlan, type Choices } from '../storage/plan.ts';

export type RecordKind = 'attendance' | 'timesheets' | 'leave' | 'workflow-state';
export const RECORDS_URL = 'ONECREW_RECORDS_URL';

/** The provider the storage plan names for one kind of record; the solo default with no plan. */
export const providerOf = (root: string, kind: RecordKind): string => readPlan(root)?.choices[kind] ?? DEFAULTS.solo[kind]!;

/** The collections each kind of record is kept in. */
export const COLLECTIONS: Record<RecordKind, string[]> = { attendance: ['attendance', 'attendance-open'], timesheets: ['timesheets'], leave: ['leave'], 'workflow-state': ['workflow-runs'] };
export const RECORD_KINDS = Object.keys(COLLECTIONS) as RecordKind[];
/** Kinds read together, which must be kept by the same provider. */
const TOGETHER: RecordKind[] = ['attendance', 'timesheets'];

/** The storage spec for one kind of record, or a refusal saying what to set up. */
export function recordsSpec(root: string, kind: RecordKind, o: { home?: string; env?: NodeJS.ProcessEnv } = {}): string {
  return specOf(root, kind, providerOf(root, kind), o);
}

const sqliteFile = (root: string, home?: string): string => join(home ?? dataHome(), 'records', `${workspaceId(root)}.sqlite`);

function specOf(root: string, kind: RecordKind, provider: string, o: { home?: string; env?: NodeJS.ProcessEnv }): string {
  if (provider === 'sqlite') return `sqlite:${sqliteFile(root, o.home)}`;
  if (provider === 'postgres') {
    if (!(o.env ?? process.env)[RECORDS_URL]) throw new Error(`refused: the storage plan keeps ${kind} in PostgreSQL, but ${RECORDS_URL} is not set. Set it to the server's address, or keep this computer's records in SQLite: onecrew storage plan set ${kind}=sqlite --yes`);
    return `postgres:env:${RECORDS_URL}`;
  }
  throw new Error(`refused: the storage plan keeps ${kind} in ${provider}, which cannot hold them. Try: onecrew storage plan set ${kind}=sqlite --yes`);
}

/**
 * Opens the one store that holds every kind of record named, runs `fn` and closes it. Kinds that are read together
 * (a timesheet is built from attendance) must be kept by the same provider, so a plan that splits them is refused.
 */
export function withRecords<T>(root: string, kinds: RecordKind | RecordKind[], fn: (s: Storage) => T, o: { home?: string; env?: NodeJS.ProcessEnv } = {}): T {
  const list = Array.isArray(kinds) ? kinds : [kinds];
  if (new Set(list.map((k) => providerOf(root, k))).size > 1) throw new Error(`refused: ${list.join(' and ')} are read together, so they must be kept in the same place, and the storage plan puts them in different ones. Try: onecrew storage plan set ${list.map((k) => `${k}=sqlite`).join(' ')} --yes`);
  const store = openStorage(recordsSpec(root, list[0]!, o), join(o.home ?? dataHome(), 'records'), o.env);
  try { return fn(store); } finally { store.close(); }
}

export interface MovedKind { kind: RecordKind; from: string; to: string; records: number }
export interface MoveOptions { home?: string; env?: NodeJS.ProcessEnv; open?: (spec: string, folder: string) => Storage }

/**
 * What a plan change does to the records a feature reads (attendance, timesheets, leave, workflow runs): for each kind whose provider
 * changes, every record is copied from the old provider to the new one and checked value by value, so the records stay
 * readable from where the plan now says they are. A record the new provider already holds with a different value is a
 * conflict, and nothing is copied. The old copy is left as it was, so the change can be undone by setting the old
 * provider again; nothing reads it while the plan names the new one. With `dryRun` nothing is written and the counts
 * are what would move. Throws, having written nothing to the new provider, when a move cannot be made.
 */
export function moveRecords(root: string, from: Choices, to: Choices, o: MoveOptions & { dryRun?: boolean } = {}): MovedKind[] {
  const prov = (c: Choices, k: RecordKind): string => c[k] ?? DEFAULTS.solo[k]!;
  if (new Set(TOGETHER.map((k) => prov(to, k))).size > 1) throw new Error(`refused: ${TOGETHER.join(' and ')} are read together, so they must be kept in the same place; set both to the same provider`);
  const open = o.open ?? ((spec: string, folder: string) => openStorage(spec, folder, o.env));
  const folder = join(o.home ?? dataHome(), 'records');
  const out: MovedKind[] = [];
  for (const kind of RECORD_KINDS) {
    const a = prov(from, kind); const b = prov(to, kind);
    if (a === b) continue;
    // Nothing kept yet means nothing to move, and no reason to ask for the new provider's address.
    if (a === 'sqlite' && !existsSync(sqliteFile(root, o.home)) && !o.open) { out.push({ kind, from: a, to: b, records: 0 }); continue; }
    const src = open(specOf(root, kind, a, o), folder);
    try {
      const rows: [string, string, Json][] = [];
      for (const c of COLLECTIONS[kind]) for (const k of src.keys(c)) rows.push([c, k, src.get(c, k) as Json]);
      if (!rows.length) { out.push({ kind, from: a, to: b, records: 0 }); continue; }
      const dst = open(specOf(root, kind, b, o), folder);
      try {
        const clash = rows.find(([c, k, v]) => { const there = dst.get(c, k); return there !== undefined && !sameValue(there, v); });
        if (clash) throw new Error(`refused: ${PROVIDERS[b as keyof typeof PROVIDERS]?.label ?? b} already holds ${kind} record ${clash[1]} with a different value, so the ${kind} records were not moved. Compare the two, or keep ${kind} where it is`);
        if (!o.dryRun) {
          dst.transaction((tx) => { for (const [c, k, v] of rows) tx.put(c, k, v); });
          for (const [c, k, v] of rows) if (!sameValue(dst.get(c, k), v)) throw new Error(`the ${kind} record ${k} reads back differently after the move; the plan was not changed`);
        }
        out.push({ kind, from: a, to: b, records: rows.length });
      } finally { dst.close(); }
    } finally { src.close(); }
  }
  return out;
}
