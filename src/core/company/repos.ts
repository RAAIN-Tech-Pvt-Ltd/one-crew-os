/**
 * The logical repository registry: which GitHub repositories serve which department or project, under whatever names the
 * company already uses. No naming convention is assumed or enforced. A link stores GitHub's numeric repository id, so a
 * rename changes the displayed name and nothing else. Discovery only reads; connecting or creating needs an explicit
 * confirmation, and the default is to show what would change.
 */
import { spawnSync } from 'node:child_process';
import { readJson, writeJsonAtomic } from '../state.ts';
import { join } from 'node:path';

export type RepoRole = 'source' | 'documentation' | 'restricted' | 'unknown';
export interface RepoInfo { id: number; fullName: string; private: boolean; archived?: boolean; description?: string; topics?: string[]; readme?: string; teams?: string[] }
export interface RepoSource {
  list(org: string): RepoInfo[];
  /** The organization's teams and the repositories each can reach (full names). */
  teams?(org: string): { slug: string; repos: string[] }[];
  /** The README's text, or undefined when there is none. Untrusted: it only feeds the role guess. */
  readme?(fullName: string): string | undefined;
  /** Creates a repository in the organization. */
  create?(org: string, name: string, o: { private: boolean; description?: string }): RepoInfo;
}
const README_KEEP = 4000;

/** A guess from what the repository says about itself, shown as a guess and never applied without a person. */
export function guessRole(r: RepoInfo): { role: RepoRole; because: string } {
  const text = `${r.fullName} ${r.description ?? ''} ${(r.topics ?? []).join(' ')} ${(r.readme ?? '').slice(0, 2000)}`.toLowerCase();
  if (/\b(confidential|restricted|hr records|payroll|legal hold)\b/.test(text)) return { role: 'restricted', because: 'it describes itself as restricted or confidential' };
  if (/\b(docs?|documentation|handbook|policies|wiki|knowledge)\b/.test(text) && !/\b(package\.json|src\/|npm|pip install|go build)\b/.test(text)) return { role: 'documentation', because: 'it is about documents and shows no build or install steps' };
  if (/\b(package\.json|src\/|npm |pip install|go build|cargo|gradle|docker|build|api|service|app)\b/.test(text)) return { role: 'source', because: 'it shows build, install or source folders' };
  return { role: 'unknown', because: 'nothing in its description or README says what it is for' };
}

const gh = (args: string[]): { ok: boolean; out: string; err: string } => {
  const r = spawnSync('gh', args, { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout ?? '', err: (r.stderr || r.stdout || '').trim().slice(0, 200) };
};

export const ghSource: RepoSource = {
  list(org) {
    const r = gh(['api', '--paginate', `orgs/${org}/repos?per_page=100`, '--jq', '.[] | {id, fullName: .full_name, private, archived, description, topics}']);
    if (!r.ok) throw new Error(`could not list ${org}: ${r.err}`);
    return r.out.split('\n').filter(Boolean).map((l) => JSON.parse(l) as RepoInfo);
  },
  teams(org) {
    const t = gh(['api', '--paginate', `orgs/${org}/teams?per_page=100`, '--jq', '.[].slug']);
    if (!t.ok) throw new Error(`could not list the teams of ${org}: ${t.err}`);
    return t.out.split('\n').filter(Boolean).map((slug) => {
      const r = gh(['api', '--paginate', `orgs/${org}/teams/${slug}/repos?per_page=100`, '--jq', '.[].full_name']);
      return { slug, repos: r.ok ? r.out.split('\n').filter(Boolean) : [] };
    });
  },
  readme(fullName) {
    const r = gh(['api', `repos/${fullName}/readme`, '-H', 'Accept: application/vnd.github.raw']);
    return r.ok ? r.out : undefined;
  },
  create(org, name, o) {
    const args = ['api', '-X', 'POST', `orgs/${org}/repos`, '-f', `name=${name}`, '-F', `private=${o.private}`];
    if (o.description) args.push('-f', `description=${o.description}`);
    const r = gh([...args, '--jq', '{id, fullName: .full_name, private, archived, description, topics}']);
    if (!r.ok) throw new Error(`could not create ${org}/${name}: ${r.err}`);
    return JSON.parse(r.out) as RepoInfo;
  },
};

export interface Link { unit: string; repoId: number; role: RepoRole; confirmedBy: string; at: string }
interface State { version: 1; org?: string; discoveredAt?: string; repos: RepoInfo[]; links: Link[] }
const file = (root: string): string => join(root, '.onecrew', 'company', 'repositories.json');
const read = (root: string): State => readJson<State>(file(root), { version: 1, repos: [], links: [] });

export const inventory = (root: string): RepoInfo[] => read(root).repos;
export const links = (root: string): Link[] => read(root).links;

/**
 * Reads the organization's repositories into the inventory, with the teams that reach each one and the start of each
 * README (to make the role guess better) unless `quick`. Links are untouched. Returns what changed since the last read.
 */
export function discover(root: string, org: string, source: RepoSource = ghSource, o: { quick?: boolean } = {}): { added: string[]; renamed: string[]; gone: string[]; total: number; readmes: number; teams: number } {
  const s = read(root);
  const found = source.list(org);
  let readmes = 0; let teams = 0;
  if (!o.quick && source.teams) {
    const byRepo = new Map<string, string[]>();
    for (const t of source.teams(org)) { teams++; for (const r of t.repos) byRepo.set(r.toLowerCase(), [...(byRepo.get(r.toLowerCase()) ?? []), t.slug]); }
    for (const r of found) { const ts = byRepo.get(r.fullName.toLowerCase()); if (ts) r.teams = ts.sort(); }
  }
  if (!o.quick && source.readme) {
    for (const r of found) {
      if (r.archived) continue;
      const text = source.readme(r.fullName);
      if (text) { r.readme = text.slice(0, README_KEEP); readmes++; }
    }
  }
  const before = new Map(s.repos.map((r) => [r.id, r.fullName]));
  const now = new Map(found.map((r) => [r.id, r.fullName]));
  const added = found.filter((r) => !before.has(r.id)).map((r) => r.fullName);
  const renamed = found.filter((r) => before.has(r.id) && before.get(r.id) !== r.fullName).map((r) => `${before.get(r.id)} -> ${r.fullName}`);
  const gone = s.repos.filter((r) => !now.has(r.id)).map((r) => r.fullName);
  writeJsonAtomic(file(root), { ...s, org, discoveredAt: new Date().toISOString(), repos: found });
  return { added, renamed, gone, total: found.length, readmes, teams };
}

export interface CreatePlan { org: string; name: string; private: boolean; description?: string; unit?: string; warning?: string }

/** What creating would do. Writes nothing and calls nothing. */
export function planCreate(root: string, org: string, name: string, o: { public?: boolean; description?: string; unit?: string } = {}): CreatePlan {
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(name)) throw new Error(`'${name}' is not a repository name: letters, digits, '.', '_' or '-'`);
  if (o.unit && !/^(department|product|project):[A-Za-z0-9._-]+$/.test(o.unit)) throw new Error(`'${o.unit}' is not department:<name>, product:<name> or project:<name>`);
  const s = read(root);
  if (s.repos.some((r) => r.fullName.toLowerCase() === `${org}/${name}`.toLowerCase())) throw new Error(`${org}/${name} is already in the inventory`);
  return { org, name, private: !o.public, ...(o.description ? { description: o.description } : {}), ...(o.unit ? { unit: o.unit } : {}), ...(o.public ? { warning: 'it will be public: anyone can read it' } : {}) };
}

/** Creates the repository the plan describes, adds it to the inventory, and links it when the plan names a unit. */
export function create(root: string, plan: CreatePlan, confirmedBy: string, source: RepoSource = ghSource): RepoInfo {
  if (!confirmedBy.trim()) throw new Error('creating needs a person who confirms it');
  if (!source.create) throw new Error('this source cannot create repositories');
  const repo = source.create(plan.org, plan.name, { private: plan.private, ...(plan.description ? { description: plan.description } : {}) });
  const s = read(root);
  writeJsonAtomic(file(root), { ...s, org: s.org ?? plan.org, repos: [...s.repos.filter((r) => r.id !== repo.id), repo] });
  if (plan.unit) connect(root, planConnect(root, String(repo.id), plan.unit, 'source'), confirmedBy);
  return repo;
}

const lookup = (s: State, ref: string): RepoInfo => {
  const r = s.repos.find((x) => String(x.id) === ref || x.fullName.toLowerCase() === ref.toLowerCase());
  if (!r) throw new Error(`no repository '${ref}' in the inventory; run: onecrew company repos discover --org <org>`);
  return r;
};

export interface ConnectPlan { repo: RepoInfo; unit: string; role: RepoRole; guess: { role: RepoRole; because: string }; existing?: Link; warning?: string }

/** What connecting would do. Writes nothing. */
export function planConnect(root: string, ref: string, unit: string, role?: RepoRole): ConnectPlan {
  const s = read(root);
  const repo = lookup(s, ref);
  if (!/^(department|product|project):[A-Za-z0-9._-]+$/.test(unit)) throw new Error(`'${unit}' is not department:<name>, product:<name> or project:<name>`);
  const guess = guessRole(repo);
  const existing = s.links.find((l) => l.unit === unit && l.repoId === repo.id);
  const chosen = role ?? guess.role;
  return { repo, unit, role: chosen, guess, ...(existing ? { existing } : {}), ...(repo.archived ? { warning: 'the repository is archived' } : {}), };
}

/** Writes the link. Needs the confirming person; the plan must be the one that was shown. */
export function connect(root: string, plan: ConnectPlan, confirmedBy: string): Link {
  if (!confirmedBy.trim()) throw new Error('connecting needs a person who confirms it');
  const s = read(root);
  if (s.links.some((l) => l.unit === plan.unit && l.repoId === plan.repo.id)) throw new Error(`${plan.repo.fullName} is already linked to ${plan.unit}`);
  const link: Link = { unit: plan.unit, repoId: plan.repo.id, role: plan.role, confirmedBy, at: new Date().toISOString() };
  writeJsonAtomic(file(root), { ...s, links: [...s.links, link] });
  return link;
}

/** The repositories of a unit under their current names. */
export function reposOf(root: string, unit: string): { fullName: string; role: RepoRole; id: number }[] {
  const s = read(root);
  return s.links.filter((l) => l.unit === unit).map((l) => ({ id: l.repoId, role: l.role, fullName: s.repos.find((r) => r.id === l.repoId)?.fullName ?? `(repository ${l.repoId} no longer found)` }));
}
