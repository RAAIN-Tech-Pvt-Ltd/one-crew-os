#!/usr/bin/env node
// Install smoke test (issues 15, 18 and 52): installs the self-contained artifact for this system the way a person
// would, with no Node.js on PATH, sets up a fresh project, runs the everyday read-only commands there, and uninstalls.
// It works on Linux, macOS and Windows, with the installer of each.
//
//   node scripts/test/install-smoke.mjs [--from <folder>] [--build] [--published]
//
// --from   a release folder with SHA256SUMS and onecrewos-cli-<version>-<os>-<cpu>.tar.gz (default: build/out)
// --published  the one-line install as people run it: the script and the newest release from the public repository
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
  ['policy', 'list'],
];

export const platform = () => `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;

const win = process.platform === 'win32';
const INSTALL = join(ROOT, 'scripts', 'install');
// What a computer behind a company's proxy needs to reach GitHub; only the published install downloads anything.
const PROXY = ['HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'CURL_CA_BUNDLE', 'SSL_CERT_FILE'];
const PUBLIC = 'https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main';
// No Node.js on PATH: the artifact must bring its own. git stays, since a project is a git repository.
const posix = (home, scripts) => {
  const bin = join(home, '.local', 'bin'), command = join(bin, 'onecrew'), installer = join(scripts, 'install.sh');
  return {
    command, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: 'C.UTF-8', NO_COLOR: '1', GIT_CONFIG_NOSYSTEM: '1' },
    run: (args) => [command, args], noNode: ['sh', ['-c', '! command -v node']],
    install: ['sh', [installer]], uninstall: ['sh', [installer, '--uninstall']], uninstallEnv: {},
  };
};
const windows = (home, scripts) => {
  const system = join(process.env.SystemRoot, 'System32'), local = join(home, 'AppData', 'Local'), bin = join(local, 'OneCrew', 'bundle', 'bin'), command = join(bin, 'onecrew.cmd');
  const git = dirname(execFileSync('where.exe', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0]);
  const keep = Object.fromEntries(['SystemRoot', 'SystemDrive', 'ComSpec', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'TEMP', 'TMP', 'ProgramFiles', 'ProgramData'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));
  const powershell = [join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(scripts, 'install.ps1')]];
  return {
    command, env: { ...keep, USERPROFILE: home, LOCALAPPDATA: local, APPDATA: join(home, 'AppData', 'Roaming'), PATH: [bin, system, process.env.SystemRoot, git].join(';'), NO_COLOR: '1' },
    run: (args) => ['cmd.exe', ['/d', '/c', command, ...args]], noNode: ['cmd.exe', ['/d', '/c', 'where node >nul 2>nul && exit 1 || exit 0']],
    install: powershell, uninstall: powershell, uninstallEnv: { ONECREW_UNINSTALL: '1' },
  };
};

/**
 * Runs every step against the artifacts in `from` and returns one row per step. `version` is the release to expect;
 * `commands` replaces the list above (the tests use a fake artifact that knows only a few). `scripts` holds the install
 * scripts, and with no `from` they fetch the newest release themselves.
 */
export function smoke({ from, version, commands = COMMANDS, scripts = INSTALL, keep = false }) {
  const work = mkdtempSync(join(tmpdir(), 'onecrew-smoke-'));
  const home = join(work, 'home');
  const project = join(work, 'project');
  const s = win ? windows(home, scripts) : posix(home, scripts), { env } = s;
  const source = from ? { ONECREW_DOWNLOAD_BASE: from } : { ONECREW_BUNDLE: '1', ...Object.fromEntries(PROXY.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))) };
  mkdirSync(home);
  mkdirSync(project);
  const rows = [];
  const step = (name, cmd, args, o = {}) => {
    const r = spawnSync(cmd, args, { cwd: o.cwd ?? work, encoding: 'utf8', env: { ...env, ...(o.env ?? {}) }, timeout: o.timeout ?? 120_000 });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? String(r.error.message) : ''}`;
    const problem = r.status !== 0 ? `exited ${r.status ?? 'without a code'}` : o.expect && !o.expect.test(out) ? `did not print ${o.expect}` : '';
    rows.push({ name, ok: !problem, ...(problem ? { problem, out: out.trim().split('\n').slice(0, 8).join('\n') } : {}) });
    return !problem;
  };
  try {
    const crew = (args, o) => step(`onecrew ${args.join(' ')}`, ...s.run(args), o);
    step('node is not on PATH', ...s.noNode);
    if (!step('install the artifact', ...s.install, { env: source, timeout: 300_000 })) return rows;
    crew(['--version'], { expect: new RegExp(`^${version.replace(/\./g, '\\.')}$`, 'm') });
    execFileSync('git', ['init', '-q'], { cwd: project, env });
    writeFileSync(join(project, 'package.json'), `${JSON.stringify({ name: 'smoke', private: true, scripts: { test: 'echo ok' } }, null, 2)}\n`);
    crew(['setup', '--yes'], { cwd: project, expect: /Saved\./ });
    for (const c of commands) crew(c, { cwd: project });
    // A program that runs holds its files on Windows.
    if (win) crew(['down'], { cwd: project });
    step('uninstall', ...s.uninstall, { env: { ...source, ...s.uninstallEnv } });
    const gone = !existsSync(s.command);
    rows.push({ name: 'the command is gone after uninstall', ok: gone, ...(gone ? {} : { problem: `${s.command} is still there`, out: '' }) });
    return rows;
  } finally {
    if (!keep) rmSync(work, { recursive: true, force: true });
  }
}

/** The published install scripts in a folder of their own, and the version the public repository holds. */
async function publishedRelease() {
  const get = async (path) => {
    const r = await fetch(`${PUBLIC}/${path}`);
    if (!r.ok) throw new Error(`${PUBLIC}/${path} answered ${r.status}`);
    return r.text();
  };
  const scripts = mkdtempSync(join(tmpdir(), 'onecrew-published-'));
  for (const f of ['install.sh', 'install.ps1']) writeFileSync(join(scripts, f), await get(`scripts/install/${f}`));
  return { scripts, version: JSON.parse(await get('package.json')).version };
}

function report(rows, version) {
  for (const r of rows) console.log(`${r.ok ? 'pass' : 'FAIL'}  ${r.name}${r.ok ? '' : `: ${r.problem}\n${r.out.replace(/^/gm, '      ')}`}`);
  const failed = rows.filter((r) => !r.ok).length;
  console.log(`${rows.length - failed} passed, ${failed} failed on ${platform()}, onecrew ${version}`);
  return failed ? 1 : 0;
}

async function main(argv) {
  if (argv.includes('--published')) {
    const { scripts, version } = await publishedRelease();
    try { return report(smoke({ scripts, version }), version); } finally { rmSync(scripts, { recursive: true, force: true }); }
  }
  const i = argv.indexOf('--from');
  const from = i >= 0 ? argv[i + 1] : join(ROOT, 'build', 'out');
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  if (argv.includes('--build')) {
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'release', 'build-packages.mjs'), '--only', 'npm'], { stdio: 'inherit' });
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'release', 'build-bundle.mjs'), '--platform', platform()], { stdio: 'inherit' });
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'release', 'checksums.mjs')], { stdio: 'inherit' });
  }
  const artifact = join(from, `onecrewos-cli-${version}-${platform()}.tar.gz`);
  if (!existsSync(artifact)) {
    console.log(`no artifact at ${artifact}; build one with --build, or pass --from <folder>`);
    return 2;
  }
  return report(smoke({ from, version }), version);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main(process.argv.slice(2));
