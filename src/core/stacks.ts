/**
 * What kind of folder this is, beyond a package.json: a .NET solution and the programs in it, a database project made
 * of SQL files, and a folder that only says how something is shipped. Everything is read from files; nothing is run.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';

/** Folders that hold how things are shipped, not something a person works on. */
export const DEPLOYMENT = new Set(['deploy', 'deployment', 'deployments', 'infra', 'infrastructure', 'ops', 'k8s', 'kubernetes', 'helm', 'charts', 'terraform', 'ansible', 'pulumi']);

/** Folders never looked into for project files: dependencies, build output, version control. */
const NEVER = new Set(['node_modules', '.git', 'bin', 'obj', 'dist', 'build', 'out', 'target', '.dart_tool', '.venv', 'venv', '__pycache__', 'Pods']);

/** Files that make a folder a project of some language or framework. */
const MANIFESTS = /^(package\.json|deno\.jsonc?|Cargo\.toml|go\.mod|pyproject\.toml|setup\.py|requirements\.txt|manage\.py|pubspec\.yaml|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|composer\.json|Gemfile|mix\.exs|Package\.swift|CMakeLists\.txt|meson\.build|.*\.(sln|slnx|csproj|fsproj|vbproj|gemspec))$/i;

const list = (dir: string): string[] => {
  try { return readdirSync(dir).sort(); } catch { return []; }
};
const isDir = (p: string): boolean => {
  try { return statSync(p).isDirectory(); } catch { return false; }
};
const read = (file: string): string => {
  try { return readFileSync(file, 'utf8'); } catch { return ''; }
};

export function hasManifest(dir: string): boolean {
  return list(dir).some((f) => MANIFESTS.test(f));
}

/** Files below `dir`, at most `depth` folders down, skipping dependencies and build output. Bounded by `limit`. */
export function filesBelow(dir: string, depth: number, limit = 2000): string[] {
  const out: string[] = [];
  const walk = (d: string, left: number): void => {
    for (const name of list(d)) {
      if (out.length >= limit) return;
      if (name.startsWith('.') || NEVER.has(name)) continue;
      const full = join(d, name);
      if (isDir(full)) { if (left > 0) walk(full, left - 1); } else out.push(full);
    }
  };
  walk(dir, depth);
  return out;
}

// ---- .NET ---------------------------------------------------------------------------------------------------------

export type DotnetKind = 'web' | 'program' | 'test' | 'library';
export interface DotnetApp {
  /** The project file, relative to the folder that was read, with `/` separators. */
  file: string;
  /** A short name made of the project's path: erp/Api becomes erp-api, a project at the top its file name. */
  slug: string;
  kind: DotnetKind;
}

const PROJECT_FILE = /\.(csproj|fsproj|vbproj)$/i;

export function dotnetKindOf(text: string, file: string): DotnetKind {
  if (/<IsTestProject>\s*true\s*</i.test(text) || /Include="Microsoft\.NET\.Test\.Sdk"/i.test(text) || /(^|[.\\/])tests?([.\\/]|$)|\.Tests?\.[cfv]sproj$/i.test(file)) return 'test';
  if (/Sdk="Microsoft\.NET\.Sdk\.(Web|Worker|BlazorWebAssembly)"/i.test(text) || /<Sdk\s+Name="Microsoft\.NET\.Sdk\.(Web|Worker)"/i.test(text)) return 'web';
  if (/<OutputType>\s*(Win)?Exe\s*<\/OutputType>/i.test(text)) return 'program';
  return 'library';
}

/**
 * The .NET projects of a folder: its own project file, or, for a solution, every project below it. A folder with no
 * solution and no project file of its own has none, so a folder of unrelated tools is not read as one solution.
 */
export function dotnetApps(dir: string): DotnetApp[] {
  const top = list(dir);
  const own = top.filter((f) => PROJECT_FILE.test(f));
  const solution = top.some((f) => /\.(sln|slnx)$/i.test(f));
  if (!own.length && !solution) return [];
  const files = own.length && !solution ? own.map((f) => join(dir, f)) : filesBelow(dir, 4).filter((f) => PROJECT_FILE.test(f));
  const apps = files.map((full): DotnetApp => {
    const file = relative(dir, full).split(sep).join('/');
    const folder = dirname(file);
    const slug = (folder === '.' ? basename(file).replace(PROJECT_FILE, '') : folder).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return { file, slug, kind: dotnetKindOf(read(full), file) };
  });
  // Two projects in one folder would share a slug; the file name tells them apart.
  for (const a of apps) if (apps.filter((b) => b.slug === a.slug).length > 1) a.slug = `${a.slug}-${basename(a.file).replace(PROJECT_FILE, '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return apps;
}

/** The programs a person starts: web apps and workers first, then console programs (migrations, tools). */
export const dotnetRunnable = (apps: DotnetApp[]): DotnetApp[] => apps.filter((a) => a.kind === 'web' || a.kind === 'program');

// ---- databases ----------------------------------------------------------------------------------------------------

const DB_NAME = /(^|[-_.])(db|database|databases|sql|schema|schemas|migrations?)$/i;
/** Files of migration tools that keep their SQL beside a config of their own. */
const DB_TOOL = /^(flyway\.(conf|toml)|liquibase\.properties|sqitch\.plan|atlas\.hcl|dbmate\.env|alembic\.ini)$/i;

/**
 * A database project: SQL files (tables, routines, a migration chain) with no program of another language around
 * them. Named like one with SQL in it, or mostly SQL, or a migration tool's own config.
 */
export function isDatabaseFolder(dir: string): boolean {
  if (hasManifest(dir)) return false;
  if (list(dir).some((f) => DB_TOOL.test(f))) return true;
  const below = filesBelow(dir, 4);
  // A folder that holds programs of their own (src/ with a backend in it) is a group of projects, not a database.
  if (below.some((f) => MANIFESTS.test(basename(f)))) return false;
  const files = below.filter((f) => !/\.(md|txt|json|ya?ml|png|svg)$/i.test(f) && !/(^|[\\/])(readme|license|claude|agents)[^\\/]*$/i.test(f));
  const sql = files.filter((f) => /\.sql$/i.test(f)).length;
  if (!sql) return false;
  return DB_NAME.test(basename(dir)) || sql * 2 >= files.length;
}

/** Images of database servers. */
const DB_IMAGE = /^(?:[\w.-]+\/)*(postgres|postgis|pgvector|timescaledb|mysql|mariadb|mongo|mssql|sql-?server|cockroach|clickhouse-server|cassandra|neo4j|surrealdb)\b[^\s]*/i;
const COMPOSE_FILE = /^(docker-)?compose(\.[\w-]+)?\.ya?ml$/i;
/** Compose files for shipping, building or monitoring rather than for running locally. */
const NOT_LOCAL = /(prod|production|release|build|ci|aws|azure|gcp|observability|monitoring|test)/i;

export interface ComposeService { name: string; image: string; build: boolean }

/** The services of a compose file, read line by line: names, images and whether they are built here. */
export function composeServices(text: string): ComposeService[] {
  const out: ComposeService[] = [];
  let inServices = false;
  let indent = -1;
  let current: ComposeService | null = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const lead = raw.length - raw.trimStart().length;
    if (lead === 0) { inServices = /^services:\s*$/.test(raw); indent = -1; current = null; continue; }
    if (!inServices) continue;
    if (indent < 0) indent = lead;
    const key = /^\s*([\w.-]+):\s*(.*)$/.exec(raw);
    if (lead === indent && key?.[1]) { current = { name: key[1], image: '', build: false }; out.push(current); continue; }
    if (!current || lead <= indent || !key) continue;
    if (key[1] === 'image' && !current.image) current.image = (key[2] ?? '').replace(/["']/g, '').trim();
    if (key[1] === 'build') current.build = true;
  }
  return out;
}

export interface DatabaseService { file: string; service: string; image: string }

/** The repository a folder belongs to: the nearest folder above with .git, or the folder itself. */
export function repositoryOf(dir: string): string {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return d;
    if (dirname(d) === d) return dir;
  }
}

/**
 * The compose service that runs a database project's server, from the repository it is in. A local file (dev, local)
 * wins over a plain one, and files for shipping or monitoring are not used. Null when no compose file runs one.
 */
export function databaseService(dir: string): DatabaseService | null {
  const root = repositoryOf(dir);
  const files = [...filesBelow(dir, 2), ...filesBelow(root, 3)].filter((f) => COMPOSE_FILE.test(basename(f)) && !NOT_LOCAL.test(basename(f)));
  // Beside a program (the backend that uses the database) beats a bundle that only ships released images.
  const score = (f: string): number => (/(dev|local)/i.test(basename(f)) ? 4 : 0) + (dirname(f) === dir ? 3 : 0) + (hasManifest(dirname(f)) ? 2 : 0)
    + (dirname(f) === root ? 1 : 0) - relative(root, f).split(/[\\/]/).length * 0.01;
  for (const file of [...new Set(files)].sort((a, b) => score(b) - score(a) || a.localeCompare(b))) {
    const hit = composeServices(read(file)).find((s) => DB_IMAGE.test(s.image));
    if (hit) return { file, service: hit.name, image: hit.image };
  }
  return null;
}

// ---- shipping folders ---------------------------------------------------------------------------------------------

/** Whether a folder sits in a deployment folder (infra/, deploy/, k8s/ ...) between the workspace root and itself. */
export function underDeployment(dir: string, root: string): boolean {
  const parts = relative(root, dir).split(/[\\/]/).filter(Boolean);
  return parts.some((p) => DEPLOYMENT.has(p.toLowerCase()));
}
