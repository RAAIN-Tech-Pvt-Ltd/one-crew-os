// A release ships exactly what was tested and approved, a person decides go and production, a hotfix starts from the
// released tag, flags open and close per environment, and the metrics come from what happened.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { VERSION } from '../src/core/daemon/supervisor.ts';
import { flagCommand, releaseCommand } from '../src/core/release/cli.ts';
import type { ReleaseIO } from '../src/core/release/cli.ts';
import { checkFlags } from '../src/core/release/flags.ts';
import { bump, metrics, releases, suggest } from '../src/core/release/flow.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-rel-home-'));

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'crew-rel-'));
  const git = (...a: string[]): string => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'T');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'tag.gpgsign', 'false');
  mkdirSync(join(dir, '.onecrew'));
  writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({
    version: 1, project: 'rel', workDir: '.work',
    release: { check: 'run-tests', environments: [{ name: 'staging', deploy: 'deploy staging', smoke: 'smoke staging' }, { name: 'production', deploy: 'deploy production', smoke: 'smoke production', rollback: 'rollback production' }] },
  }));
  writeFileSync(join(dir, 'package.json'), '{\n  "name": "rel",\n  "version": "0.1.0"\n}\n');
  writeFileSync(join(dir, '.gitignore'), '');
  const commit = (message: string, file = 'app.js'): void => {
    writeFileSync(join(dir, file), `${message}\n${Math.random()}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', message);
  };
  commit('feat: first version');
  const said: string[] = [];
  const ran: string[] = [];
  const failing = new Set<string>();
  const io: ReleaseIO = { out: (t) => said.push(t), ask: null, env: {}, run: async (command) => { ran.push(command); return { code: failing.has(command) ? 1 : 0, output: '' }; } };
  const release = (...a: string[]) => { said.length = 0; return releaseCommand(a, dir, io); };
  const records = (): void => { git('add', '-A'); if (git('status', '--porcelain')) git('commit', '-q', '-m', 'chore: release records'); };
  return { dir, git, commit, io, release, records, said, ran, failing, text: () => said.join('\n') };
}

test('only the tested and approved commit is shipped, and a person decides go and production', async () => {
  const t = repo();
  assert.equal(await t.release('plan'), 0);
  assert.match(t.text(), /suggested 0\.1\.0 because there is no release tag yet/);
  assert.equal(await t.release('deploy', 'staging', '--yes'), 1, 'nothing untested is deployed');

  assert.equal(await t.release('run'), 0, t.text());
  assert.deepEqual(t.ran, ['run-tests', 'deploy staging', 'smoke staging'], 'everything that needs no decision');
  assert.match(t.text(), /A person is needed: onecrew release approve/);
  assert.match(readFileSync(join(t.dir, 'CHANGELOG.md'), 'utf8'), /## v0\.1\.0 - [\d-]+\n\n### Added\n\n- first version/);

  assert.equal(await t.release('publish'), 1, 'not without a go');
  t.io.env = { CLAUDECODE: '1' };
  assert.equal(await t.release('approve', 'looks fine'), 1);
  assert.match(t.text(), /a go decision is a person's/i);
  t.io.env = {};
  assert.equal(await t.release('approve', 'staging passed'), 0);
  assert.equal(await t.release('publish'), 0);
  const candidate = releases(t.dir)[0]!.events.find((e) => e.what === 'candidate')!.commit;
  assert.equal(t.git('rev-list', '-n', '1', 'v0.1.0'), candidate);

  t.io.env = { ONECREW_AGENT: 'claude' };
  assert.equal(await t.release('deploy', 'production', '--yes'), 1);
  t.io.env = {};
  assert.equal(await t.release('deploy', 'production'), 1, 'asks, and nobody can answer');
  assert.equal(await t.release('deploy', 'production', '--yes'), 0);
  assert.equal(await t.release('smoke', 'production'), 0);
  assert.equal(await t.release('finish'), 0);
});

test('a changed file after the candidate means a new candidate, and a failed test stops there', async () => {
  const t = repo();
  await t.release('plan');
  await t.release('candidate', '--yes');
  t.failing.add('run-tests');
  assert.equal(await t.release('test'), 1);
  assert.equal(await t.release('approve', 'x'), 1);
  t.commit('fix: the failing case');
  assert.equal(await t.release('test'), 1);
  assert.match(t.text(), /not the candidate/);
  t.failing.clear();
  t.records();
  assert.equal(await t.release('candidate', '--yes'), 0);
  assert.equal(await t.release('test'), 0);
});

test('a rollback leads to a hotfix from the released tag, which must be merged back, and the metrics show it', async () => {
  const t = repo();
  await t.release('plan');
  await t.release('run');
  await t.release('approve', 'ok');
  await t.release('publish');
  await t.release('deploy', 'production', '--yes');
  t.failing.add('smoke production');
  assert.equal(await t.release('smoke', 'production'), 1);
  assert.equal(await t.release('rollback', 'production', 'checkout broke', '--yes'), 0);
  await t.release('finish', '--yes');
  t.records();

  t.commit('feat: work for the next version', 'next.js');
  assert.equal(suggest(t.dir).version, '0.2.0');
  assert.equal(await t.release('hotfix'), 0, t.text());
  assert.equal(t.git('branch', '--show-current'), 'hotfix/0.1.1');
  assert.throws(() => readFileSync(join(t.dir, 'next.js')), 'the hotfix starts from what was released');
  t.commit('fix: checkout', 'fix.js');
  t.failing.clear();
  t.records();
  assert.equal(await t.release('candidate', '--yes'), 0, t.text());
  assert.equal(await t.release('run'), 0, t.text());
  await t.release('approve', 'verified the fix');
  await t.release('publish');
  await t.release('deploy', 'production', '--yes');
  await t.release('smoke', 'production');
  await t.release('status');
  assert.match(t.text(), /not yet in main: merge hotfix\/0\.1\.1 back/);

  const m = metrics(t.dir, Date.now() + 1000);
  const by = Object.fromEntries(m.metrics.map((x) => [x.name, x.value]));
  assert.equal(m.deployments, 2);
  assert.equal(by['change fail rate'], '50%');
  assert.equal(by['deployment rework rate'], '50%');
  assert.notEqual(by['failed deployment recovery time'], 'missing');
  assert.notEqual(by['change lead time'], 'missing');
  assert.ok(metrics(repo().dir, Date.now()).metrics.every((x) => x.value === 'missing'), 'nothing recorded, nothing claimed');
});

test('versions follow the commits', () => {
  assert.equal(bump('1.2.3', 'minor'), '1.3.0');
  const t = repo();
  t.git('tag', 'v1.4.0');
  t.commit('fix: a');
  assert.equal(suggest(t.dir).version, '1.4.1');
  t.commit('feat: b');
  assert.equal(suggest(t.dir).version, '1.5.0');
  t.commit('feat!: c');
  assert.equal(suggest(t.dir).version, '2.0.0');
});

test('flags are closed until opened, production needs a person, and old or unused ones are reported', async () => {
  const t = repo();
  const flag = (...a: string[]) => { t.said.length = 0; return flagCommand(a, t.dir, t.io); };
  assert.equal(await flag('add', 'new-checkout', 'The new checkout page', '--remove-by', '2020-01-01'), 0);
  assert.equal(await flag('on', 'new-checkout', 'staging'), 0);
  t.io.env = { CLAUDECODE: '1' };
  assert.equal(await flag('on', 'new-checkout', 'production', '--yes'), 1);
  t.io.env = {};
  assert.equal(await flag('on', 'new-checkout', 'production'), 1);
  assert.equal(await flag('on', 'new-checkout', 'production', '--yes'), 0);
  const saved = JSON.parse(readFileSync(join(t.dir, '.onecrew', 'flags.json'), 'utf8')) as Record<string, { on: Record<string, boolean> }>;
  assert.deepEqual(saved['new-checkout']!.on, { staging: true, production: true });
  assert.deepEqual(checkFlags(t.dir), { stale: ['new-checkout'], unused: ['new-checkout'] });
  writeFileSync(join(t.dir, 'app.js'), 'if (flags["new-checkout"]) {}\n');
  assert.deepEqual(checkFlags(t.dir).unused, []);
});

test('the package version and the engine VERSION are the same', () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string };
  assert.equal(VERSION, pkg.version, 'package.json and src/core/daemon/supervisor.ts must not drift');
});

