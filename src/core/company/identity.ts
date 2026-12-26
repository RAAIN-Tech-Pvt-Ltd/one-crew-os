/**
 * Who a workspace belongs to. A company has one business repository (the company OS) and any number of products; a
 * product's own business notes live in `<company OS>/products/<product>/`. Everything here reads local files only: the
 * company is read from the git remote, never looked up on the network.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { bizLayout, kebab, scaffoldProduct } from '../business/docs.ts';
import { dataHome, normalizeRoot } from '../paths.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { currentPerson, ownHome } from '../tenancy.ts';
import type { Person } from '../tenancy.ts';
import { COMPANION_SUFFIXES, relocatePath } from '../workspace.ts';

// ---- who owns a repository ----------------------------------------------------------------------------------------

export interface Remote {
  host: string;
  owner: string;
  repo: string;
  /** The URL as written, so a rename keeps its style (https or ssh). */
  url: string;
}

/** `https://github.com/Org/app.git`, `git@github.com:Org/app.git` and `ssh://git@github.com/Org/app` all read the same. */
export function parseRemote(url: string): Remote | null {
  const u = url.trim();
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[:/]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(u);
  return m ? { host: m[1]!, owner: m[2]!, repo: m[3]!, url: u } : null;
}

/** The `origin` URL, read from `.git/config` (no process is started). A worktree or a repository without one gives null. */
export function originUrl(dir: string): string | null {
  try {
    const cfg = readFileSync(join(dir, '.git', 'config'), 'utf8');
    const section = /\[remote "origin"\]([^[]*)/.exec(cfg);
    return section ? (/^\s*url\s*=\s*(.+?)\s*$/m.exec(section[1]!)?.[1] ?? null) : null;
  } catch {
    return null;
  }
}

export const remoteOf = (dir: string): Remote | null => {
  const url = originUrl(dir);
  return url ? parseRemote(url) : null;
};

/** Words a legal name adds that no one says: `Shop-Tech-Pvt-Ltd` is Shop. Only trailing ones are dropped. */
const LEGAL = new Set(['pvt', 'ltd', 'limited', 'private', 'inc', 'incorporated', 'llc', 'llp', 'corp', 'corporation', 'co', 'gmbh', 'tech', 'technologies', 'technology', 'labs', 'org', 'hq']);

export interface CompanyName {
  /** For people: `Shop`. */
  name: string;
  /** For folder and repository names: `shop`. */
  slug: string;
}

export function companyName(owner: string): CompanyName {
  const words = owner.split(/[^A-Za-z0-9]+/).filter(Boolean);
  while (words.length > 1 && LEGAL.has(words[words.length - 1]!.toLowerCase())) words.pop();
  return { name: words.join(' ') || owner, slug: kebab(words.join('-') || owner) };
}

/** Folder names that are a business, picture or website companion, not a product. */
const COMPANION_NAME = new RegExp(`-(?:${Object.values(COMPANION_SUFFIXES).flat().join('|')})$`, 'i');
export const looksLikeCompanion = (name: string): boolean => COMPANION_NAME.test(name);

export interface Sibling {
  name: string;
  dir: string;
  owner: string | null;
}

/** Repositories next to `root` (one level, at most 300 folders), each with the owner its `origin` names. */
export function siblingRepos(root: string): Sibling[] {
  const parent = dirname(resolve(root));
  const here = normalizeRoot(root);
  let names: string[];
  try { names = readdirSync(parent).sort().slice(0, 300); } catch { return []; }
  const out: Sibling[] = [];
  for (const name of names) {
    const dir = join(parent, name);
    if (normalizeRoot(dir) === here) continue;
    try { if (!statSync(join(dir, '.git')).isDirectory()) continue; } catch { continue; }
    out.push({ name, dir, owner: remoteOf(dir)?.owner ?? null });
  }
  return out;
}

export interface Neighbours {
  /** Same owner, and not a business, picture or website folder: candidates for "products of this company". */
  same: Sibling[];
  /** A different owner, or none: named to the person and left out. */
  other: Sibling[];
  /** Same owner and named like a companion: offered as the company OS, never as a product. */
  companions: Sibling[];
}

export function neighbours(root: string, owner: string): Neighbours {
  const n: Neighbours = { same: [], other: [], companions: [] };
  for (const s of siblingRepos(root)) {
    if (s.owner?.toLowerCase() !== owner.toLowerCase()) n.other.push(s);
    else if (looksLikeCompanion(s.name)) n.companions.push(s);
    else n.same.push(s);
  }
  return n;
}

// ---- the company record -------------------------------------------------------------------------------------------

export interface CompanyRecord {
  /** The git owner this company is known by; matched without regard to case. */
  owner: string;
  name: string;
  slug: string;
  /** The company OS repository, or null when the company has none. */
  os: string | null;
  products: { name: string; dir: string }[];
  /** What the company OS was called before, so an old reference can be explained. */
  renamed: { from: string; to: string; at: string }[];
}

interface Store { companies: CompanyRecord[] }

const storePath = (home: string): string => join(home, 'companies.json');

export function loadCompany(owner: string, home: string = dataHome()): CompanyRecord | null {
  return readRecord<Store>(storePath(home), { companies: [] }).companies.find((c) => c.owner.toLowerCase() === owner.toLowerCase()) ?? null;
}

export function saveCompany(rec: CompanyRecord, home: string = dataHome(), who: Person | null = currentPerson()): void {
  ownHome(home, who);
  const store = readRecord<Store>(storePath(home), { companies: [] });
  store.companies = [...store.companies.filter((c) => c.owner.toLowerCase() !== rec.owner.toLowerCase()), rec];
  writeJsonAtomic(storePath(home), store);
}

/** Records a product under its company, replacing an entry for the same folder. */
export function addProduct(rec: CompanyRecord, name: string, dir: string): CompanyRecord {
  const key = normalizeRoot(dir);
  return { ...rec, products: [...rec.products.filter((p) => normalizeRoot(p.dir) !== key && p.name !== name), { name, dir: resolve(dir) }] };
}

/** The name `<slug>-os` offered for a company's business repository. */
export const companyOsName = (slug: string): string => `${slug}-os`;

/**
 * The company's business repository among the folders beside the product: the saved one, else `<slug>-os` or another
 * companion-looking name of the same owner. The rest are still listed so the person can pick.
 */
export function findCompanyOs(rec: CompanyRecord | null, slug: string, near: Neighbours): { path: string | null; others: string[] } {
  if (rec?.os && existsSync(rec.os)) return { path: rec.os, others: [] };
  const business = near.companions.filter((s) => COMPANION_SUFFIXES.business.some((x) => s.name.toLowerCase().endsWith(`-${x}`)));
  const ranked = [...business].sort((a, b) => Number(b.name.toLowerCase() === companyOsName(slug)) - Number(a.name.toLowerCase() === companyOsName(slug)));
  // Only a name that starts with the company's slug is taken for it; the others are shown, not assumed.
  const mine = ranked.filter((s) => s.name.toLowerCase().startsWith(`${slug}-`));
  return { path: mine[0]?.dir ?? null, others: ranked.filter((s) => !mine.includes(s)).map((s) => s.dir) };
}

/** Makes `products/<product>/` in the company OS if it is not there, and lists it. Returns the files written. */
export function addProductToOs(osDir: string, product: string, today: Date = new Date()): string[] {
  const slug = kebab(product);
  const layout = bizLayout(osDir);
  if (existsSync(join(layout.productsDir, slug))) return [];
  mkdirSync(layout.productsDir, { recursive: true });
  // An older business repository may have no product index; without one the new product would not be listed.
  const index = join(layout.productsDir, 'README.md');
  if (!existsSync(index)) writeFileSync(index, '# Products\n\n| Product | What it is | Stage | Owner |\n| --- | --- | --- | --- |\n');
  return scaffoldProduct(layout, slug, { today });
}

// ---- renaming the company OS --------------------------------------------------------------------------------------

export interface Run {
  (cmd: string, args: string[]): { ok: boolean; out: string };
}

/** Runs a program without a shell and without a window; a failure is the answer, never an exception. */
export const realRun: Run = (cmd, args) => {
  try {
    return { ok: true, out: execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim() };
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    return { ok: false, out: (err.stderr || err.message).toString().trim() };
  }
};

export interface RenamePlan {
  from: string;
  to: string;
  /** The GitHub repository to rename, or null when only the folder can be. */
  remote: Remote | null;
  /** Why the remote is left alone, when it is. */
  remoteNote: string | null;
  /** Reasons the rename must not start. Empty means it can. */
  problems: string[];
  /** What it will do, in order, in words for the person. */
  steps: string[];
}

const VALID_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function planRename(from: string, newName: string, run: Run = realRun): RenamePlan {
  const src = resolve(from);
  const to = join(dirname(src), newName);
  const problems: string[] = [];
  if (!VALID_NAME.test(newName)) problems.push(`"${newName}" is not a usable folder name (letters, digits, dot, dash and underscore)`);
  if (!existsSync(src)) problems.push(`${src} does not exist`);
  if (existsSync(to)) problems.push(`${to} already exists`);
  const remote = existsSync(src) ? remoteOf(src) : null;
  let remoteNote: string | null = null;
  if (existsSync(join(src, '.git'))) {
    const dirty = run('git', ['-C', src, 'status', '--porcelain']);
    if (!dirty.ok) problems.push(`git could not read ${src}: ${dirty.out}`);
    else if (dirty.out) problems.push('it has changes that are not committed; commit or stash them first');
    const ahead = run('git', ['-C', src, 'rev-list', '--count', '@{u}..HEAD']);
    // No upstream is not a problem: there is nothing to be behind of.
    if (ahead.ok && Number(ahead.out) > 0) problems.push(`it has ${ahead.out} commit(s) that are not pushed; push them first`);
  }
  if (!remote) remoteNote = 'it has no GitHub remote, so only the folder is renamed';
  else if (!/github\.com$/i.test(remote.host)) remoteNote = `its remote is on ${remote.host}, not GitHub; rename it there yourself`;
  else if (!run('gh', ['--version']).ok) remoteNote = 'the GitHub CLI (gh) is not installed, so the repository on GitHub keeps its name';
  else if (!run('gh', ['auth', 'status']).ok) remoteNote = 'the GitHub CLI is not signed in (gh auth login), so the repository on GitHub keeps its name';
  const renameRemote = remote && !remoteNote;
  const steps = [
    `rename the folder ${src} to ${to}`,
    ...(renameRemote ? [`rename ${remote.owner}/${remote.repo} to ${remote.owner}/${newName} on GitHub (the old address keeps redirecting)`, 'point this clone at the new address'] : [`leave the repository on GitHub as it is: ${remoteNote}`]),
    'update every workspace and the company record on this computer that points at the old folder',
  ];
  return { from: src, to, remote: renameRemote ? remote : null, remoteNote, problems, steps };
}

export interface RenameResult {
  done: string[];
  /** Set when a step failed: what failed and how far it got. Everything done before it is listed in `done`. */
  failed: string | null;
  /** What this program cannot reach and the person must do. */
  remaining: string[];
}

/**
 * Local folder first (a rename that cannot happen, such as a folder held open on Windows, is found before anything
 * outside this computer changes), then GitHub, which is undone locally if it fails.
 */
export function executeRename(plan: RenamePlan, o: { run?: Run; home?: string; company?: CompanyRecord | null; now?: Date } = {}): RenameResult {
  const run = o.run ?? realRun;
  const home = o.home ?? dataHome();
  const done: string[] = [];
  const remaining = ['clones on other computers and in CI: point them at the new address with git remote set-url', 'documents and scripts that mention the old name'];
  if (plan.problems.length) return { done, failed: `not started: ${plan.problems.join('; ')}`, remaining: [] };
  try {
    renameSync(plan.from, plan.to);
  } catch (e) {
    return { done, failed: `could not rename the folder (is it open in another program?): ${(e as Error).message}`, remaining: [] };
  }
  done.push(`folder renamed to ${plan.to}`);
  if (plan.remote) {
    const newName = basename(plan.to);
    const r = run('gh', ['repo', 'rename', newName, '--repo', `${plan.remote.owner}/${plan.remote.repo}`, '--yes']);
    if (!r.ok) {
      try { renameSync(plan.to, plan.from); done.push('GitHub refused, so the folder was put back'); } catch (e) { done.push(`GitHub refused and the folder could not be put back: ${(e as Error).message}`); }
      return { done, failed: `GitHub did not rename the repository: ${r.out}`, remaining: [] };
    }
    done.push(`GitHub repository renamed to ${plan.remote.owner}/${newName}`);
    const url = plan.remote.url.replace(new RegExp(`${plan.remote.repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\.git)?/?$`), (_m, git: string | undefined) => `${newName}${git ?? ''}`);
    const set = run('git', ['-C', plan.to, 'remote', 'set-url', 'origin', url]);
    if (!set.ok) return { done, failed: `the repository is renamed but this clone still points at the old address: run git remote set-url origin ${url} in ${plan.to} (${set.out})`, remaining };
    done.push('this clone points at the new address');
  }
  try {
    relocatePath(plan.from, plan.to, home);
    done.push('workspaces on this computer now point at the new folder');
    const rec = o.company;
    if (rec) saveCompany({ ...rec, os: plan.to, renamed: [...rec.renamed, { from: plan.from, to: plan.to, at: (o.now ?? new Date()).toISOString() }] }, home);
    else relocateCompany(plan.from, plan.to, home);
    done.push('the company record is updated');
  } catch (e) {
    return { done, failed: `the folder is renamed but updating this computer's records failed: ${(e as Error).message}. Run onecrew init again to point a workspace at ${plan.to}`, remaining };
  }
  return { done, failed: null, remaining };
}

/** A company whose OS sat at `from` follows it to `to`, with or without a record being handed in. */
function relocateCompany(from: string, to: string, home: string): void {
  const store = readRecord<Store>(storePath(home), { companies: [] });
  let changed = false;
  for (const c of store.companies) {
    if (c.os && normalizeRoot(c.os) === normalizeRoot(from)) { c.os = resolve(to); c.renamed.push({ from: resolve(from), to: resolve(to), at: new Date().toISOString() }); changed = true; }
  }
  if (changed) writeJsonAtomic(storePath(home), store);
}
