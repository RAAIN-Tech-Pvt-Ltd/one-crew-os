// The release can be built: the npm package packs and is covered by its checksums; the install scripts clone the public
// repository and run the step-by-step installer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dataFiles } from '../scripts/release/build-packages.mjs';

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
  for (const script of ['install.ps1', 'install.sh']) assert.match(readFileSync(join(root, 'scripts', 'install', script), 'utf8'), /RAAIN-Tech-Pvt-Ltd\/one-crew-os[\s\S]*\$public\.git[\s\S]*ONECREW_VERSION[\s\S]*merge -q --ff-only FETCH_HEAD[\s\S]*scripts.setup.install\.mjs/, `${script} clones, moves to a version or fast-forwards to the newest, then runs the installer`);

  // Unpacked, it is what a company server and `npm install -g` run: the whole product, with nothing of the source beside it.
  const at = mkdtempSync(join(tmpdir(), 'onecrew-package-'));
  execFileSync('tar', ['-xzf', 'onecrew-cli.tgz', '-C', at], { cwd: out });
  const engine = join(at, 'package');
  assert.ok(existsSync(join(engine, 'web-app', 'index.html')), 'the web app is in the package');
  assert.ok(dataFiles().length > 10);
  assert.deepEqual(dataFiles().filter((f) => !existsSync(join(engine, 'dist', f))), [], 'every file the engine reads is in the package');
  const own = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string; optionalDependencies: object };
  const manifest = JSON.parse(readFileSync(join(engine, 'package.json'), 'utf8')) as typeof own;
  assert.deepEqual([manifest.version, manifest.optionalDependencies], [own.version, own.optionalDependencies]);
  const run = (...a: string[]) => execFileSync(process.execPath, [join(engine, 'bin', 'onecrew.js'), ...a], { cwd: at, encoding: 'utf8', env: { ...process.env, ONECREW_HOME: join(at, 'home') } });
  assert.equal(run('--version').trim(), own.version);
  execFileSync('git', ['init', '-q', at]);
  assert.match(run('policy', 'list'), /secrets-hygiene/);
});
