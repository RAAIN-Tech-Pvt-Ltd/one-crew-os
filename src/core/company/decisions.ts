/**
 * The decision register: what the company decided, who approved it, and what exactly they approved. A decision becomes
 * `approved` only by a human who is not its proposer; an agent never approves, and the approval names the exact version
 * of the artifact (a SHA-256 of its content), so a later change to the artifact makes the approval stale instead of
 * letting it carry over. Decisions taken from old text are `historical_unverified` until a person approves them.
 *
 * The approver's authority is checked against the profiles this register is given; the employee registry that would
 * supply them is separate work, so today the profile is stated by the caller and not verified against a directory.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readJson, writeJsonAtomic } from '../state.ts';
import { AUDITOR, hasRegistry, PROFILES, verified } from './people.ts';

export type Status = 'proposed' | 'approved' | 'rejected' | 'superseded' | 'historical_unverified' | 'archived';
export type ActorKind = 'human' | 'agent';
export interface Actor { id: string; kind: ActorKind; authority?: string }

export interface Approval { by: string; authority?: string; at: string; reason: string; artifactHash: string | null }
export interface Decision {
  id: string;
  title: string;
  /** What kind of action it is: policy, budget, external-communication, hiring, compensation or other. */
  action: string;
  /** The file the decision is about, relative to the workspace; its hash is what an approval covers. */
  artifact?: string;
  /** Where the decision came from: a document, an issue, a message. */
  sources: string[];
  proposedBy: string;
  proposerKind: ActorKind;
  proposedAt: string;
  status: Status;
  approval?: Approval;
  rejection?: { by: string; at: string; reason: string };
  supersededBy?: string;
  supersedes?: string[];
}

export const CONSEQUENTIAL = ['policy', 'budget', 'external-communication', 'hiring', 'compensation', 'offboarding'];
/**
 * Who may approve which action by default, as data. An action not listed needs no particular authority, only a human who
 * did not propose it. A company changes an action's approvers in its own file; see `authorities`.
 */
export const AUTHORITY: Record<string, string[]> = {
  policy: ['company_owner', 'department_lead'],
  budget: ['company_owner', 'department_lead'],
  'external-communication': ['company_owner', 'department_lead', 'project_owner'],
  hiring: ['company_owner', 'department_lead'],
  compensation: ['company_owner'],
  offboarding: ['company_owner', 'department_lead'],
  // Approving someone's timesheet or leave. A department lead approves only within their own department, and a person's
  // own manager may approve whatever their profile; see approvers.ts.
  timesheet: ['company_owner', 'department_lead'],
  leave: ['company_owner', 'department_lead'],
};

/** The company's own approvers per action, replacing the default for each action it names (owner's answer, 2026-12-13). */
export const authorityFile = (root: string): string => join(root, '.onecrew', 'company', 'authority.json');
const ACTION = /^[a-z][a-z0-9-]{0,40}$/;

/**
 * Who may approve which action in this workspace: `AUTHORITY`, with each action that `.onecrew/company/authority.json`
 * names replaced by its list. The file is `{ "version": 1, "actions": { "<action>": ["<profile>", ...] } }`. A file that
 * cannot be read or holds a wrong entry is refused as a whole, never half applied, so a typo cannot change who approves.
 * An empty list is refused too: it would leave the action with no approver rather than any approver.
 */
export function authorities(root: string): { table: Record<string, string[]>; overridden: string[] } {
  const path = authorityFile(root);
  if (!existsSync(path)) return { table: { ...AUTHORITY }, overridden: [] };
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new Error(`refused: ${path} is not valid JSON: ${(e as Error).message}`); }
  const problems: string[] = [];
  const v = raw as { version?: unknown; actions?: unknown } | null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) problems.push('it must hold an object with version and actions');
  else {
    for (const k of Object.keys(v)) if (k !== 'version' && k !== 'actions') problems.push(`unknown field '${k}' (known: version, actions)`);
    if (v.version !== 1) problems.push(`version must be 1, not ${JSON.stringify(v.version)}`);
    if (!v.actions || typeof v.actions !== 'object' || Array.isArray(v.actions)) problems.push("'actions' must name each action with the profiles that approve it");
    else for (const [action, who] of Object.entries(v.actions)) {
      if (!ACTION.test(action)) problems.push(`'${action}' is not an action name (lowercase letters, digits and dashes)`);
      if (!Array.isArray(who) || who.length === 0) { problems.push(`'${action}' must list at least one authority profile`); continue; }
      for (const p of who) if (!(PROFILES as readonly unknown[]).includes(p)) problems.push(`'${action}': '${String(p)}' is not an authority profile (${PROFILES.join(', ')})`);
        else if (p === AUDITOR) problems.push(`'${action}': an auditor reads the record and never approves`);
    }
  }
  if (problems.length) throw new Error(`refused: ${path} has wrong entries, so no approval is checked against it:\n${problems.map((p) => `- ${p}`).join('\n')}`);
  const own = (v as { actions: Record<string, string[]> }).actions;
  return { table: { ...AUTHORITY, ...Object.fromEntries(Object.entries(own).map(([a, who]) => [a, [...new Set(who)]])) }, overridden: Object.keys(own) };
}

/** The profiles that approve this action here, or undefined when it needs only a person who did not propose it. */
export const authorityFor = (root: string, action: string): string[] | undefined => authorities(root).table[action];

const file = (root: string): string => join(root, '.onecrew', 'company', 'decisions.json');
interface Register { version: 1; decisions: Decision[] }
const read = (root: string): Register => readJson<Register>(file(root), { version: 1, decisions: [] });
const write = (root: string, r: Register): void => writeJsonAtomic(file(root), r);
const now = (): string => new Date().toISOString();

export const hashOf = (root: string, artifact: string | undefined): string | null => {
  if (!artifact) return null;
  const p = resolve(root, artifact);
  if (!existsSync(p)) return null;
  return createHash('sha256').update(readFileSync(p)).digest('hex');
};

export const list = (root: string): Decision[] => read(root).decisions;
export const find = (root: string, id: string): Decision | undefined => read(root).decisions.find((d) => d.id === id);

/** An approved decision is current only while the artifact it approved is unchanged. */
export function isCurrent(root: string, d: Decision): boolean {
  return d.status === 'approved' && !!d.approval && d.approval.artifactHash === hashOf(root, d.artifact);
}

export interface ProposeInput { title: string; action: string; artifact?: string; sources?: string[]; by: Actor }

/** With an employee registry, a person who records anything in the register must be an active employee in it. */
const checkPerson = (root: string, by: Actor): void => { if (by.kind === 'human' && hasRegistry(root)) verified(root, by.id); };
/** An auditor checks decisions and never makes them; with a registry the profile is the registry's. */
const notAuditor = (root: string, by: Actor, act: string): void => {
  const authority = hasRegistry(root) ? verified(root, by.id)!.authority : by.authority;
  if (authority === AUDITOR) throw new Error(`refused: ${by.id} is an auditor; an auditor reads decisions and never ${act}s them`);
};

/**
 * What a consequential command checks before it acts: the decision exists, is for that kind of action, and is approved
 * and current (its artifact unchanged since). Anything else is refused with what is missing.
 */
export function requireDecision(root: string, id: string | undefined, action: string): Decision {
  if (!id) throw new Error(`refused: a ${action} action needs an approved decision (--decision <id>); propose one with onecrew company decision propose "<title>" --action ${action}`);
  const d = find(root, id);
  if (!d) throw new Error(`refused: no decision ${id}`);
  if (d.action !== action) throw new Error(`refused: ${id} is a ${d.action} decision, not ${action}`);
  const state = effective(root, d);
  if (state !== 'approved') throw new Error(`refused: ${id} is ${state}; it must be approved${state === 'stale' ? ' again, because its artifact changed' : ''}`);
  return d;
}

export function propose(root: string, input: ProposeInput): Decision {
  if (!input.title.trim()) throw new Error('a decision needs a title');
  checkPerson(root, input.by);
  const r = read(root);
  const d: Decision = {
    id: `D-${String(r.decisions.length + 1).padStart(4, '0')}`,
    title: input.title.trim(), action: input.action, ...(input.artifact ? { artifact: input.artifact } : {}),
    sources: input.sources ?? [], proposedBy: input.by.id, proposerKind: input.by.kind, proposedAt: now(), status: 'proposed',
  };
  write(root, { ...r, decisions: [...r.decisions, d] });
  return d;
}

/** Decisions found in old text: never approved by this step, whatever the text says. */
export function importHistorical(root: string, items: { title: string; source: string; action?: string }[], by: Actor): Decision[] {
  checkPerson(root, by);
  const r = read(root);
  const made = items.map((it, i): Decision => ({
    id: `D-${String(r.decisions.length + i + 1).padStart(4, '0')}`, title: it.title.trim(), action: it.action ?? 'other', sources: [it.source],
    proposedBy: by.id, proposerKind: by.kind, proposedAt: now(), status: 'historical_unverified',
  }));
  write(root, { ...r, decisions: [...r.decisions, ...made] });
  return made;
}

const must = (root: string, id: string): { r: Register; d: Decision } => {
  const r = read(root);
  const d = r.decisions.find((x) => x.id === id);
  if (!d) throw new Error(`no decision ${id}`);
  return { r, d };
};
const replace = (root: string, r: Register, d: Decision): Decision => { write(root, { ...r, decisions: r.decisions.map((x) => (x.id === d.id ? d : x)) }); return d; };

/** Only a human with the authority the action needs, who did not propose it, approves. The approval covers the artifact as it is now. */
export function approve(root: string, id: string, by: Actor, reason: string): Decision {
  const { r, d } = must(root, id);
  if (by.kind !== 'human') throw new Error('refused: an agent never approves a decision; a person does');
  if (!reason.trim()) throw new Error('an approval needs a reason');
  // With an employee registry the authority comes from it, never from what the caller says.
  if (hasRegistry(root)) { const who = verified(root, by.id); by = { ...by, authority: who!.authority }; }
  notAuditor(root, by, 'approve');
  if (d.status !== 'proposed' && d.status !== 'historical_unverified' && !(d.status === 'approved' && !isCurrent(root, d))) throw new Error(`${id} is ${d.status}; only a proposed, historical_unverified or stale approved decision is approved`);
  if (d.proposedBy === by.id && d.status === 'proposed') throw new Error('refused: the person who proposed a decision cannot approve it');
  const needs = authorityFor(root, d.action);
  if (needs && (!by.authority || !needs.includes(by.authority))) throw new Error(`refused: ${d.action} decisions are approved by ${needs.join(' or ')}; ${by.id} is ${by.authority ?? 'not stated'}`);
  if (d.artifact && hashOf(root, d.artifact) === null) throw new Error(`the artifact ${d.artifact} does not exist, so there is nothing to approve`);
  return replace(root, r, { ...d, status: 'approved', approval: { by: by.id, ...(by.authority ? { authority: by.authority } : {}), at: now(), reason: reason.trim(), artifactHash: hashOf(root, d.artifact) } });
}

export function reject(root: string, id: string, by: Actor, reason: string): Decision {
  const { r, d } = must(root, id);
  if (by.kind !== 'human') throw new Error('refused: an agent never rejects a decision; a person does');
  if (!reason.trim()) throw new Error('a rejection needs a reason');
  checkPerson(root, by);
  notAuditor(root, by, 'reject');
  return replace(root, r, { ...d, status: 'rejected', rejection: { by: by.id, at: now(), reason: reason.trim() } });
}

/** `old` is replaced by `next`, which must itself be approved and current. */
export function supersede(root: string, oldId: string, nextId: string): Decision {
  const { r, d } = must(root, oldId);
  const next = r.decisions.find((x) => x.id === nextId);
  if (!next || !isCurrent(root, next)) throw new Error(`${nextId} must be an approved, current decision to replace ${oldId}`);
  write(root, { ...r, decisions: r.decisions.map((x) => (x.id === oldId ? { ...d, status: 'superseded' as const, supersededBy: nextId } : x.id === nextId ? { ...x, supersedes: [...(x.supersedes ?? []), oldId] } : x)) });
  return must(root, oldId).d;
}

export const archive = (root: string, id: string): Decision => { const { r, d } = must(root, id); return replace(root, r, { ...d, status: 'archived' }); };

/** What a reader should believe: `approved` becomes `stale` when the artifact changed after approval. */
export const effective = (root: string, d: Decision): Status | 'stale' => (d.status === 'approved' && !isCurrent(root, d) ? 'stale' : d.status);
