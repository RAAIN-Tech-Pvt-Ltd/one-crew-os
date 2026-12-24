// The release can be built: the npm package packs and is covered by its checksums; the install scripts clone the public
// repository and run the step-by-step installer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

test('the npm package builds on this system and is covered by SHA256SUMS under the name the installers fetch', () => {
  const root = process.cwd();
  execFileSync(process.execPath, [join(root, 'scripts', 'release', 'build-packages.mjs'), '--only', 'npm'], { stdio: 'pipe' });
  execFileSync(process.execPath, [join(root, 'scripts', 'release', 'checksums.mjs')], { stdio: 'pipe' });
  const out = join(root, 'build', 'out');
  const files = readdirSync(out);
  for (const name of ['onecrew-cli.tgz', 'install.ps1', 'install.sh', 'SHA256SUMS']) assert.ok(files.includes(name), name);
  const sums = readFileSync(join(out, 'SHA256SUMS'), 'utf8');
  const hash = createHash('sha256').update(readFileSync(join(out, 'onecrew-cli.tgz'))).digest('hex');
  assert.match(sums, new RegExp(`^${hash}  onecrew-cli\\.tgz$`, 'm'));
  for (const script of ['install.ps1', 'install.sh']) assert.match(readFileSync(join(root, 'scripts', 'install', script), 'utf8'), /one-crew-os\.git[\s\S]*ONECREW_VERSION[\s\S]*merge -q --ff-only FETCH_HEAD[\s\S]*scripts.setup.install\.mjs/, `${script} clones, moves to a version or fast-forwards to the newest, then runs the installer`);
});
