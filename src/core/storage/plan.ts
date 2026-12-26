/**
 * Which storage provider holds each kind of company information. A registry says what each provider can do, a table says
 * what each category needs, and a choice is accepted only when the provider meets the need. Each category has exactly
 * one canonical provider; an index or cache of it is never a second editable copy.
 *
 * This chooses and validates. The adapters that read and write (`sqlite.ts`, `remote.ts`) and the connectors for GitHub
 * and Drive are separate work; a provider marked `adapter: false` here is a choice the plan can record but nothing yet reads.
 */
import { readRecord, writeJsonAtomic } from '../state.ts';
import { companyFile } from '../company/home.ts';

export type Provider = 'github' | 'drive' | 'files' | 'sqlite' | 'postgres';

export interface ProviderFacts {
  label: string;
  holds: 'documents' | 'records' | 'both';
  /** Several people may write at once without losing a write. */
  concurrentWriters: boolean;
  /** All-or-nothing updates across several records. */
  transactions: boolean;
  /** Works with no network. */
  offline: boolean;
  /** Earlier versions can be read back. */
  history: boolean;
  /** Reachable by more than one computer. */
  shared: boolean;
  /** Code in this repository can read and write it today. */
  adapter: boolean;
}

export const PROVIDERS: Record<Provider, ProviderFacts> = {
  github: { label: 'GitHub', holds: 'documents', concurrentWriters: true, transactions: false, offline: false, history: true, shared: true, adapter: false },
  drive: { label: 'Google Drive', holds: 'documents', concurrentWriters: true, transactions: false, offline: false, history: true, shared: true, adapter: false },
  files: { label: 'Local filesystem', holds: 'both', concurrentWriters: false, transactions: false, offline: true, history: false, shared: false, adapter: true },
  sqlite: { label: 'SQLite', holds: 'records', concurrentWriters: false, transactions: true, offline: true, history: false, shared: false, adapter: true },
  postgres: { label: 'PostgreSQL', holds: 'records', concurrentWriters: true, transactions: true, offline: false, history: false, shared: true, adapter: true },
};

export interface Category {
  id: string;
  label: string;
  kind: 'documents' | 'records';
  /** Providers that can serve it at all. */
  allowed: Provider[];
  /** Needs more than one writer at a time and all-or-nothing updates, once more than one person shares the installation. */
  sharedNeeds?: { concurrentWriters?: boolean; transactions?: boolean; shared?: boolean };
  /** A record that is evidence: its history must be readable. */
  needsHistory?: boolean;
}

export const CATEGORIES: Category[] = [
  { id: 'knowledge', label: 'Company knowledge', kind: 'documents', allowed: ['github', 'drive', 'files'], sharedNeeds: { shared: true } },
  { id: 'policies', label: 'Company policies', kind: 'documents', allowed: ['github', 'drive'], sharedNeeds: { shared: true }, needsHistory: true },
  { id: 'decisions', label: 'Company decisions', kind: 'documents', allowed: ['github', 'drive'], sharedNeeds: { shared: true }, needsHistory: true },
  { id: 'projects', label: 'Project documentation', kind: 'documents', allowed: ['github', 'drive', 'files'], sharedNeeds: { shared: true } },
  { id: 'profiles', label: 'Employee profiles', kind: 'records', allowed: ['sqlite', 'postgres', 'github'], sharedNeeds: { shared: true } },
  { id: 'attendance', label: 'Attendance events', kind: 'records', allowed: ['sqlite', 'postgres'], sharedNeeds: { concurrentWriters: true, transactions: true, shared: true } },
  { id: 'timesheets', label: 'Timesheets', kind: 'records', allowed: ['sqlite', 'postgres'], sharedNeeds: { concurrentWriters: true, transactions: true, shared: true } },
  { id: 'leave', label: 'Leave records', kind: 'records', allowed: ['sqlite', 'postgres'], sharedNeeds: { concurrentWriters: true, transactions: true, shared: true } },
  { id: 'tasks', label: 'Tasks', kind: 'records', allowed: ['github', 'postgres'], sharedNeeds: { shared: true } },
  { id: 'approvals', label: 'Approvals', kind: 'records', allowed: ['github', 'sqlite', 'postgres'], sharedNeeds: { concurrentWriters: true, shared: true } },
  { id: 'workflows', label: 'Workflow definitions', kind: 'documents', allowed: ['github'], sharedNeeds: { shared: true }, needsHistory: true },
  { id: 'workflow-state', label: 'Workflow execution state', kind: 'records', allowed: ['sqlite', 'postgres'], sharedNeeds: { concurrentWriters: true, transactions: true, shared: true } },
  { id: 'audit', label: 'Audit records', kind: 'records', allowed: ['github', 'sqlite', 'postgres'], sharedNeeds: { concurrentWriters: true, shared: true }, needsHistory: false },
];

export type Mode = 'solo' | 'team';
export type Choices = Record<string, Provider>;

export const DEFAULTS: Record<Mode, Choices> = {
  solo: { knowledge: 'files', policies: 'github', decisions: 'github', projects: 'files', profiles: 'sqlite', attendance: 'sqlite', timesheets: 'sqlite', leave: 'sqlite', tasks: 'github', approvals: 'sqlite', workflows: 'github', 'workflow-state': 'sqlite', audit: 'sqlite' },
  team: { knowledge: 'github', policies: 'github', decisions: 'github', projects: 'github', profiles: 'postgres', attendance: 'postgres', timesheets: 'postgres', leave: 'postgres', tasks: 'github', approvals: 'postgres', workflows: 'github', 'workflow-state': 'postgres', audit: 'postgres' },
};

export interface Problem { category: string; message: string }

/** What is wrong with a choice. Empty means every category has one provider that meets its needs. */
export function validate(choices: Choices, mode: Mode): Problem[] {
  const out: Problem[] = [];
  for (const c of CATEGORIES) {
    const id = choices[c.id];
    if (!id) { out.push({ category: c.id, message: `${c.label}: no provider chosen` }); continue; }
    const p = PROVIDERS[id];
    if (!p) { out.push({ category: c.id, message: `${c.label}: '${id}' is not a provider (${Object.keys(PROVIDERS).join(', ')})` }); continue; }
    if (!c.allowed.includes(id)) { out.push({ category: c.id, message: `${c.label} cannot be kept in ${p.label}; choose ${c.allowed.map((a) => PROVIDERS[a].label).join(', ')}` }); continue; }
    if (mode === 'team') {
      const n = c.sharedNeeds ?? {};
      if (n.concurrentWriters && !p.concurrentWriters) out.push({ category: c.id, message: `${c.label} is written by several people at once, and ${p.label} cannot take concurrent writers; use ${c.allowed.filter((a) => PROVIDERS[a].concurrentWriters).map((a) => PROVIDERS[a].label).join(' or ') || 'another provider'}` });
      else if (n.transactions && !p.transactions) out.push({ category: c.id, message: `${c.label} needs all-or-nothing updates, which ${p.label} does not give` });
      else if (n.shared && !p.shared) out.push({ category: c.id, message: `${c.label} is shared by the team, and ${p.label} is reachable from one computer only` });
    }
    if (c.needsHistory && !p.history) out.push({ category: c.id, message: `${c.label} is evidence and needs readable history, which ${p.label} does not keep` });
  }
  for (const k of Object.keys(choices)) if (!CATEGORIES.some((c) => c.id === k)) out.push({ category: k, message: `'${k}' is not a data category (${CATEGORIES.map((c) => c.id).join(', ')})` });
  return out;
}

/** Choices whose provider cannot be read or written by this program yet. */
export const withoutAdapter = (choices: Choices): string[] => CATEGORIES.filter((c) => choices[c.id] && PROVIDERS[choices[c.id]!]?.adapter === false).map((c) => `${c.label} (${PROVIDERS[choices[c.id]!]!.label})`);

export interface SavedPlan { version: 1; mode: Mode; choices: Choices }

export const planFile = (root: string): string => companyFile(root, '.onecrew', 'storage-plan.json');
export const readPlan = (root: string): SavedPlan | undefined => { const p = readRecord<SavedPlan | null>(planFile(root), null); return p && p.version === 1 ? p : undefined; };

/** Saves only a plan that validates; the one canonical provider of each category is the value stored. */
export function savePlan(root: string, plan: SavedPlan): void {
  const bad = validate(plan.choices, plan.mode);
  if (bad.length) throw new Error(bad.map((b) => b.message).join('\n'));
  writeJsonAtomic(planFile(root), plan);
}

/** The categories whose provider differs between two plans, as `label: from -> to`. */
export function planChanges(from: Choices, to: Choices): string[] {
  return CATEGORIES.filter((c) => from[c.id] && to[c.id] && from[c.id] !== to[c.id])
    .map((c) => `${c.label}: ${PROVIDERS[from[c.id]!]?.label ?? from[c.id]} -> ${PROVIDERS[to[c.id]!]?.label ?? to[c.id]}`);
}

export function matrix(choices: Choices, mode: Mode): string[] {
  const rows = CATEGORIES.map((c) => {
    const id = choices[c.id];
    const bad = validate({ ...choices }, mode).filter((p) => p.category === c.id);
    return `  ${c.label.padEnd(26)} ${(id ? PROVIDERS[id]?.label ?? id : '(none)').padEnd(18)} ${bad.length ? `NOT VALID: ${bad[0]!.message}` : `one of ${c.allowed.map((a) => PROVIDERS[a].label).join(', ')}`}`;
  });
  return [`Storage plan (${mode === 'team' ? 'a team sharing one installation' : 'one person'}):`, ...rows];
}
