/**
 * The scope tree: company, departments, products and projects. Stored in the company repository at
 * `.onecrew/company/scopes.json`. With no file there is one implicit project, the workspace, so a single-repository setup
 * sees no levels it does not use. Policy inherits downward and a narrower level may only tighten it: a lower spend limit,
 * or an `allow` switched off. Import (scopes-import.ts) proposes what the company
 * records already say and asks only about repositories whose product it cannot tell; each answer is remembered here.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { workspacePaths } from '../paths.ts';
import { properName } from './department-list.ts';
import { companyRecord } from './home.ts';

export const KINDS = ['department', 'product', 'project'] as const;
export type Kind = (typeof KINDS)[number];
/** `company`, or `<kind>:<id>`. */
export type Scope = string;
/**
 * The most a person may hold on the repositories in a scope, whatever GitHub grants. Keyed by `*`
 * (everyone), an authority profile, or `outside` (people whose department is not the scope's department). `none` means
 * no access at all. The lowest that applies wins.
 */
export type Cap = 'none' | 'read' | 'triage' | 'write' | 'maintain' | 'admin';
export const CAPS: readonly Cap[] = ['none', 'read', 'triage', 'write', 'maintain', 'admin'];
export const CAP_KEYS = ['*', 'outside', 'employee', 'project_owner', 'department_lead', 'company_owner', 'system_administrator', 'auditor'] as const;
export interface Policy { spendLimit?: number; allow?: Record<string, boolean>; access?: Record<string, Cap> }
export interface Unit { id: string; name: string; parent?: string; lead?: string; repos?: string[]; policy?: Policy }
export interface Answer { product: string; by: string; at: string }
export interface Tree {
  version: 1;
  company: { name?: string; policy?: Policy };
  departments: Unit[];
  products: Unit[];
  projects: Unit[];
  /** Remembered answers to "which product is this repository?", by repository full name in lower case. */
  answers: Record<string, Answer>;
  /** True when no scopes file exists and the tree is the implicit one-project workspace. */
  implicit?: boolean;
}

const PARENT: Record<Kind, Kind | 'company'> = { department: 'company', product: 'department', project: 'product' };
const ID = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const file = (root: string): string => companyRecord(root, 'scopes.json');
const listOf = (t: Tree, k: Kind): Unit[] => (k === 'department' ? t.departments : k === 'product' ? t.products : t.projects);

export const hasScopes = (root: string): boolean => existsSync(file(root));

export function tree(root: string): Tree {
  if (!hasScopes(root)) return { version: 1, company: {}, departments: [], products: [], projects: [{ id: 'workspace', name: basename(root) }], answers: {}, implicit: true };
  const t = readRecord<Partial<Tree>>(file(root), {});
  return { version: 1, company: t.company ?? {}, departments: (t.departments ?? []).map((d) => ({ ...d, name: properName(d.name ?? d.id) })), products: t.products ?? [], projects: t.projects ?? [], answers: t.answers ?? {} };
}

/** The tree to change: the implicit workspace project is not written into a new file. */
export function editable(root: string): Tree {
  const t = tree(root);
  if (t.implicit) { t.projects = []; delete t.implicit; }
  return t;
}

/** Writes the tree, refusing one that would be invalid. */
export function save(root: string, t: Tree): void {
  const problems = validate(t);
  if (problems.length) throw new Error(`refused, the scopes would be invalid: ${problems.join('; ')}`);
  const { implicit: _drop, ...rest } = t;
  writeJsonAtomic(file(root), rest);
}

export function parseScope(text: string): { kind: Kind | 'company'; id?: string } {
  if (text === 'company') return { kind: 'company' };
  const m = /^(department|product|project):(.+)$/.exec(text);
  if (!m) throw new Error(`'${text}' is not a scope: company, department:<id>, product:<id> or project:<id>`);
  return { kind: m[1] as Kind, id: m[2]! };
}

export function unitOf(t: Tree, scope: Scope): Unit | undefined {
  const p = parseScope(scope);
  return p.kind === 'company' ? undefined : listOf(t, p.kind).find((u) => u.id === p.id);
}

/** The scope and every wider one, narrowest first, ending at `company`. */
export function chain(t: Tree, scope: Scope): Scope[] {
  const out: Scope[] = [];
  let cur: Scope | undefined = scope;
  while (cur && cur !== 'company') {
    const p = parseScope(cur);
    const u = unitOf(t, cur);
    if (!u) throw new Error(`no ${cur}`);
    out.push(cur);
    const up = PARENT[p.kind as Kind];
    cur = up === 'company' || (t.implicit && !u.parent) ? 'company' : u.parent ? `${up}:${u.parent}` : undefined;
    if (out.length > 4) throw new Error(`${scope} loops`);
  }
  if (cur !== 'company') throw new Error(`${scope} is not attached to the company`);
  return [...out, 'company'];
}

const policyOf = (t: Tree, s: Scope): Policy | undefined => (s === 'company' ? t.company.policy : unitOf(t, s)?.policy);

/** The policy in force at a scope: the lowest spend limit on the way down, and an `allow` is off if any wider level turned it off. */
export function effectivePolicy(t: Tree, scope: Scope): Policy {
  const out: Policy = {};
  for (const s of chain(t, scope).reverse()) {
    const p = policyOf(t, s);
    if (!p) continue;
    if (p.spendLimit !== undefined) out.spendLimit = out.spendLimit === undefined ? p.spendLimit : Math.min(out.spendLimit, p.spendLimit);
    for (const [k, v] of Object.entries(p.allow ?? {})) out.allow = { ...out.allow, [k]: (out.allow?.[k] ?? true) && v };
    for (const [k, v] of Object.entries(p.access ?? {})) { const was = out.access?.[k]; out.access = { ...out.access, [k]: was === undefined || CAPS.indexOf(v) < CAPS.indexOf(was) ? v : was }; }
  }
  return out;
}

/** The cap a key is held to under a policy: its own and the one for everyone, the lower of the two. */
export function capOf(p: Policy, key: string): Cap | undefined {
  const own = p.access?.[key]; const all = p.access?.['*'];
  if (own === undefined) return all;
  if (all === undefined || key === '*') return own;
  return CAPS.indexOf(own) < CAPS.indexOf(all) ? own : all;
}

/** Every problem with a tree, as plain sentences; empty when it is valid. */
export function validate(t: Tree): string[] {
  const out: string[] = [];
  const repoOwner = new Map<string, string>();
  for (const k of KINDS) {
    const seen = new Set<string>();
    for (const u of listOf(t, k)) {
      if (!ID.test(u.id)) out.push(`${k} id '${u.id}' must be lower-case letters, digits, '.', '_' or '-'`);
      if (seen.has(u.id)) out.push(`${k}:${u.id} is defined twice`);
      seen.add(u.id);
      if (!u.name?.trim()) out.push(`${k}:${u.id} has no name`);
      const up = PARENT[k];
      if (up !== 'company' && !(u.parent && listOf(t, up).some((x) => x.id === u.parent))) out.push(`${k}:${u.id} must belong to an existing ${up}${u.parent ? ` (no ${up}:${u.parent})` : ''}`);
      if (up === 'company' && u.parent) out.push(`${k}:${u.id} belongs to the company and takes no parent`);
      if (u.policy?.spendLimit !== undefined && !(Number.isFinite(u.policy.spendLimit) && u.policy.spendLimit >= 0)) out.push(`${k}:${u.id} spend limit must be a number of 0 or more`);
      out.push(...accessProblems(`${k}:${u.id}`, u.policy));
      for (const r of u.repos ?? []) {
        const key = r.toLowerCase();
        if (k !== 'project') out.push(`${k}:${u.id} lists a repository; only projects do`);
        else if (repoOwner.has(key)) out.push(`${r} is in both project:${repoOwner.get(key)} and project:${u.id}`);
        else repoOwner.set(key, u.id);
      }
    }
  }
  out.push(...accessProblems('company', t.company.policy));
  if (out.length) return out;
  for (const k of KINDS) for (const u of listOf(t, k)) {
    if (!u.policy) continue;
    const scope = `${k}:${u.id}`;
    let wider: Policy;
    try { wider = effectivePolicy(t, chain(t, scope)[1]!); } catch (e) { out.push((e as Error).message); continue; }
    if (u.policy.spendLimit !== undefined && wider.spendLimit !== undefined && u.policy.spendLimit > wider.spendLimit) out.push(`${scope} spend limit ${u.policy.spendLimit} is above the ${wider.spendLimit} set above it; a narrower level may only tighten`);
    for (const [key, v] of Object.entries(u.policy.allow ?? {})) if (v && wider.allow?.[key] === false) out.push(`${scope} allows '${key}', which a wider level turned off; a narrower level may only tighten`);
    for (const [key, v] of Object.entries(u.policy.access ?? {})) {
      const above = capOf(wider, key);
      if (above !== undefined && CAPS.indexOf(v) > CAPS.indexOf(above)) out.push(`${scope} lets ${key === '*' ? 'everyone' : key} hold ${v}, above the ${above} set above it; a narrower level may only tighten`);
    }
  }
  return out;
}

function accessProblems(scope: string, p: Policy | undefined): string[] {
  return Object.entries(p?.access ?? {}).flatMap(([k, v]) => [
    ...((CAP_KEYS as readonly string[]).includes(k) ? [] : [`${scope} access names '${k}'; use *, outside or an authority profile`]),
    ...(CAPS.includes(v) ? [] : [`${scope} access for ${k} is '${v}'; use ${CAPS.join(', ')}`]),
  ]);
}

export function addUnit(root: string, kind: Kind, id: string, o: { name?: string; parent?: string; lead?: string }): Unit {
  const t = editable(root);
  const u: Unit = { id, name: o.name ?? id, ...(o.parent ? { parent: o.parent } : {}), ...(o.lead ? { lead: o.lead } : {}) };
  listOf(t, kind).push(u);
  save(root, t);
  return u;
}

/** Sets or clears a level's policy. Refused when it would loosen what a wider level set. */
export function setPolicy(root: string, scope: Scope, change: { spendLimit?: number | null; allow?: Record<string, boolean>; access?: Record<string, Cap | null> }): Policy {
  const t = editable(root);
  const cur = scope === 'company' ? t.company : unitOf(t, scope);
  if (!cur) throw new Error(`no ${scope}`);
  const p: Policy = { ...cur.policy };
  if (change.spendLimit === null) delete p.spendLimit; else if (change.spendLimit !== undefined) p.spendLimit = change.spendLimit;
  if (change.allow) p.allow = { ...p.allow, ...change.allow };
  if (change.access) {
    const next: Record<string, Cap> = { ...p.access };
    for (const [k, v] of Object.entries(change.access)) { if (v === null) delete next[k]; else next[k] = v; }
    if (Object.keys(next).length) p.access = next; else delete p.access;
  }
  cur.policy = p;
  save(root, t);
  return p;
}

/** Adds a repository to a project. */
export function addRepo(root: string, project: string, repo: string): void {
  const t = editable(root);
  const u = t.projects.find((x) => x.id === project);
  if (!u) throw new Error(`no project:${project}`);
  u.repos = [...(u.repos ?? []), repo];
  save(root, t);
}

/** The project a repository belongs to, if any. */
export const projectOf = (t: Tree, repo: string): Unit | undefined => t.projects.find((p) => (p.repos ?? []).some((r) => r.toLowerCase() === repo.toLowerCase()));

/** Remembers which product a repository is part of, so the next import does not ask again. */
export function answer(root: string, repo: string, product: string, by: string): Answer {
  if (!by.trim()) throw new Error('an answer needs the person who gives it (--as <id>)');
  const t = editable(root);
  if (!t.products.some((p) => p.id === product)) throw new Error(`no product:${product}; add it first: onecrew company scope add product ${product} --in <department>`);
  const a: Answer = { product, by, at: new Date().toISOString() };
  t.answers[repo.toLowerCase()] = a;
  save(root, t);
  return a;
}

/** `owner/name` from a GitHub remote address, or undefined. */
export function repoFromRemote(url: string): string | undefined {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/**
 * The scope chain of this workspace: its project, if a project lists its origin repository. With no scopes file it
 * is the implicit workspace project; in a real tree a repository no project lists belongs to the company alone.
 */
export function workspaceScopes(root: string): string[] {
  const t = tree(root);
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8', windowsHide: true });
  const repo = r.status === 0 ? repoFromRemote(r.stdout) : undefined;
  const p = repo ? projectOf(t, repo) : undefined;
  if (t.implicit) return ['project:workspace', 'company'];
  try { return p ? chain(t, `project:${p.id}`) : ['company']; } catch { return ['company']; }
}

/** Every scope a person can switch to: the company, then each department, product and project. */
export function scopeChoices(root: string): string[] {
  const t = tree(root);
  return ['company', ...KINDS.flatMap((k) => listOf(t, k).map((u) => `${k}:${u.id}`))];
}

const currentFile = (root: string, home?: string): string => join(workspacePaths(root, home).dir, 'scope.json');

/** The scope this person is looking at here; this workspace's own project until they switch. Per person and computer. */
export function currentScope(root: string, home?: string): string {
  const saved = readRecord<{ scope?: string } | null>(currentFile(root, home), null)?.scope;
  if (saved && scopeChoices(root).includes(saved)) return saved;
  return workspaceScopes(root)[0]!;
}

/** Switches the scope; `..` goes back to this workspace's own project. */
export function setCurrentScope(root: string, scope: string, home?: string): string {
  if (scope === '..') { writeJsonAtomic(currentFile(root, home), {}); return currentScope(root, home); }
  if (!scopeChoices(root).includes(scope)) throw new Error(`no scope '${scope}'; choose one of: ${scopeChoices(root).join(', ')}`);
  writeJsonAtomic(currentFile(root, home), { scope });
  return scope;
}

/**
 * Whether this workspace's own records belong to the current scope, and if not, the sentence that says why the views
 * are empty. Records of other workspaces reach a wider scope only through the hub (read by hub/wide.ts).
 */
export function scopeView(root: string, home?: string): { scope: string; here: boolean; note?: string } {
  const scope = currentScope(root, home);
  const mine = workspaceScopes(root);
  if (mine.includes(scope)) return { scope, here: true, ...(scope !== mine[0] ? { note: `Showing ${scope}: this workspace's records here, and other workspaces' from the company hub (onecrew scope hub).` } : {}) };
  return { scope, here: false, note: `Scope ${scope} does not include this workspace (${mine[0] === 'company' ? 'in no project yet' : mine[0]}), so there is nothing here to show. onecrew scope .. goes back.` };
}
