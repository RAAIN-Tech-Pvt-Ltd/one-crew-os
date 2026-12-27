// The install scripts clone the newest release, pin a given version, move an installed copy between versions and back
// to the newest, and refuse a version that was never released. They run against a stand-in public repository whose
// setup step only says it ran, so nothing is installed on this computer.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const ROOT = join(import.meta.dirname, '..');

function publicRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-public-src-'));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'T');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'tag.gpgsign', 'false');
  mkdirSync(join(dir, 'scripts', 'setup'), { recursive: true });
  writeFileSync(join(dir, 'scripts', 'setup', 'install.mjs'), "console.log('setup ran');\n");
  for (const v of ['0.1.0', '0.2.0']) {
    writeFileSync(join(dir, 'VERSION'), `${v}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', `release: v${v}`);
    git('tag', '-a', `v${v}`, '-m', `v${v}`);
  }
  return dir;
}

type Run = (env: Record<string, string>) => { code: number; out: string };

function check(install: Run, dir: string): void {
  const at = () => readFileSync(join(dir, 'VERSION'), 'utf8').trim();
  let r = install({});
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /setup ran/);
  assert.equal(at(), '0.2.0', 'a fresh install takes the newest release');
  r = install({ ONECREW_VERSION: '0.1.0' });
  assert.equal(r.code, 0, r.out);
  assert.equal(at(), '0.1.0', 'an installed copy moves to the version asked for');
  r = install({});
  assert.equal(r.code, 0, r.out);
  assert.equal(at(), '0.2.0', 'without a version it goes back to the newest release');
  r = install({ ONECREW_VERSION: 'v9.9.9' });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /no release v9\.9\.9/i);
  assert.equal(at(), '0.2.0', 'a missing version leaves the copy as it was');
}

test('install.sh installs the newest release, pins and moves between versions', { skip: spawnSync('sh', ['-c', 'exit 0']).status !== 0 && 'no sh here' }, () => {
  const source = pathToFileURL(publicRepo()).href;
  const dir = join(mkdtempSync(join(tmpdir(), 'crew-install-sh-')), 'one-crew-os');
  check((env) => {
    const r = spawnSync('sh', [join(ROOT, 'scripts', 'install', 'install.sh')], { env: { ...process.env, ONECREW_REPO: source, ONECREW_DIR: dir, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
  }, dir);
});

test('install.ps1 installs the newest release, pins and moves between versions', { skip: process.platform !== 'win32' && 'PowerShell runs it on Windows' }, () => {
  const source = pathToFileURL(publicRepo()).href;
  const dir = join(mkdtempSync(join(tmpdir(), 'crew-install-ps-')), 'one-crew-os');
  // The script is meant for `irm | iex`, where a failure is a thrown error; run it the same way.
  const script = `try { iex (Get-Content -Raw '${join(ROOT, 'scripts', 'install', 'install.ps1')}'); exit 0 } catch { Write-Output $_.Exception.Message; exit 1 }`;
  check((env) => {
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, ONECREW_VERSION: '', ONECREW_REPO: source, ONECREW_DIR: dir, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
  }, dir);
});

// The self-contained artifact: verified before it is unpacked, installed into one folder and one link, runs without Node.
import { existsSync, readdirSync, rmSync, symlinkSync } from 'node:fs';

const posix = process.platform === 'linux' || process.platform === 'darwin';
const plat = `${process.platform}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;

/** A release folder with SHA256SUMS and one artifact per version; the launcher inside prints its version and needs no Node. */
function bundleFixture(...versions: string[]) {
  const work = mkdtempSync(join(tmpdir(), 'crew-bundle-'));
  const base = join(work, 'release');
  mkdirSync(base);
  // The first one has the name the first releases used.
  let made = 0;
  const add = (version: string) => {
    const top = `${made++ ? 'onecrewos-cli' : 'onecrew'}-${version}-${plat}`;
    const stage = join(work, 'stage', top);
    mkdirSync(join(stage, 'bin'), { recursive: true });
    writeFileSync(join(stage, 'bin', 'onecrew'), `#!/bin/sh\necho "onecrew ${version}"\n`, { mode: 0o755 });
    execFileSync('tar', ['-czf', join(base, `${top}.tar.gz`), '-C', join(work, 'stage'), top]);
    const sum = execFileSync('sha256sum', [join(base, `${top}.tar.gz`)], { encoding: 'utf8' }).split(' ')[0];
    const prior = existsSync(join(base, 'SHA256SUMS')) ? readFileSync(join(base, 'SHA256SUMS'), 'utf8') : '';
    writeFileSync(join(base, 'SHA256SUMS'), `${prior}${sum}  ${top}.tar.gz\n`);
  };
  versions.forEach(add);
  const home = join(work, 'home');
  const bin = join(work, 'bin');
  const dir = join(home, 'onecrew');
  mkdirSync(home);
  const run = (extra: Record<string, string> = {}, ...args: string[]) => {
    const r = spawnSync('sh', [join(ROOT, 'scripts', 'install', 'install.sh'), ...args], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home, ONECREW_DOWNLOAD_BASE: base, ONECREW_DIR: dir, ONECREW_BIN: bin, ...extra } });
    return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
  };
  return { base, home, bin, dir, run, add, cleanup: () => rmSync(work, { recursive: true, force: true }) };
}

const tree = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).sort() : []);

test('the artifact installs with no Node on PATH, upgrades in place and uninstalls, leaving only its folder and one link', { skip: !posix }, () => {
  const f = bundleFixture('0.1.0');
  try {
    const first = f.run();
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /onecrew 0\.1\.0/);
    const bare = spawnSync(join(f.bin, 'onecrew'), { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
    assert.equal(bare.stdout.trim(), 'onecrew 0.1.0', 'the command runs with no Node on PATH');
    assert.deepEqual(readdirSync(f.home), ['onecrew'], 'nothing else was created under the home folder');
    assert.deepEqual(readdirSync(f.bin), ['onecrew']);

    f.add('0.2.0');
    const up = f.run();
    assert.equal(up.code, 0, up.out);
    assert.match(up.out, /onecrew 0\.2\.0/);
    assert.deepEqual(readdirSync(f.dir).sort(), ['0.2.0', 'current'], 'the old version was removed on upgrade');

    const pinned = f.run({ ONECREW_VERSION: '0.1.0' });
    assert.match(pinned.out, /onecrew 0\.1\.0/, 'a version can be pinned');

    const gone = f.run({}, '--uninstall');
    assert.equal(gone.code, 0, gone.out);
    assert.deepEqual(tree(f.dir), []);
    assert.deepEqual(tree(f.bin), [], 'the link is removed');
  } finally { f.cleanup(); }
});

test('a tampered artifact fails its checksum and nothing is installed', { skip: !posix }, () => {
  const f = bundleFixture('0.1.0');
  try {
    const name = readdirSync(f.base).find((n) => n.endsWith('.tar.gz'))!;
    writeFileSync(join(f.base, name), Buffer.concat([readFileSync(join(f.base, name)), Buffer.from('x')]));
    const r = f.run();
    assert.notEqual(r.code, 0);
    assert.match(r.out, /does not match its checksum\. Nothing was installed/);
    assert.deepEqual(tree(f.dir), []);
    assert.deepEqual(tree(f.bin), []);
    const missing = f.run({ ONECREW_VERSION: '9.9.9' });
    assert.notEqual(missing.code, 0);
    assert.match(missing.out, /no artifact for/);
  } finally { f.cleanup(); }
});

test('install.sh: a computer without Node.js or git gets the newest release with its own Node.js, and one that has them only when asked', { skip: !posix }, () => {
  const f = bundleFixture('0.1.0', '0.2.0');
  try {
    // Only what the installer uses, so this computer's own node and git are not found; curl answers as GitHub would.
    const tools = join(f.home, '..', 'tools');
    mkdirSync(tools);
    const link = (name: string) => { const at = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } }).stdout.trim(); if (at) symlinkSync(at, join(tools, name)); };
    for (const t of ['sh', 'uname', 'tr', 'mktemp', 'grep', 'tail', 'head', 'sed', 'tar', 'gzip', 'mkdir', 'mv', 'ln', 'rm', 'basename', 'dirname', 'sha256sum', 'shasum', 'cut', 'cp', 'cat']) link(t);
    writeFileSync(join(tools, 'curl'), `#!/bin/sh
case "$*" in
  *raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/package.json) printf '{\n  "name": "x",\n  "version": "0.2.0"\n}\n' ;;
  *github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/releases/download/v*) to=$3; url=$4; rest=\${url#*/download/v}; [ "\${rest%%/*}" = 0.1.0 ] || [ "\${rest%%/*}" = 0.2.0 ] || exit 22; cp "${f.base}/\${url##*/}" "$to" ;;
  *) exit 22 ;;
esac
`, { mode: 0o755 });
    const bare = { ONECREW_DOWNLOAD_BASE: '', PATH: tools };
    const first = f.run(bare);
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /This computer has no git, so OneCrew OS is installed with its own Node\.js\.[\s\S]*onecrew 0\.2\.0[\s\S]*onecrew setup/);
    assert.match(f.run({ ...bare, ONECREW_VERSION: 'v0.1.0' }).out, /onecrew 0\.1\.0/, 'a version can be asked for');
    assert.match(f.run({ ...bare, ONECREW_VERSION: '9.9.9' }).out, /could not download/);
    link('git');
    writeFileSync(join(tools, 'node'), '#!/bin/sh\necho v18.0.0\n', { mode: 0o755 });
    assert.match(f.run(bare).out, /no Node\.js 24 \(this is v18\.0\.0\)/);
    writeFileSync(join(tools, 'node'), '#!/bin/sh\necho v24.1.0\n', { mode: 0o755 });
    writeFileSync(join(tools, 'npm'), '#!/bin/sh\n', { mode: 0o755 });
    assert.match(f.run({ ...bare, ONECREW_BUNDLE: '1' }).out, /^Installing OneCrew OS from https:\/\/github\.com[\s\S]*onecrew 0\.2\.0/);
    assert.match(f.run({ ...bare, ONECREW_REPO: '/nowhere' }).out, /cloning \/nowhere/, 'with everything here it is a copy of the source');
  } finally { f.cleanup(); }
});

const winPlat = `win-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;

test('install.ps1 installs the artifact, upgrades, refuses a tampered one and uninstalls', { skip: process.platform !== 'win32' && 'PowerShell runs it on Windows' }, () => {
  const work = mkdtempSync(join(tmpdir(), 'crew-bundle-ps-'));
  const base = join(work, 'release');
  const dir = join(work, 'install');
  mkdirSync(base);
  const tar = join(process.env.SystemRoot!, 'System32', 'tar.exe');
  // The first one has the name the first releases used.
  let made = 0;
  const add = (version: string) => {
    const top = `${made++ ? 'onecrewos-cli' : 'onecrew'}-${version}-${winPlat}`;
    mkdirSync(join(work, 'stage', top, 'bin'), { recursive: true });
    writeFileSync(join(work, 'stage', top, 'bin', 'onecrew.cmd'), `@echo off\r\necho onecrew ${version}\r\n`);
    const file = join(base, `${top}.tar.gz`);
    execFileSync(tar, ['-czf', file, '-C', join(work, 'stage'), top]);
    const prior = existsSync(join(base, 'SHA256SUMS')) ? readFileSync(join(base, 'SHA256SUMS'), 'utf8') : '';
    writeFileSync(join(base, 'SHA256SUMS'), `${prior}${createHash('sha256').update(readFileSync(file)).digest('hex')}  ${top}.tar.gz\n`);
    return file;
  };
  const script = `try { iex (Get-Content -Raw '${join(ROOT, 'scripts', 'install', 'install.ps1')}'); exit 0 } catch { Write-Output $_.Exception.Message; exit 1 }`;
  const run = (extra: Record<string, string> = {}, before = '') => {
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', before + script], { encoding: 'utf8', env: { ...process.env, ONECREW_VERSION: '', ONECREW_BIN: '', ONECREW_UNINSTALL: '', ONECREW_DOWNLOAD_BASE: base, ONECREW_DIR: dir, ...extra } });
    return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
  };
  try {
    add('0.1.0');
    let r = run();
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /onecrew 0\.1\.0/);
    const second = add('0.2.0');
    r = run();
    assert.match(r.out, /onecrew 0\.2\.0/);
    assert.deepEqual(readdirSync(dir).sort(), ['0.2.0', 'bin'], 'the old version was removed');
    // Asked for by name, it comes from the newest release on GitHub, which this stands in for.
    const github = `function Invoke-WebRequest { param([switch]$UseBasicParsing, $Uri, $OutFile) if ($OutFile) { Copy-Item -LiteralPath (Join-Path '${base}' ($Uri -split '/')[-1]) -Destination $OutFile } else { @{ Content = '{ "version": "0.2.0" }' } } }; `;
    r = run({ ONECREW_DOWNLOAD_BASE: '', ONECREW_BUNDLE: '1' }, github);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Installing OneCrew OS from https:\/\/github\.com\/RAAIN-Tech-Pvt-Ltd\/one-crew-os\/releases\/download\/v0\.2\.0[\s\S]*onecrew 0\.2\.0/);
    writeFileSync(second, Buffer.concat([readFileSync(second), Buffer.from('x')]));
    r = run();
    assert.notEqual(r.code, 0);
    assert.match(r.out, /does not match its checksum/);
    r = run({ ONECREW_UNINSTALL: '1' });
    assert.equal(r.code, 0, r.out);
    assert.equal(existsSync(dir), false);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test('the installer and onecrew upgrade add only what the product runs with, and say how many packages and why', { skip: !posix }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'crew-omit-'));
  // A stand-in npm writes down how it was called and does nothing.
  const bin = join(work, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho "$@" >> "${join(work, 'npm.log')}"\n`, { mode: 0o755 });
  const project = join(work, 'project');
  mkdirSync(project);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, ONECREW_HOME: join(work, 'home') };
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'setup', 'install.mjs'), '--folder', project, '--yes', '--no-open'], { env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /installing \d+ packages, for the shell tab and the terminal in your browser; everything else runs without any/);

  assert.match(r.stdout, /What it runs[\s\S]*Step 4 of 5: Set up the project[\s\S]*onecrew look/, 'it shows the project before asking about it, and ends with the command that does');

  const product = join(work, 'product');
  mkdirSync(join(product, '.git'), { recursive: true });
  writeFileSync(join(product, 'package-lock.json'), JSON.stringify({ packages: { '': {}, 'node_modules/a': {} } }));
  const { upgrade } = await import('../src/core/upgrade.ts');
  const said: string[] = [];
  const before = { PATH: process.env.PATH, ONECREW_HOME: process.env.ONECREW_HOME };
  Object.assign(process.env, { PATH: env.PATH, ONECREW_HOME: env.ONECREW_HOME });
  try { await upgrade({ pull: false, link: true, product, out: (t) => said.push(t) }); } finally { for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  assert.match(said.join('\n'), /installing 1 package, for the shell tab/);

  const installs = readFileSync(join(work, 'npm.log'), 'utf8').split('\n').filter((l) => l.startsWith('install'));
  assert.equal(installs.length, 2);
  for (const line of installs) assert.match(line, /--omit=dev/);
});

test('the programs that Linux and macOS start by name have no Windows line endings, whichever computer builds the release', () => {
  for (const f of ['bin/onecrew.js', 'deploy/company/start.mjs'].filter((f) => existsSync(join(ROOT, f)))) {
    const text = readFileSync(join(ROOT, f), 'utf8');
    assert.match(text, /^#!\/usr\/bin\/env node\n/, `${f} starts with Node.js`);
    assert.ok(!text.includes('\r'), `${f} has Windows line endings`);
  }
});

test('an install finishes, or connects to a company server, without asking for a project', () => {
  const work = mkdtempSync(join(tmpdir(), 'crew-server-'));
  try {
    const run = (server: string) => spawnSync(process.execPath, [join(ROOT, 'scripts', 'setup', 'install.mjs'), '--server', server, '--yes', '--no-link', '--no-open'], { env: { ...process.env, ONECREW_HOME: join(work, 'home') }, encoding: 'utf8', timeout: 120_000 });
    const bad = run('not-an-address');
    assert.notEqual(bad.status, 0);
    assert.match(`${bad.stdout}${bad.stderr}`, /is not a server address[\s\S]*onecrew is installed/);
    const down = run('https://127.0.0.1:1');
    assert.notEqual(down.status, 0, 'a server that cannot be reached is not reported as connected');
    const out = `${down.stdout}${down.stderr}`;
    assert.match(out, /Connecting to https:\/\/127\.0\.0\.1:1/);
    assert.match(out, /Not connected, but onecrew is installed/);
    assert.doesNotMatch(out, /Step 4/, 'no project is asked about when a server is given');
    // No flag and no keyboard, then an Enter: both finish, and neither touches a project.
    for (const [flags, input] of [[['--yes'], ''], [[], ''], [[], '\n']] as const) {
      const env = { ...process.env, ONECREW_HOME: join(work, 'home') };
      delete (env as NodeJS.ProcessEnv).ONECREW_SERVER;
      const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'setup', 'install.mjs'), ...flags, '--no-link', '--no-open'], { cwd: work, env, input, encoding: 'utf8', timeout: 120_000 });
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /Installed\. In a new terminal, in any folder/);
      assert.doesNotMatch(r.stdout, /Step 4/);
    }
  } finally { rmSync(work, { recursive: true, force: true }); }
});
