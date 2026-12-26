#!/usr/bin/env node
// Builds the open-source engine into the npm package. It never publishes: the release workflow
// does that, and only when the repository variable PUBLISH_PACKAGES is "true".
//
//   node scripts/release/build-packages.mjs                 build the package if npm is installed
//   node scripts/release/build-packages.mjs --tag vX.Y.Z  also fail unless the tag matches the version
//   node scripts/release/build-packages.mjs --only npm      npm (repeatable)
//
// Output: build/out/ (an npm .tgz). The package carries the compiled JavaScript and still needs Node.js 24 or newer
// on the machine; self-contained binaries are planned.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUILD = join(ROOT, 'build');
const OUT = join(BUILD, 'out');
const PKG = join(ROOT, 'packaging');

export const NAMES = { npm: '@raaintech/onecrewos-cli', command: 'onecrew' };

function args(argv) {
  const out = { tag: null, only: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--tag') out.tag = argv[++i];
    else if (argv[i] === '--only') out.only.push(argv[++i]);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return out;
}

// On Windows npm is a .cmd file, which Node will not start by itself; its script beside node.exe is run instead.
const NPM_CLI = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const program = (cmd, a) => (cmd === 'npm' && existsSync(NPM_CLI) ? [process.execPath, [NPM_CLI, ...a]] : [cmd, a]);
const run = (cmd, a, cwd) => execFileSync(...program(cmd, a), { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
const has = (cmd, a = ['--version']) => { try { execFileSync(...program(cmd, a), { stdio: 'ignore' }); return true; } catch { return false; } };

/** The release version, checked against the engine's VERSION constant and, when given, the tag. */
export function version(tag) {
  const v = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  const engine = /export const VERSION = '([^']+)'/.exec(readFileSync(join(ROOT, 'src', 'core', 'daemon', 'supervisor.ts'), 'utf8'))?.[1];
  if (engine !== v) throw new Error(`package.json version ${v} differs from src/core/daemon/supervisor.ts VERSION ${engine}`);
  if (tag && tag.replace(/^v/, '') !== v) throw new Error(`tag ${tag} does not match version ${v}`);
  return v;
}

/** The published manifest: the product's version and optional packages, so an update by version always finds its package. */
export function npmManifest() {
  const { version: v, optionalDependencies } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const { name, ...rest } = JSON.parse(readFileSync(join(PKG, 'npm', 'package.json'), 'utf8'));
  return { name, version: v, ...rest, optionalDependencies };
}

/** What the engine reads at run time and tsc does not copy, relative to src/. The web app is built on its own. */
export const dataFiles = () => readdirSync(join(ROOT, 'src'), { recursive: true }).map((f) => String(f).replaceAll('\\', '/'))
  .filter((f) => !f.endsWith('.ts') && !f.startsWith('web/app/') && statSync(join(ROOT, 'src', f)).isFile());

/** Compiled engine: build/engine/{dist,bin/onecrew.js,LICENSE,NOTICE}. Shared by every package. */
function compile() {
  rmSync(join(BUILD, 'js'), { recursive: true, force: true });
  run(process.execPath, [join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(ROOT, 'scripts', 'release', 'tsconfig.release.json')], ROOT);
  // The engine spawns four of its own files by URL. Node refuses TypeScript under node_modules, so point them at .js.
  const spawned = ['core/daemon/client.js', 'core/daemon/supervisor.js', 'core/storage/bridge.js', 'web/hosted-api.js'];
  for (const f of spawned) {
    const p = join(BUILD, 'js', f);
    const before = readFileSync(p, 'utf8');
    const after = before.replace(/new URL\('(\.\.?\/[\w/-]+)\.ts', import\.meta\.url\)/g, "new URL('$1.js', import.meta.url)");
    if (after === before) throw new Error(`expected a spawned .ts URL in ${f}; the engine changed, update build-packages.mjs`);
    writeFileSync(p, after);
  }
  const left = grepTsUrls(join(BUILD, 'js'));
  if (left.length) throw new Error(`.ts URLs left in compiled output: ${left.join(', ')}`);

  const engine = join(BUILD, 'engine');
  rmSync(engine, { recursive: true, force: true });
  mkdirSync(join(engine, 'bin'), { recursive: true });
  cpSync(join(BUILD, 'js'), join(engine, 'dist'), { recursive: true });
  for (const file of dataFiles()) cpSync(join(ROOT, 'src', file), join(engine, 'dist', file));
  writeFileSync(join(engine, 'package.json'), '{ "type": "module" }\n');
  cpSync(join(PKG, 'npm', 'onecrew.js'), join(engine, 'bin', 'onecrew.js'));
  for (const f of ['LICENSE', 'NOTICE', 'brand.json', 'brand-icon.png', 'brand-icon-192.png', 'brand-icon-512.png']) cpSync(join(ROOT, f), join(engine, f));
  // The web application, built from src/web/app; the server looks for it in web-app/ beside dist/.
  run('npm', ['run', 'web:build'], ROOT);
  cpSync(join(BUILD, 'web-app'), join(engine, 'web-app'), { recursive: true });
  return engine;
}

function grepTsUrls(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) grepTsUrls(p, out);
    else if (/new URL\('[^']+\.ts'/.test(readFileSync(p, 'utf8'))) out.push(p);
  }
  return out;
}

function npm(engine) {
  const dir = join(BUILD, 'npm');
  rmSync(dir, { recursive: true, force: true });
  cpSync(engine, dir, { recursive: true });
  rmSync(join(dir, 'package.json'));
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(npmManifest(), null, 2)}\n`);
  cpSync(join(PKG, 'npm', 'README.md'), join(dir, 'README.md'));
  const file = run('npm', ['pack', '--silent', '--pack-destination', OUT], dir).trim().split('\n').pop();
  return join(OUT, file);
}

function main() {
  const opt = args(process.argv.slice(2));
  const v = version(opt.tag);
  const want = (k) => opt.only.length === 0 || opt.only.includes(k);
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const engine = compile();
  const built = [], skipped = [];
  const step = (k, tool, fn) => {
    if (!want(k)) return;
    if (!has(tool)) { if (opt.only.includes(k)) throw new Error(`${tool} is not installed`); skipped.push(`${k} (${tool} not installed)`); return; }
    built.push(...[fn(engine, v)].flat());
  };
  step('npm', 'npm', npm);
  console.log(`version ${v}; built:\n  ${built.map((f) => f.replace(ROOT + '/', '')).join('\n  ') || 'nothing'}`);
  if (skipped.length) console.log(`skipped: ${skipped.join(', ')}`);
  if (!existsSync(OUT) || built.length === 0) process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
