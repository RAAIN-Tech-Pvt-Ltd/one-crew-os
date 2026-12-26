import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { runnerFile } from './contract.ts';
import type { Platform } from './contract.ts';
import { platformOf } from './contract.ts';
import { discoverScripts, pickStartScript } from './scripts.ts';
import { DEPLOYMENT, hasManifest, isDatabaseFolder, underDeployment } from './stacks.ts';
import { dataHome, normalizeRoot, workspacePaths } from './paths.ts';
import { withLock } from './lock.ts';
import { readRecord, writeJsonAtomic, updateJson } from './state.ts';
import { currentPerson, ownHome } from './tenancy.ts';
import type { Person } from './tenancy.ts';

/**
 * A founder's workspace is the code repository (the root) plus optional companions:
 *   business  product, market, pricing, finance, fundraising, pilots, evidence, decisions (markdown knowledge base)
 *   visuals   brand kit, icons, product videos and other digital assets (usually a rendering project)
 *   website   the public product site
 * Companions are sibling repositories by default (`<name>-business`, `<name>-visuals`, `<name>-website`) or folders
 * inside the root (the single-repository layout), plain or grouped under `apps/` - this does not depend on which.
 */
export type CompanionRole = 'business' | 'visuals' | 'website';

export const COMPANION_ROLES: CompanionRole[] = ['business', 'visuals', 'website'];

/** Names tried after `<prefix>-`. The first is the default for new workspaces. */
export const COMPANION_SUFFIXES: Record<CompanionRole, string[]> = {
  business: ['business', 'os', 'internal', 'company', 'hq', 'strategy'],
  visuals: ['visuals', 'brand', 'assets', 'media'],
  // Not `web`: product repositories often have a `<name>-web` project of their own.
  website: ['website', 'site', 'www'],
};

export interface ProjectInfo {
  /** Short name used in commands, e.g. `web`. */
  name: string;
  dirName: string;
  dir: string;
  /** How it is run: the dev-run contract, or its own scripts (package.json, VS Code tasks, Makefile, script files). */
  kind: 'dev-run' | 'scripts';
  /** dev-run: the launcher script; scripts: the project folder. */
  runner: string;
  /** scripts: the script that `start` runs, when one is recognisable (dev, start, serve, ...). */
  startScript?: string;
  /** scripts: a start command given in the settings; it wins over startScript. */
  command?: string;
  /** Keys that refresh a running project (Flutter: r / R). */
  reload?: { reload: string; full: string };
  /** A solution of several programs: starting it starts these projects, each of which also runs on its own. */
  members?: string[];
  /** The solution a program belongs to. */
  group?: string;
}

export interface ExtraProject {
  name: string;
  dir: string;
  kind: 'scripts';
  startScript?: string;
  /** A registered project's own start command, run through the shell in `dir`. Set by `onecrew projects add`. */
  command?: string;
}

export interface Config {
  /** What `start`, `restart` and `rebuild` take when no project is named. */
  defaultProjects?: string[];
  /** Started by `onecrew up`, and automatically when the console opens (unless autoStartOnOpen is false). */
  autoStart?: string[];
  autoStartOnOpen?: boolean;
  /** Options passed to a project whenever it is auto-started, e.g. mobile: ["-Flavor", "qa"]. */
  startOptions?: Record<string, string[]>;
  checkCommand?: string;
  projectPrefix?: string;
  reloadKeys?: Record<string, { reload: string; full: string }>;
  autoDash?: boolean;
  graceMs?: number;
  /** Absolute paths of the companions; null means "this workspace has none". */
  companions?: Partial<Record<CompanionRole, string | null>>;
  /** Names you chose, by the name onecrew would give the project. Everything shows and takes the chosen name. */
  projectNames?: Record<string, string>;
  /** Runnable projects outside the root's dev-run contract, e.g. the visuals repository. */
  extraProjects?: ExtraProject[];
  /** Which agent this workspace uses (claude, gemini or codex) and how it signs in. Never a key: none is stored. */
  agent?: { provider: string; auth: 'cli' | 'apikey' | 'later' };
  /** Whether a project is run or only used by others, where the person was asked. */
  projectRoles?: Record<string, 'app' | 'library'>;
  /** Days after which a business document's "Last reviewed" date counts as stale. */
  staleDays?: number;
  /** The company this workspace's product belongs to: the git owner it was set up under, and the names made from it. */
  company?: { owner: string; name: string; slug: string };
  /** This repository's product, as named in the company OS (`products/<product>/`). */
  product?: string;
}

export const CONFIG_KEYS = ['defaultProjects', 'autoStart', 'autoStartOnOpen', 'checkCommand', 'projectPrefix', 'autoDash', 'graceMs', 'staleDays', 'agent'] as const;

const SKIP_DIRS = new Set(['node_modules', '.git', '.dev', '.onecrew']);
/** Folders inside a group that hold copies, output or samples rather than projects. */
const NOT_PROJECTS = new Set([...SKIP_DIRS, 'test', 'tests', '__tests__', 'fixtures', 'examples', 'samples', 'dist', 'build', 'out', 'target', 'vendor', 'coverage', 'templates']);
/**
 * Folders that hold how things are shipped (DEPLOYMENT: infra/, deploy/, k8s/ ...) are not projects, and neither is
 * anything inside one: a compose file or Dockerfile there describes a server, not something a person works on. Such a
 * folder is a project only with a runner or scripts of its own.
 */
/** `services/billing/api` is three folders down; deeper than that is not looked for. */
const GROUP_DEPTH = 3;
const GROUP_FOLDERS = 400;

const subFolders = (dir: string): string[] => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.') && !NOT_PROJECTS.has(d.name)).map((d) => d.name).sort();
  } catch {
    return [];
  }
};

/** Direct child directories that carry a dev-run script, plus configured extra projects. */
export function discoverProjects(root: string, config: Config = {}, plat: Platform = platformOf()): ProjectInfo[] {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }
  const found: { dirName: string; dir: string; runner: string }[] = [];
  for (const dirName of entries.sort()) {
    if (SKIP_DIRS.has(dirName) || dirName.startsWith('.')) continue;
    const dir = join(root, dirName);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const runner = runnerFile(dir, plat);
    if (runner) found.push({ dirName, dir, runner });
  }
  const prefix = config.projectPrefix ?? commonPrefix(found.map((f) => f.dirName));
  const projects: ProjectInfo[] = found.map((f) => {
    const name = prefix && f.dirName.startsWith(prefix) && f.dirName.length > prefix.length ? f.dirName.slice(prefix.length) : f.dirName;
    const info: ProjectInfo = { name, dirName: f.dirName, dir: f.dir, kind: 'dev-run', runner: f.runner };
    const configured = config.reloadKeys?.[name];
    if (configured) info.reload = configured;
    else if (existsSync(join(f.dir, 'pubspec.yaml'))) info.reload = { reload: 'r', full: 'R' };
    return info;
  });
  const taken = (n: string) => projects.some((p) => p.name === n);
  const add = (name: string, dir: string, extraKeys?: { reload?: { reload: string; full: string } }, command?: string, registered = false) => {
    const found = discoverScripts(dir);
    const database = isDatabaseFolder(dir);
    // A database project is one even when nothing here runs its server: it is listed, and says how it is started.
    if ((!found.length && !command && !database) || taken(name)) return;
    if (!command && !registered && dir !== root && shippingOnly(dir, root, found.every((s) => s.source === 'standard'), database)) return;
    const programs = command ? [] : found.filter((s) => s.source === 'standard' && s.service && /^dotnet-run-/.test(s.name));
    const start = programs.length > 1 ? null : pickStartScript(found);
    const info: ProjectInfo = {
      name, dirName: basename(dir), dir, kind: 'scripts', runner: dir,
      ...(start ? { startScript: start.name } : {}), ...(command ? { command } : {}),
    };
    const reload = config.reloadKeys?.[name] ?? extraKeys?.reload ?? (existsSync(join(dir, 'pubspec.yaml')) ? { reload: 'r', full: 'R' } : undefined);
    if (reload) info.reload = reload;
    projects.push(info);
    // A solution with several programs (two web APIs, say) is a group: each program is a project of its own, and
    // starting the solution starts them all.
    if (programs.length > 1) {
      info.members = [];
      for (const program of programs) {
        const at = join(dir, dirname(program.from));
        const member = [`${name}-${program.name.slice('dotnet-run-'.length)}`].find((n) => !taken(n));
        if (!member) continue;
        projects.push({ name: member, dirName: basename(at), dir: at, kind: 'scripts', runner: at, startScript: 'dotnet-run', group: name });
        info.members.push(member);
      }
    }
  };
  // Other folders that carry their own scripts are projects too: any repository works without a dev-run contract.
  const withRunner = new Set(found.map((f) => f.dirName));
  for (const dirName of entries.sort()) {
    if (SKIP_DIRS.has(dirName) || dirName.startsWith('.') || withRunner.has(dirName)) continue;
    const dir = join(root, dirName);
    try { if (!statSync(dir).isDirectory()) continue; } catch { continue; }
    const name = prefix && dirName.startsWith(prefix) && dirName.length > prefix.length ? dirName.slice(prefix.length) : dirName;
    add(name, dir);
  }
  // Projects grouped in folders (apps/web, services/billing/api), in a repository only: a folder that is not itself a
  // project is looked into. Nothing is walked outside a repository, where it could be a home or temp folder.
  if (existsSync(join(root, '.git'))) {
    let budget = GROUP_FOLDERS;
    const used = new Set(projects.map((p) => p.dir));
    const into = (dir: string, parents: string[]): void => {
      for (const child of subFolders(dir)) {
        if (budget-- <= 0) return;
        const at = join(dir, child);
        // A repository of its own is its own workspace.
        if (existsSync(join(at, '.git'))) continue;
        const own = parents.length ? (runnerFile(at, plat) ? 'runner' : discoverScripts(at).length || isDatabaseFolder(at) ? 'scripts' : null) : null;
        if (own) {
          const name = [child, `${parents.at(-1)}-${child}`, [...parents, child].join('-')].find((n) => !taken(n)) ?? [...parents, child].join('-');
          if (own === 'scripts') add(name, at);
          else if (!taken(name)) projects.push({ name, dirName: child, dir: at, kind: 'dev-run', runner: runnerFile(at, plat) as string });
        } else if (parents.length + 1 < GROUP_DEPTH && !used.has(at)) into(at, [...parents, child]);
      }
    };
    into(root, []);
  }
  for (const extra of config.extraProjects ?? []) {
    // A companion with scripts that is already listed as a project is not listed twice.
    if (!extra.command && projects.some((p) => resolve(p.dir) === resolve(extra.dir))) continue;
    add(extra.name, extra.dir, undefined, extra.command, true);
  }
  // The workspace root itself (release scripts, VS Code tasks, a Makefile) is a project named `repo`.
  add('repo', root);
  const renamed = (n: string) => config.projectNames?.[n] ?? n;
  for (const p of projects) {
    if (p.members) p.members = p.members.map(renamed);
    if (p.group) p.group = renamed(p.group);
    const chosen = config.projectNames?.[p.name];
    if (!chosen) continue;
    p.name = chosen;
    const keys = config.reloadKeys?.[chosen];
    if (keys) p.reload = keys;
  }
  return projects;
}

/**
 * A folder that only says how something is shipped: its only commands are standard ones (a compose file, say) and it
 * holds no program of its own. That is never a project inside a deployment folder or nested in a group (a self-hosted
 * bundle under scripts/, an Android build container under infra/); a compose stack of its own at the top still is.
 */
function shippingOnly(dir: string, root: string, onlyStandard: boolean, database: boolean): boolean {
  if (!onlyStandard || database || hasManifest(dir)) return false;
  const depth = relative(root, dir).split(/[\\/]/).filter(Boolean).length;
  return underDeployment(dir, root) || DEPLOYMENT.has(basename(dir).toLowerCase()) || depth > 1;
}

/** `shop-` for shop-web and shop-backend. Only whole `-`-terminated segments, only with 2+ names. */
export function commonPrefix(names: string[]): string {
  if (names.length < 2) return '';
  let prefix = names[0] ?? '';
  for (const n of names) {
    while (prefix && !n.startsWith(prefix)) prefix = prefix.slice(0, -1);
  }
  const cut = prefix.lastIndexOf('-');
  return cut >= 0 ? prefix.slice(0, cut + 1) : '';
}

export function npmScripts(dir: string): Record<string, string> {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    return pkg.scripts ?? {};
  } catch {
    return {};
  }
}

// ---- companions ---------------------------------------------------------------------------------------------------

/** `my-app` → [`my-app`, `my`]: the repository name, then each shorter dash-separated prefix. */
export function namePrefixes(name: string): string[] {
  const parts = name.split('-').filter(Boolean);
  const out: string[] = [];
  for (let i = parts.length; i >= 1; i--) out.push(parts.slice(0, i).join('-'));
  return out;
}

export interface CompanionGuess {
  role: CompanionRole;
  path: string | null;
  how: string;
}

/** Where an in-repo companion folder is tried, root-first: plain `<suffix>/`, then grouped under `apps/<suffix>/`. */
const IN_REPO_PREFIXES = ['', 'apps/'];

/**
 * Finds a companion without being told: a sibling `<prefix>-<suffix>` repository (my-app → my-app-internal),
 * else a `<suffix>/` folder inside the root, plain or grouped under `apps/`, else one grouped or nested elsewhere in
 * the root - a repository's own layout choice, not a structure this depends on.
 */
export function guessCompanion(root: string, role: CompanionRole): CompanionGuess {
  const abs = resolve(root);
  const parent = dirname(abs);
  const name = basename(abs);
  for (const prefix of namePrefixes(name)) {
    for (const suffix of COMPANION_SUFFIXES[role]) {
      const candidate = join(parent, `${prefix}-${suffix}`);
      if (candidate !== abs && isDir(candidate)) return { role, path: candidate, how: `sibling repository ${prefix}-${suffix}` };
    }
  }
  for (const inRepoPrefix of IN_REPO_PREFIXES) {
    for (const suffix of COMPANION_SUFFIXES[role]) {
      const inside = join(abs, inRepoPrefix, suffix);
      if (isDir(inside)) return { role, path: inside, how: `folder ${inRepoPrefix}${suffix}/ in this repository` };
    }
  }
  const nested = findNested(abs, role);
  if (nested) return { role, path: nested, how: `folder ${relative(abs, nested).replaceAll('\\', '/')}/ in this repository` };
  return { role, path: null, how: 'not found' };
}

/** Folders that group whole projects, so a `<anything>-<suffix>` folder in one is taken for a companion. */
const PROJECT_GROUPS = new Set(['apps', 'studio', 'packages', 'projects']);

/**
 * The shallowest folder, a few levels down, that is plainly the companion: `<prefix>-<suffix>` anywhere, or `<suffix>`
 * or `<anything>-<suffix>` in a group of projects. A bare `assets` or `business` deeper in is source code, not this.
 */
function findNested(root: string, role: CompanionRole): string | null {
  const suffixes = COMPANION_SUFFIXES[role];
  const named = namePrefixes(basename(root)).flatMap((p) => suffixes.map((s) => `${p}-${s}`));
  let level = [root];
  let budget = GROUP_FOLDERS;
  for (let depth = 1; depth <= GROUP_DEPTH && level.length; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      const group = PROJECT_GROUPS.has(basename(dir));
      for (const child of subFolders(dir)) {
        if (budget-- <= 0) return null;
        const at = join(dir, child);
        if (named.includes(child) || (group && suffixes.some((s) => child === s || child.endsWith(`-${s}`)))) return at;
        next.push(at);
      }
    }
    level = next;
  }
  return null;
}

/**
 * Folders beside the repository that have a companion's kind of name under another prefix, such as `parent-internal`
 * beside `shop`. They may belong to something else, so they are offered to a person and never recorded unasked.
 */
export function nearbyCompanions(root: string, role: CompanionRole): string[] {
  const abs = resolve(root);
  const parent = dirname(abs);
  return COMPANION_SUFFIXES[role].flatMap((suffix) => subFolders(parent).filter((n) => n.endsWith(`-${suffix}`)).map((n) => join(parent, n))).filter((p) => p !== abs);
}

/** Where the public website keeps its documentation pages, wherever the website itself is. */
export const websitePages = (root: string): string => join(guessCompanion(root, 'website').path ?? join(root, 'website'), 'content', 'docs');

/** Where a companion would be created by default. */
export function defaultCompanionPath(root: string, role: CompanionRole, singleRepo: boolean, dirName?: string): string {
  const abs = resolve(root);
  if (singleRepo) return join(abs, dirName ?? COMPANION_SUFFIXES[role][0] ?? role);
  return join(dirname(abs), dirName ?? `${basename(abs)}-${COMPANION_SUFFIXES[role][0]}`);
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// ---- workspace registry -------------------------------------------------------------------------------------------

interface Registry {
  /** owner: the OS user id that registered it. Windows accounts have no such id. */
  workspaces: { root: string; companions: string[]; owner?: number }[];
}

/** The registry entries `who` may see: their own. */
function visible(reg: Registry, who: Person | null): Registry['workspaces'] {
  return reg.workspaces.filter((w) => !who || w.owner === who.uid);
}

/** The roots of the workspaces `who` registered in `home`. Another account's entries are never listed. */
export function workspacesOf(home: string = dataHome(), who: Person | null = currentPerson()): string[] {
  return visible(readRecord<Registry>(registryPath(home), { workspaces: [] }), who).map((w) => w.root);
}

function registryPath(home: string = dataHome()): string {
  return join(home, 'workspaces.json');
}

export function registerWorkspace(root: string, companions: string[], home: string = dataHome(), who: Person | null = currentPerson()): void {
  ownHome(home, who);
  withLock(`${registryPath(home)}.lock`, () => {
    const reg = readRecord<Registry>(registryPath(home), { workspaces: [] });
    const key = normalizeRoot(root);
    // Another account's entry for the same folder stays theirs; this person's replaces only their own.
    reg.workspaces = reg.workspaces.filter((w) => normalizeRoot(w.root) !== key || (who !== null && w.owner !== undefined && w.owner !== who.uid));
    reg.workspaces.push({ root: resolve(root), companions: companions.map((c) => resolve(c)), ...(who ? { owner: who.uid } : {}) });
    writeJsonAtomic(registryPath(home), reg);
  });
}

/**
 * The registered workspace whose root or companion contains `dir`: the closest one wins, and at the same distance a
 * workspace's own root beats another workspace's companion, so a sibling repository set up on its own is never shown
 * as the workspace that lists it as a companion.
 */
export function registeredWorkspaceFor(dir: string, home: string = dataHome(), who: Person | null = currentPerson()): string | null {
  return registeredMatch(dir, home, who)?.root ?? null;
}

function registeredMatch(dir: string, home: string, who: Person | null = currentPerson()): { root: string; at: string; companion: boolean } | null {
  const reg: Registry = { workspaces: visible(readRecord<Registry>(registryPath(home), { workspaces: [] }), who) };
  const target = normalizeRoot(dir);
  const sep = process.platform === 'win32' ? '\\' : '/';
  let best: { root: string; at: string; companion: boolean; len: number } | null = null;
  for (const w of reg.workspaces) {
    for (const [i, p] of [w.root, ...w.companions].entries()) {
      const n = normalizeRoot(p);
      if (target !== n && !target.startsWith(n + sep)) continue;
      const companion = i > 0;
      if (!best || n.length > best.len || (n.length === best.len && best.companion && !companion)) {
        best = { root: w.root, at: p, companion, len: n.length };
      }
    }
  }
  return best && { root: best.root, at: best.at, companion: best.companion };
}

/**
 * A folder moved from `from` to `to`: every registered workspace (this person's) that is, or lists as a companion, that
 * folder or one inside it follows, and so do the saved companion and project paths of each workspace.
 */
export function relocatePath(from: string, to: string, home: string = dataHome(), who: Person | null = currentPerson()): void {
  ownHome(home, who);
  withLock(`${registryPath(home)}.lock`, () => {
    const old = normalizeRoot(from);
    const sep = process.platform === 'win32' ? '\\' : '/';
    const move = (p: string): string => {
      const n = normalizeRoot(p);
      return n === old || n.startsWith(old + sep) ? join(resolve(to), resolve(p).slice(resolve(from).length)) : p;
    };
    const reg = readRecord<Registry>(registryPath(home), { workspaces: [] });
    for (const w of reg.workspaces) {
      if (who && w.owner !== who.uid) continue;
      const root = move(w.root);
      const configPath = workspacePaths(w.root, home).config;
      const cfg = existsSync(configPath) ? loadConfig(configPath) : null;
      if (cfg) {
        if (cfg.companions) cfg.companions = Object.fromEntries(Object.entries(cfg.companions).map(([k, v]) => [k, v ? move(v) : v]));
        if (cfg.extraProjects) cfg.extraProjects = cfg.extraProjects.map((e) => ({ ...e, dir: move(e.dir) }));
        // A workspace whose own root moved is a new workspace id: its settings go with it.
        writeJsonAtomic(root === w.root ? configPath : workspacePaths(root, home).config, cfg);
      }
      w.root = root;
      w.companions = w.companions.map(move);
    }
    writeJsonAtomic(registryPath(home), reg);
  });
}

/** True when `root` was set up: registered by init or setup, or carrying its own .onecrew folder or saved config. */
export function isSetUp(root: string, home: string = dataHome()): boolean {
  return registeredWorkspaceFor(root, home) !== null || existsSync(join(root, '.onecrew')) || existsSync(workspacePaths(root, home).config);
}

/** The top of the repository `dir` is in, or null. */
function repositoryOf(dir: string): string | null {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return at;
    if (dirname(at) === at) return null;
  }
}

/**
 * A registered workspace containing `from`; else the repository it is in, whether or not it has projects yet (every
 * folder of a monorepo gives the same answer, and a new repository is its own workspace, not a folder above it); else,
 * outside any repository, the nearest ancestor with at least one project.
 */
export function findWorkspaceRoot(from: string, plat: Platform = platformOf()): string | null {
  const registered = registeredMatch(from, dataHome());
  const repository = repositoryOf(from);
  // A repository with its own setup is its own workspace, even inside a folder another workspace lists as a companion.
  if (registered?.companion && repository && existsSync(join(repository, '.onecrew')) && normalizeRoot(repository).length >= normalizeRoot(registered.at).length) return repository;
  if (registered) return registered.root;
  if (repository) return repository;
  let dir = resolve(from);
  const temp = resolve(tmpdir()).toLowerCase();
  for (;;) {
    // The temporary folder is nobody's workspace, and looking inside it can take minutes.
    if (dir.toLowerCase() === temp) return null;
    // A folder above counts only when it is a project itself: one that just holds others is not what a new folder in it belongs to.
    const found = discoverProjects(dir, {}, plat);
    if (dir === resolve(from) ? found.length : found.some((p) => p.dir === dir)) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The workspace's settings. A file that cannot be read stops here, because the next change would write over what is in it. */
export const loadConfig = (path: string): Config => readRecord<Config>(path, {});

/** Changes the workspace's settings while no other command can: `change` returns the new settings, or changes the ones it is given. */
export const updateConfig = (path: string, change: (c: Config) => Config | void): Config => updateJson<Config>(path, {}, change);
