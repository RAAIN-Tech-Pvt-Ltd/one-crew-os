/**
 * What each folder of a repository is, by what is in it and not by what it is called: a deployable app, a shared
 * package, a supporting project that never ships, tooling that acts on the repository, tests, or infrastructure.
 * Every verdict carries the evidence it came from, so a person can see why and correct it. Nothing is moved or renamed.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type Kind = 'app' | 'package' | 'supporting' | 'tooling' | 'tests' | 'infra' | 'docs' | 'source' | 'unknown';

export interface Verdict { path: string; kind: Kind; evidence: string[] }

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'target', 'vendor', '__pycache__', 'venv']);
/** Folders that only group others: their children are classified, not the folder. */
const GROUPS = new Set(['apps', 'packages', 'libs', 'services', 'studio', 'tools', 'examples', 'modules', 'closed']);
const MANIFESTS = ['package.json', 'pyproject.toml', 'setup.py', 'go.mod', 'Cargo.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'pubspec.yaml', 'Gemfile', 'composer.json', 'mix.exs'];
const DEPLOY = ['Dockerfile', 'vercel.json', 'netlify.toml', 'fly.toml', 'wrangler.toml', 'wrangler.json', 'serverless.yml', 'app.yaml', 'Procfile', 'render.yaml', 'railway.json', 'firebase.json'];
const INFRA = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml', 'nginx.conf', 'Caddyfile', 'Chart.yaml', 'main.tf', 'kustomization.yaml'];
const RUNNERS = ['jest.config.js', 'jest.config.ts', 'jest.config.mjs', 'vitest.config.ts', 'vitest.config.js', 'playwright.config.ts', 'playwright.config.js', 'cypress.config.ts', 'cypress.config.js', 'pytest.ini', 'conftest.py'];
const SCRIPT = /\.(mjs|cjs|sh|ps1|bat|py|rb)$/;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|^test_.*\.py$/;
const CODE = /\.([cm]?[jt]sx?|py|go|rs|java|kt|swift|dart|rb|php|cs)$/;

const isDir = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } };
const list = (p: string): string[] => { try { return readdirSync(p); } catch { return []; } };
const readJson = (p: string): Record<string, unknown> => { try { return JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>; } catch { return {}; } };

/** Folders to classify: the top level, and the children of a grouping folder. Dot folders and build output are skipped. */
function candidates(root: string): string[] {
  const out: string[] = [];
  for (const name of list(root).sort()) {
    if (name.startsWith('.') || SKIP.has(name) || !isDir(join(root, name))) continue;
    if (GROUPS.has(name)) {
      const kids = list(join(root, name)).filter((k) => !k.startsWith('.') && !SKIP.has(k) && isDir(join(root, name, k))).sort();
      if (kids.length) { for (const k of kids) out.push(`${name}/${k}`); continue; }
    }
    out.push(name);
  }
  return out;
}

/** Whether the root product's own code refers to the folder, which makes it something the product depends on at runtime. */
function referencedByRoot(root: string, rel: string, rootSources: string[]): string | null {
  const name = rel.split('/').pop()!;
  const needle = new RegExp(`(from|import|require)[^\\n]*['"/@]${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"/]`);
  for (const file of rootSources) {
    if (file.startsWith(`${rel}/`)) continue;
    try { if (needle.test(readFileSync(join(root, file), 'utf8'))) return file; } catch { /* unreadable */ }
  }
  return null;
}

function codeFiles(root: string, rel: string, depth = 3, out: string[] = []): string[] {
  for (const name of list(join(root, rel))) {
    if (name.startsWith('.') || SKIP.has(name)) continue;
    const p = `${rel}/${name}`;
    if (isDir(join(root, p))) { if (depth > 0) codeFiles(root, p, depth - 1, out); } else if (CODE.test(name)) out.push(p);
  }
  return out;
}

export function classifyFolder(root: string, rel: string, ctx: { rootScripts: string; rootSources: string[] }): Verdict {
  const dir = join(root, rel);
  const names = new Set(list(dir));
  const ev: string[] = [];
  const has = (xs: string[]) => xs.filter((x) => names.has(x));
  const manifest = has(MANIFESTS);
  const deploy = has(DEPLOY);
  const infra = has(INFRA);
  const runners = has(RUNNERS);
  const files = [...names].filter((n) => !isDir(join(dir, n)));
  const code = codeFiles(root, rel);
  const testFiles = code.filter((f) => TEST_FILE.test(f.split('/').pop()!));
  const base = rel.split('/').pop()!.toLowerCase();

  if (runners.length || (code.length > 0 && testFiles.length / code.length >= 0.6)) {
    if (runners.length) ev.push(`test runner config: ${runners.join(', ')}`);
    if (testFiles.length) ev.push(`${testFiles.length} of ${code.length} code files are tests`);
    return { path: rel, kind: 'tests', evidence: ev };
  }
  if (manifest.length === 0 && (infra.length || deploy.includes('Dockerfile')) && code.length === 0) {
    return { path: rel, kind: 'infra', evidence: [`${[...infra, ...deploy].join(', ')} and no application code or project manifest`] };
  }
  if (manifest.length) {
    const pkg = manifest.includes('package.json') ? readJson(join(dir, 'package.json')) : {};
    const scripts = (pkg.scripts ?? {}) as Record<string, string>;
    const buildable = Boolean(scripts.build || scripts.start || scripts.dev);
    if (deploy.length) {
      ev.push(`its own project (${manifest.join(', ')}) with deploy config: ${deploy.join(', ')}`);
      if (buildable) ev.push(`scripts: ${['build', 'start', 'dev'].filter((s) => scripts[s]).join(', ')}`);
      return { path: rel, kind: 'app', evidence: ev };
    }
    const user = referencedByRoot(root, rel, ctx.rootSources);
    if (user) return { path: rel, kind: 'package', evidence: [`its own project (${manifest.join(', ')}) with no deploy config`, `the root product's code refers to it (${user})`] };
    if (pkg.main || pkg.exports || pkg.types) return { path: rel, kind: 'package', evidence: [`its own project exposing main/exports/types, no deploy config`] };
    return { path: rel, kind: 'supporting', evidence: [`its own project (${manifest.join(', ')}), no deploy config, and nothing in the root product's code refers to it`] };
  }
  const scripts = files.filter((f) => SCRIPT.test(f));
  if (scripts.length && (ctx.rootScripts.includes(`${rel}/`) || ctx.rootScripts.includes(`${rel}\\`))) {
    return { path: rel, kind: 'tooling', evidence: [`${scripts.length} script file(s) and no project manifest`, `the root package.json scripts run files in ${rel}/`] };
  }
  if (infra.length || deploy.length) return { path: rel, kind: 'infra', evidence: [`${[...infra, ...deploy].join(', ')}`] };
  if (code.length === 0) {
    const docs = files.filter((f) => /\.(md|mdx|rst|txt)$/i.test(f));
    if (docs.length || /^docs?$/.test(base)) return { path: rel, kind: 'docs', evidence: [`${docs.length} document file(s) and no code`] };
    return { path: rel, kind: 'unknown', evidence: ['no project manifest, code, config or documents to go by'] };
  }
  if (scripts.length && code.length === scripts.length) return { path: rel, kind: 'tooling', evidence: [`only script files (${scripts.length}) and no project manifest; nothing in the root package.json scripts names ${rel}/`] };
  return { path: rel, kind: 'source', evidence: [`${code.length} code file(s) and no project manifest of its own: part of the root project`] };
}

export function classifyRepository(rootDir: string): Verdict[] {
  const root = resolve(rootDir);
  const rootScripts = JSON.stringify(((readJson(join(root, 'package.json')).scripts ?? {}) as Record<string, string>));
  const rootSources = ['src', 'lib', 'app'].filter((d) => isDir(join(root, d))).flatMap((d) => codeFiles(root, d));
  return candidates(root).map((rel) => classifyFolder(root, rel, { rootScripts, rootSources }));
}

export const KINDS: Record<Kind, string> = {
  app: 'ships or deploys on its own',
  package: 'shared code the product uses',
  supporting: 'supports the product and never ships',
  tooling: 'scripts that act on the repository',
  tests: 'tests',
  infra: 'infrastructure config',
  docs: 'documents',
  source: 'the root product\'s own code',
  unknown: 'not enough to tell',
};

/** Where a new piece of work of this kind goes: the grouping folder the repository already uses for it, else a plain suggestion. */
export function recommendPlace(verdicts: Verdict[], kind: Kind, name: string): { path: string; why: string } {
  const group = (k: Kind): string | undefined => verdicts.filter((v) => v.kind === k && v.path.includes('/')).map((v) => v.path.split('/')[0]!)[0];
  const fallback: Partial<Record<Kind, string>> = { app: 'apps', package: 'packages', supporting: 'studio', tooling: 'tools', tests: 'tests', infra: 'infra', docs: 'docs' };
  const used = group(kind);
  if (kind === 'source') return { path: 'src', why: 'it is part of the root product, so it lives in its code folder' };
  if (used) return { path: `${used}/${name}`, why: `this repository already keeps ${KINDS[kind]} under ${used}/` };
  const plain = verdicts.find((v) => v.kind === kind && !v.path.includes('/'));
  if (plain) return { path: `${plain.path}/${name}`, why: `${plain.path}/ already holds ${KINDS[kind]}` };
  const f = fallback[kind];
  return f ? { path: `${f}/${name}`, why: `no folder here holds ${KINDS[kind]} yet; ${f}/ is the common name for it (a suggestion: use the one this repository already uses, if any)` } : { path: name, why: 'no convention to follow' };
}
