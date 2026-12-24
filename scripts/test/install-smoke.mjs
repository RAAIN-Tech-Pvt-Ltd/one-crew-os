#!/usr/bin/env node
// Install smoke test (issues 15, 18 and 52): installs the self-contained artifact for this system the way a person
// would, with no Node.js on PATH, sets up a fresh project, runs the everyday read-only commands there, and uninstalls.
// It works on Linux and macOS; on Windows, install.ps1 has its own tests (test/installers.test.ts).
//
//   node scripts/test/install-smoke.mjs [--from <folder>] [--build]
//
// --from   a release folder with SHA256SUMS and onecrew-<version>-<os>-<cpu>.tar.gz (default: build/out)
// --build  build the npm package and this system's artifact into build/out first (downloads the official Node runtime)
//
// Everything happens in a new temporary folder, which is removed afterwards. Prints one line per step and exits 1 when
// any step failed.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The commands run in the new project after setup: each reads, and none starts or changes anything outside it. */
export const COMMANDS = [
  ['help'],
  ['status', '--json'],
  ['doctor'],
  ['scripts'],
  ['role', 'list'],
  ['inbox'],
  ['standards', 'check', '--tier', 'fast'],
  ['work', 'list'],
  ['schedule', 'list'],
  ['deliver', 'targets'],
];

export const platform = () => `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;

/**
 * Runs every step against the artifacts in `from` and returns one row per step. `version` is the release to expect;
 * `commands` replaces the list above (the tests use a fake artifact that knows only a few).
 */
export function smoke({ from, version, commands = COMMANDS, keep = false }) {
  const work = mkdtempSync(join(tmpdir(), 'onecrew-smoke-'));
  const home = join(work, 'home');
  const project = join(work, 'project');
  const bin = join(home, '.local', 'bin');
  mkdirSync(home);
  mkdirSync(project);
  // No Node.js on PATH: the artifact must bring its own. git stays, since a project is a git repository.
  const PATH = `${bin}:/usr/bin:/bin`;
  const env = { HOME: home, PATH, LANG: 'C.UTF-8', NO_COLOR: '1', GIT_CONFIG_NOSYSTEM: '1' };
  const rows = [];
  const step = (name, cmd, args, o = {}) => {
    const r = spawnSync(cmd, args, { cwd: o.cwd ?? work, encoding: 'utf8', env: { ...env, ...(o.env ?? {}) }, timeout: o.timeout ?? 120_000 });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? String(r.error.message) : ''}`;
    const problem = r.status !== 0 ? `exited ${r.status ?? 'without a code'}` : o.expect && !o.expect.test(out) ? `did not print ${o.expect}` : '';
    rows.push({ name, ok: !problem, ...(problem ? { problem, out: out.trim().split('\n').slice(0, 8).join('\n') } : {}) });
    return !problem;
  };
  try {
    const installer = join(ROOT, 'scripts', 'install', 'install.sh');
    step('node is not on PATH', 'sh', ['-c', '! command -v node']);
    if (!step('install the artifact', 'sh', [installer], { env: { ONECREW_DOWNLOAD_BASE: from } })) return rows;
    step('onecrew --version', join(bin, 'onecrew'), ['--version'], { expect: new RegExp(`^${version.replace(/\./g, '\\.')}$`, 'm') });
    execFileSync('git', ['init', '-q'], { cwd: project, env });
    writeFileSync(join(project, 'package.json'), `${JSON.stringify({ name: 'smoke', private: true, scripts: { test: 'echo ok' } }, null, 2)}\n`);
    step('onecrew setup --yes', join(bin, 'onecrew'), ['setup', '--yes'], { cwd: project, expect: /Saved\./ });
    for (const c of commands) step(`onecrew ${c.join(' ')}`, join(bin, 'onecrew'), c, { cwd: project });
    step('uninstall', 'sh', [installer, '--uninstall'], { env: { ONECREW_DOWNLOAD_BASE: from } });
    step('the command is gone after uninstall', 'sh', ['-c', `! test -e "${join(bin, 'onecrew')}"`]);
    return rows;
  } finally {
    if (!keep) rmSync(work, { recursive: true, force: true });
  }
}

function main(argv) {
  if (process.platform === 'win32') {
    console.log('install smoke runs on Linux and macOS; on Windows, test/installers.test.ts runs install.ps1');
    return 2;
  }
  const i = argv.indexOf('--from');
  const from = i >= 0 ? argv[i + 1] : join(ROOT, 'build', 'out');
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  if (argv.includes('--build')) {
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'release', 'build-packages.mjs'), '--only', 'npm'], { stdio: 'inherit' });
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'release', 'build-bundle.mjs'), '--platform', platform()], { stdio: 'inherit' });
  }
  const artifact = join(from, `onecrew-${version}-${platform()}.tar.gz`);
  if (!existsSync(artifact)) {
    console.log(`no artifact at ${artifact}; build one with --build, or pass --from <folder>`);
    return 2;
  }
  const rows = smoke({ from, version });
  for (const r of rows) console.log(`${r.ok ? 'pass' : 'FAIL'}  ${r.name}${r.ok ? '' : `: ${r.problem}\n${r.out.replace(/^/gm, '      ')}`}`);
  const failed = rows.filter((r) => !r.ok).length;
  console.log(`${rows.length - failed} passed, ${failed} failed on ${platform()}, onecrew ${version}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
