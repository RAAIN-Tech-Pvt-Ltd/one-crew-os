// New versions: found once a day, chosen by a person, and undone when they do not start.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SOURCE } from '../src/core/npm-package.ts';
import { installed, runUpdate, updateView } from '../src/core/update/job.ts';
import { updatePageApi } from '../src/web/update-page.ts';
import { checkReleases, compareVersions, known } from '../src/core/update/releases.ts';
import { choose, confirmVersion, fetchVersion, readCurrent } from '../src/core/update/server-version.ts';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'onecrew-update-'));

test('versions are ordered as semver.org orders them', () => {
  const inOrder = ['0.1.0-alpha', '0.1.0-alpha.1', '0.1.0-rc.2', '0.1.0-rc.10', '0.1.0', '0.1.1', '0.2.0', '0.10.0', '1.0.0'];
  assert.deepEqual([...inOrder].reverse().sort(compareVersions), inOrder);
});

test('one request a day finds the newer releases, and a failure keeps what was known', async () => {
  const home = tmp(), env = {};
  let asked = 0, now = 1_800_000_000_000, status = 200;
  const get = (async () => { asked++; return new Response(JSON.stringify([
    { tag_name: 'v0.1.1', body: 'Fixes\n\n### Install this version\nx', prerelease: true, published_at: '2026-12-27' },
    { tag_name: 'v0.2.0', draft: true }, { tag_name: 'v0.1.0' }, { tag_name: 'nightly' }]), { status }); }) as unknown as typeof fetch;
  const s = { home, env, version: '0.1.0', fetch: get, now: () => now };
  await checkReleases(false, s); await checkReleases(false, s);
  assert.equal(asked, 1);
  assert.deepEqual(known(s).newer.map((r) => [r.version, r.notes]), [['0.1.1', 'Fixes']]);
  now += 25 * 60 * 60_000; status = 500;
  await checkReleases(false, s);
  assert.equal(known(s).newer.length, 1);
  assert.match(known(s).problem!, /500/);
  await checkReleases(false, { ...s, env: { ONECREW_NO_UPDATE_CHECK: '1' }, now: () => now + 90_000_000 });
  assert.equal(asked, 2);
});

test('the page and the command move a copy to a version, and a version that does not start is undone', async () => {
  const home = tmp(), product = tmp(), git = (...a: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...a], { cwd: product, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
  };
  const release = (v: string, code = `console.log(process.argv[2] === '--version' ? '${v}' : 'refreshed')`): void => {
    mkdirSync(join(product, 'bin'), { recursive: true });
    writeFileSync(join(product, 'package.json'), JSON.stringify({ name: 'x', version: v }));
    writeFileSync(join(product, 'package-lock.json'), JSON.stringify({ name: 'x', version: v, lockfileVersion: 3, packages: {} }));
    writeFileSync(join(product, 'bin', 'onecrew.js'), code);
    git('add', '-A'); git('commit', '-qm', v); git('tag', `v${v}`);
  };
  git('init', '-q', '-b', 'main');
  release('0.1.0'); release('0.1.1'); release('0.1.2', "throw new Error('broken')");
  git('checkout', '-q', 'v0.1.0');
  git('config', 'remote.origin.url', `${SOURCE}.git`);
  git('config', `url.${product.replace(/\\/g, '/')}.insteadOf`, `${SOURCE}.git`);
  const env = { ...process.env, ONECREW_APP_DIR: undefined } as NodeJS.ProcessEnv, s = { home, product, env };
  assert.equal(installed(s).canApply, true);
  const ask = (to: string) => writeFileSync(join(home, 'update-job.json'), JSON.stringify({ from: '0.1.0', to, state: 'running', step: '', log: [], at: Date.now() }));

  const page = updatePageApi({ view: () => updateView({ ...s, version: '0.1.0' }), start: ((to: string) => ask(to)) as never });
  await assert.rejects(async () => page.actions['update-apply']!.run({ version: 'latest; rm' }), /not a version/);
  assert.equal(page.actions['update-apply']!.confirm, true);
  assert.match(((await page.actions['update-apply']!.run({ version: '0.1.1' })) as { said: string }).said, /0\.1\.1/);
  const done = await runUpdate(s);
  assert.equal(done.state, 'done', done.step);
  assert.ok(done.log.includes('refreshed'), 'the new version restarts and refreshes');
  assert.equal(git('describe', '--tags'), 'v0.1.1');
  assert.equal(updateView({ ...s, version: '0.1.1' }).back, '0.1.0');

  ask('0.1.2');
  const undone = await runUpdate(s);
  assert.equal(undone.state, 'went-back');
  assert.match(undone.step, /still on 0\.1\.0.*Error: broken/);
  assert.equal(git('describe', '--tags'), 'v0.1.1', 'the copy is where it was');
  ask('9.9.9');
  assert.match((await runUpdate(s)).step, /no release 9\.9\.9/);

  writeFileSync(join(product, 'bin', 'onecrew.js'), '// mine');
  assert.match(installed(s).why!, /were changed/, 'work of a person is never overwritten');
  git('checkout', '-q', '--', '.');
  git('config', 'remote.origin.url', 'https://example.test/fork.git');
  assert.equal(installed(s).canApply, false);
});

test('a download that does not match the checksum of the release is never used', async () => {
  const dir = tmp();
  const get = (async (u: string) => new Response(u.endsWith('SHA256SUMS') ? `${'0'.repeat(64)}  onecrew-cli.tgz\n` : 'not it')) as unknown as typeof fetch;
  await assert.rejects(fetchVersion(dir, '0.1.1', { fetch: get }), /does not match the checksum/);
  assert.throws(() => choose(dir, '0.1.1', '0.1.0', '0.1.0'), /no longer on this server/);
});

test('the server starts the chosen version, and goes back to the one before when it does not start', () => {
  const image = tmp(), dir = tmp(), start = join(import.meta.dirname, '..', 'deploy', 'company', 'start.mjs');
  const version = (at: string, v: string, code: string): void => {
    mkdirSync(join(at, 'bin'), { recursive: true });
    writeFileSync(join(at, 'package.json'), JSON.stringify({ version: v, type: 'module' }));
    writeFileSync(join(at, 'bin', 'onecrew.js'), code);
  };
  version(image, '0.1.0', "console.log('image'); process.exit(0);");
  version(join(dir, 'versions', '0.1.1'), '0.1.1', 'process.exit(3);');
  const run = (...a: string[]) => spawnSync(process.execPath, [start, ...a], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, ONECREW_IMAGE_DIR: image, ONECREW_APP_DIR: dir } });
  choose(dir, '0.1.1', '0.1.0', '0.1.0');
  const r = run('host', 'serve');
  assert.equal(r.stdout.trim(), 'image');
  assert.deepEqual(readCurrent(dir)!.failed, { version: '0.1.1', why: 'it ended with code 3' });

  confirmVersion(dir);
  assert.throws(() => choose(dir, '0.1.1', '0.1.0', '0.1.0'), /no longer/, 'one that did not start is removed');

  version(join(dir, 'versions', '0.1.2'), '0.1.2', "console.log('new'); process.exit(0);");
  choose(dir, '0.1.2', '0.1.0', '0.1.0');
  confirmVersion(dir);
  assert.equal(run('host', 'serve').stdout.trim(), 'new');
  assert.equal(run('status').stdout.trim(), 'new', 'the command in the container is the same version');
  cpSync(join(image, 'package.json'), join(image, 'was.json'));
  writeFileSync(join(image, 'package.json'), readFileSync(join(image, 'was.json'), 'utf8').replace('0.1.0', '0.2.0'));
  assert.equal(run('host', 'serve').stdout.trim(), 'image', 'an image rebuilt with a newer version wins');
});
