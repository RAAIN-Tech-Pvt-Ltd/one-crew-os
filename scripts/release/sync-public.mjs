#!/usr/bin/env node
// Syncs the open-source part of this repository into a checkout of the public repository, one snapshot commit per
// release. Dry run by default: it stages and checks the files and reports what would change, and touches no git state.
//
//   node scripts/release/sync-public.mjs                         dry run into build/public
//   node scripts/release/sync-public.mjs --target ../public      dry run against an existing public checkout
//   node scripts/release/sync-public.mjs --target ../public --tag vX.Y.Z --push
//
// --fresh makes the first release the only commit there: the branch is replaced, not added to. Refused once CHANGELOG.md
// holds more than one release, and when the branch moved since it was fetched.
//
// --push commits in the target, tags it and pushes to its "origin". The release workflow provides that checkout with
// a token; without one it stays a dry run. What is published is decided only by public-manifest.json. Build the web
// app first (npm run web:build): the snapshot carries it built, and a push without it is refused.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECRET_PATTERNS } from '../../src/core/secret-patterns.ts';
import { isOnlyRelease } from './prepare.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'scripts', 'release', 'public-manifest.json'), 'utf8'));

function args(argv) {
  const out = { target: join(ROOT, 'build', 'public'), push: false, tag: null, fresh: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--push') out.push = true;
    else if (a === '--fresh') out.fresh = true;
    else if (a === '--target') out.target = argv[++i];
    else if (a === '--tag') out.tag = argv[++i];
    else if (a === '--help' || a === '-h') { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 14).join('\n')); process.exit(0); }
    else throw new Error(`unknown argument: ${a}`);
  }
  if (out.fresh && !isOnlyRelease(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'))) throw new Error('--fresh is for the first release only: CHANGELOG.md does not hold exactly one');
  if (out.push && !out.tag) throw new Error('--push needs --tag');
  return out;
}

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const matches = (path, prefixes) => prefixes.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));

/** The public file set: public path -> private source path. */
export function plan(tracked, m = manifest) {
  const files = new Map();
  for (const f of tracked) if (matches(f, m.include) && !matches(f, m.exclude)) files.set(f, f);
  for (const [from, to] of Object.entries(m.map ?? {})) {
    if (!tracked.includes(from)) throw new Error(`mapped file is not tracked: ${from}`);
    files.set(to, from);
  }
  if (m.guides) for (const f of tracked) if (f.startsWith(m.guides.from) && f.endsWith('.md')) files.set(`${m.guides.to}${f.slice(m.guides.from.length)}`, f);
  return files;
}

/** What a build wrote and the snapshot carries: public path -> path under the repository. Empty when nothing is built. */
export function builtFiles(root = ROOT, m = manifest) {
  const files = new Map();
  for (const [from, to] of Object.entries(m.built ?? {})) for (const f of listTree(join(root, from))) files.set(`${to}${f}`, `${from}${f}`);
  return files;
}

/**
 * A website guide as a plain markdown file: its front matter becomes a line under the title, what the site fills in is
 * filled in, links to another guide point at the file beside it, and links to any other page point at the site.
 */
function guide(source, pub, root, m) {
  const json = (...f) => JSON.parse(readFileSync(join(root, ...f), 'utf8'));
  const { home } = json('brand.json');
  const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(source);
  const summary = /^summary: (.*)$/m.exec(front?.[1] ?? '')?.[1] ?? '';
  const free = () => `| Area | What you get |\n| --- | --- |\n${json('apps', 'onecrew-website', 'content', 'free-capabilities.json').map(([area, what]) => `| **${area}** | ${what} |`).join('\n')}\n`;
  const text = (front ? source.slice(front[0].length) : source)
    .replace('<!-- free-capabilities -->', free)
    .replaceAll('{{version}}', json('package.json').version)
    .replace(/\]\((?!https?:|mailto:|#)([^)\s#]+)(#[^)]*)?\)/g, (all, path, hash = '') => {
      if (/^[\w-]+\.html$/.test(path)) return existsSync(join(root, m.guides.from, path.replace(/\.html$/, '.md'))) ? `](${path.replace(/\.html$/, '.md')}${hash})` : `](${home}/docs/${path}${hash})`;
      if (path.startsWith('../')) return `](${home}/${path.slice(3)}${hash})`;
      throw new Error(`${pub}: a link the public repository cannot follow: ${path}`);
    });
  return `${text.trim().replace(/^(# [^\n]*\n)/, (h) => `${h}\n${summary}\n`)}\n`;
}

/** The bytes published for one file, with the version and the product's sentence filled in where the manifest says so. */
export function published(pub, src, root = ROOT, m = manifest) {
  const bytes = readFileSync(join(root, src));
  if (m.guides && src.startsWith(m.guides.from)) return Buffer.from(guide(bytes.toString('utf8'), pub, root, m));
  if (!(m.filled ?? []).includes(pub)) return bytes;
  const json = (f) => JSON.parse(readFileSync(join(root, f), 'utf8'));
  const text = bytes.toString('utf8').replaceAll('{{version}}', json('package.json').version).replaceAll('{{sentence}}', json('brand.json').sentence);
  const left = /\{\{[^}]*\}\}/.exec(text);
  if (left) throw new Error(`${pub}: nothing fills ${left[0]}`);
  return Buffer.from(text);
}

/** Problems that must stop a sync. Returns a list of messages; empty means safe. */
export function check(files, read, m = manifest) {
  const problems = [];
  const mapped = new Set(Object.keys(m.map ?? {}));
  const guide = (src) => Boolean(m.guides) && src.startsWith(m.guides.from) && src.endsWith('.md');
  for (const [pub, src] of files) if (matches(src, m.exclude) && !mapped.has(src) && !guide(src)) problems.push(`excluded path would be published: ${src} as ${pub}`);
  for (const r of m.required ?? []) if (!files.has(r)) problems.push(`required file missing: ${r}`);
  for (const rule of m.forbiddenContent ?? []) {
    const re = new RegExp(rule.pattern);
    for (const [pub, src] of files) {
      if (!rule.in.some((p) => pub.startsWith(p))) continue;
      const text = read(src);
      if (text !== null && re.test(text)) problems.push(`${pub}: ${rule.why} (/${rule.pattern}/)`);
    }
  }
  return problems;
}

/** Shapes that are a key wherever they stand; `password: x` alone is how code reads. Tests make theirs up in words no real key holds. */
const KEYS = SECRET_PATTERNS.filter(([, what]) => what !== 'a credential assignment').map(([re, what]) => [new RegExp(re.source, 'g'), what]);
const MADE_UP = /abcdef|secret-value/;

/** The files that hold something shaped like a key, by public path and kind; the text itself is never repeated. */
export function secretsIn(files, read) {
  const found = [];
  for (const [pub, src] of files) {
    const text = read(pub, src);
    if (text === null) continue;
    for (const [re, what] of KEYS) if ([...text.matchAll(re)].some(([hit]) => !MADE_UP.test(hit))) found.push(`${pub}: holds what looks like ${what}`);
  }
  return found;
}

function readText(src) {
  const buf = readFileSync(join(ROOT, src));
  return buf.includes(0) ? null : buf.toString('utf8');
}

function listTree(dir, base = dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    if (e === '.git') continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) listTree(p, base, out); else out.push(relative(base, p).split('\\').join('/'));
  }
  return out;
}

function main() {
  const opt = args(process.argv.slice(2));
  const tracked = git(ROOT, 'ls-files', '-z').split('\0').filter(Boolean);
  const files = plan(tracked);
  const problems = check(files, readText);
  const built = builtFiles();
  if (!built.has('web-app/index.html')) {
    if (opt.push) problems.push('the web app is not built: run npm run web:build');
    else console.warn('the web app is not built, so this snapshot is without it (npm run web:build)');
  }
  for (const [pub, src] of built) files.set(pub, src);
  if (!problems.length) problems.push(...secretsIn(files, (pub, src) => { const bytes = published(pub, src); return bytes.includes(0) ? null : bytes.toString('utf8'); }));
  if (problems.length) {
    console.error(`refusing to sync, ${problems.length} problem(s):\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }

  const before = new Map(listTree(opt.target).map((f) => [f, readFileSync(join(opt.target, f))]));
  const added = [], changed = [], removed = [...before.keys()].filter((f) => !files.has(f));
  for (const [pub, src] of files) {
    if (!before.has(pub)) added.push(pub);
    else if (!before.get(pub).equals(published(pub, src))) changed.push(pub);
  }

  mkdirSync(opt.target, { recursive: true });
  for (const f of removed) rmSync(join(opt.target, f));
  for (const [pub, src] of files) {
    mkdirSync(dirname(join(opt.target, pub)), { recursive: true });
    const to = join(opt.target, pub);
    const bytes = published(pub, src);
    // Copied as it is, so a script stays executable; only a file that is filled in is written.
    if (bytes.equals(readFileSync(join(ROOT, src)))) cpSync(join(ROOT, src), to);
    else writeFileSync(to, bytes);
  }

  const source = git(ROOT, 'rev-parse', '--short', 'HEAD');
  console.log(`public repo ${manifest.publicRepo}: ${files.size} files from ${source} into ${opt.target}`);
  console.log(`  ${added.length} added, ${changed.length} changed, ${removed.length} removed`);
  for (const [label, list] of [['+', added], ['~', changed], ['-', removed]]) for (const f of list.slice(0, 50)) console.log(`  ${label} ${f}`);

  if (!opt.push) { console.log('dry run: nothing committed or pushed (add --push with --tag to publish)'); return; }
  if (!existsSync(join(opt.target, '.git'))) throw new Error(`--push needs a git checkout at ${opt.target}`);
  const branch = manifest.publicBranch ?? 'main';
  const replaced = opt.fresh ? git(opt.target, 'ls-remote', '--heads', 'origin', branch).split(/\s/)[0] : '';
  if (replaced) {
    if (replaced !== git(opt.target, 'rev-parse', 'HEAD')) throw new Error(`${branch} moved on ${manifest.publicRepo} since it was fetched; run this again`);
    git(opt.target, 'update-ref', '-d', 'HEAD');
  }
  git(opt.target, 'add', '-A');
  const dirty = git(opt.target, 'status', '--porcelain');
  if (dirty) git(opt.target, 'commit', '-q', '-m', `release: ${opt.tag}`, '-m', `Synced from the private repository at ${source}.`);
  else console.log('no file changes; tagging the existing snapshot');
  git(opt.target, 'tag', '-a', opt.tag, '-m', opt.tag);
  git(opt.target, 'push', ...(replaced ? [`--force-with-lease=refs/heads/${branch}:${replaced}`] : []), 'origin', `HEAD:refs/heads/${branch}`, opt.tag);
  console.log(`pushed ${opt.tag} to ${manifest.publicRepo}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
