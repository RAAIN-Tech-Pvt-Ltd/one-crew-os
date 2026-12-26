// How onecrew was installed decides the upgrade command; the release page and the channel manifests carry
// every system's download with its checksum.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { detectInstall } from '../src/core/install-method.ts';
import { upgrade } from '../src/core/upgrade.ts';
import { tarGz } from '../scripts/release/archive.mjs';
import { PLATFORMS, debPackage } from '../scripts/release/build-bundle.mjs';
import { homebrewFormula, scoopManifest } from '../scripts/release/package-manifests.mjs';
import { releaseFiles } from '../scripts/release/publish-release.mjs';

test('each install method names its own upgrade command', () => {
  const cases: [string, boolean, string, string][] = [
    ['/opt/homebrew/Cellar/onecrewos-cli/0.9.0/libexec/lib/node_modules/@raaintech/onecrewos-cli', false, 'homebrew', 'brew update && brew upgrade onecrewos-cli'],
    ['/home/linuxbrew/.linuxbrew/Cellar/onecrewos-cli/0.9.0/libexec', false, 'homebrew', 'brew update && brew upgrade onecrewos-cli'],
    ['C:\\Users\\a\\scoop\\apps\\onecrewos-cli\\current', false, 'scoop', 'scoop update onecrewos-cli'],
    ['C:\\Users\\a\\AppData\\Local\\Microsoft\\WinGet\\Packages\\onecrew', false, 'winget', 'winget upgrade onecrew'],
    ['/usr/local/lib/node_modules/@raaintech/onecrewos-cli', false, 'npm', 'npm install -g @raaintech/onecrewos-cli@latest'],
    ['C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@raaintech\\onecrewos-cli', false, 'npm', 'npm install -g @raaintech/onecrewos-cli@latest'],
    ['/usr/lib/onecrew/engine', false, 'apt', 'sudo apt install ./onecrewos-cli_<version>_<cpu>.deb'],
    ['/home/a/.local/share/onecrew/bundle/0.9.0/engine', false, 'bundle', 'curl -fsSL https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.sh | ONECREW_BUNDLE=1 sh'],
    ['C:\\Users\\a\\AppData\\Local\\OneCrew\\bundle\\0.9.0\\engine', false, 'bundle', "$env:ONECREW_BUNDLE = '1'; irm https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.ps1 | iex"],
    ['/home/a/code/onecrew-os', true, 'git', 'git pull --ff-only, then onecrew upgrade'],
  ];
  for (const [path, git, method, command] of cases) assert.deepEqual([detectInstall(path, git).method, detectInstall(path, git).command], [method, command], path);
  const unknown = detectInstall('/somewhere/else', false);
  assert.equal(unknown.method, 'unknown');
  assert.match(unknown.note ?? '', /not one onecrew recognizes/);
});

test('onecrew upgrade says which command updates a package-managed copy, and does not pull or link it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-upgrade-'));
  try {
    const product = join(dir, 'usr', 'local', 'lib', 'node_modules', '@raaintech', 'onecrewos-cli');
    mkdirSync(product, { recursive: true });
    const out: string[] = [];
    await upgrade({ pull: true, link: true, out: (t) => out.push(t), product }).catch(() => 1);
    const text = out.join('\n');
    assert.match(text, /installed with: npm\. Update it with: npm install -g @raaintech\/onecrewos-cli@latest/);
    assert.match(text, /not pulled: the package manager owns this copy/);
    assert.match(text, /already on your PATH through the package manager/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const sums = PLATFORMS.map((p, i) => `${String(i).repeat(64)}  onecrewos-cli-0.9.0-${p}.tar.gz\n`).join('');
const at = 'https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/releases/download/v0.9.0';

test('the Homebrew and Scoop manifests name each system\'s download of the release with its checksum, and need no Node.js', () => {
  const brew = homebrewFormula('0.9.0', sums);
  for (const [i, p] of PLATFORMS.entries()) if (!p.startsWith('win-')) assert.ok(brew.includes(`url "${at}/onecrewos-cli-0.9.0-${p}.tar.gz"\n      sha256 "${String(i).repeat(64)}"`), p);
  assert.doesNotMatch(brew, /depends_on/);
  assert.match(brew, /bin\.install_symlink libexec\/"bin\/onecrew"/);
  const scoop = JSON.parse(scoopManifest('0.9.0', sums)) as { version: string; bin: string; depends?: string; architecture: Record<string, { url: string; hash: string; extract_dir: string }> };
  assert.deepEqual([scoop.version, scoop.bin, scoop.depends], ['0.9.0', 'bin\\onecrew.cmd', undefined]);
  assert.deepEqual(scoop.architecture['64bit'], { url: `${at}/onecrewos-cli-0.9.0-win-x64.tar.gz`, hash: '4'.repeat(64), extract_dir: 'onecrewos-cli-0.9.0-win-x64' });
  assert.throws(() => homebrewFormula('0.9.1', sums), /does not list onecrewos-cli-0\.9\.1-darwin-arm64/);
});

test('the release page carries every file the checksums list, and is not made without a system\'s download', () => {
  const all = `${'a'.repeat(64)}  install.ps1\n${'a'.repeat(64)}  install.sh\n${'a'.repeat(64)}  onecrew-cli.tgz\n${'a'.repeat(64)}  onecrewos-cli_0.9.0_amd64.deb\n${sums}`;
  const files = releaseFiles(all, '0.9.0');
  assert.ok(files.includes('onecrewos-cli_0.9.0_amd64.deb') && files.includes('onecrewos-cli-0.9.0-win-arm64.tar.gz') && files.at(-1) === 'SHA256SUMS');
  assert.throws(() => releaseFiles(all.replace(/.*darwin-x64.*\n/, ''), '0.9.0'), /does not list onecrewos-cli-0\.9\.0-darwin-x64/);
  assert.throws(() => releaseFiles('', '0.9.0', []), /onecrew-cli\.tgz/);
});

test('an archive holds paths, permissions and links that tar and dpkg read, whichever system wrote it', { skip: process.platform === 'win32' && 'tar on Windows drops permissions and links' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-archive-'));
  try {
    const long = `${'folder/'.repeat(16)}file.txt`;
    writeFileSync(join(dir, 'a.tar.gz'), tarGz([{ path: 'top', dir: true }, { path: 'top/run', data: '#!/bin/sh\necho ran\n', mode: 0o755 }, { path: 'top/link', link: 'run' }, { path: long, data: 'deep' }]));
    execFileSync('tar', ['-xzf', 'a.tar.gz'], { cwd: dir });
    assert.equal(execFileSync(join(dir, 'top', 'link'), { encoding: 'utf8' }), 'ran\n');
    assert.equal(statSync(join(dir, 'top', 'run')).mode & 0o777, 0o755);
    assert.equal(readFileSync(join(dir, long), 'utf8'), 'deep');
    assert.throws(() => tarGz([{ path: 'x'.repeat(101) }]), /too long/);

    writeFileSync(join(dir, 'a.deb'), debPackage({ version: '0.9.0', cpu: 'x64', entries: [{ path: 'bin/onecrew', data: '#!/bin/sh\necho 0.9.0\n', mode: 0o755 }], brand: { sentence: 'Short: long.', home: 'https://x.example', company: 'X' } }));
    if (spawnSync('dpkg-deb', ['--version']).status !== 0) return;
    assert.equal(execFileSync('dpkg-deb', ['-f', 'a.deb', 'Package', 'Version', 'Architecture'], { cwd: dir, encoding: 'utf8' }), 'Package: onecrewos-cli\nVersion: 0.9.0\nArchitecture: amd64\n');
    execFileSync('dpkg-deb', ['-x', 'a.deb', 'root'], { cwd: dir });
    assert.equal(execFileSync(join(dir, 'root', 'usr', 'bin', 'onecrew'), { encoding: 'utf8' }), '0.9.0\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
