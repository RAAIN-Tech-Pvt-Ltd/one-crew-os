// How onecrew was installed decides the upgrade command; the channel manifests carry the release's checksum.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { detectInstall } from '../src/core/install-method.ts';
import { upgrade } from '../src/core/upgrade.ts';
import { homebrewFormula, scoopManifest, sha256Of } from '../scripts/release/package-manifests.mjs';

test('each install method names its own upgrade command', () => {
  const cases: [string, boolean, string, string][] = [
    ['/opt/homebrew/Cellar/onecrew/0.9.0/libexec/lib/node_modules/@raaintech/onecrewos-cli', false, 'homebrew', 'brew update && brew upgrade onecrew'],
    ['/home/linuxbrew/.linuxbrew/Cellar/onecrew/0.9.0/libexec', false, 'homebrew', 'brew update && brew upgrade onecrew'],
    ['C:\\Users\\a\\scoop\\apps\\onecrew\\current', false, 'scoop', 'scoop update onecrew'],
    ['C:\\Users\\a\\AppData\\Local\\Microsoft\\WinGet\\Packages\\onecrew', false, 'winget', 'winget upgrade onecrew'],
    ['/usr/local/lib/node_modules/@raaintech/onecrewos-cli', false, 'npm', 'npm install -g @raaintech/onecrewos-cli@latest'],
    ['C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@raaintech\\onecrewos-cli', false, 'npm', 'npm install -g @raaintech/onecrewos-cli@latest'],
    ['/usr/lib/onecrew', false, 'apt', 'sudo apt-get update && sudo apt-get install --only-upgrade onecrew'],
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

test('the Homebrew and Scoop manifests carry the version, the registry address and the tarball checksum', () => {
  const sha256 = sha256Of(Buffer.from('tarball bytes'));
  assert.match(sha256, /^[0-9a-f]{64}$/);
  const brew = homebrewFormula({ version: '0.9.0', sha256 });
  assert.match(brew, /url "https:\/\/registry\.npmjs\.org\/@raaintech\/onecrewos-cli\/-\/onecrewos-cli-0\.9\.0\.tgz"/);
  assert.ok(brew.includes(`sha256 "${sha256}"`));
  assert.match(brew, /depends_on "node"/);
  const scoop = JSON.parse(scoopManifest({ version: '0.9.0', sha256 })) as { version: string; hash: string; url: string; depends: string };
  assert.deepEqual([scoop.version, scoop.hash, scoop.depends], ['0.9.0', sha256, 'nodejs']);
  assert.ok(scoop.url.endsWith('onecrewos-cli-0.9.0.tgz'));
});
