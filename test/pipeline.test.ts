// A version from this computer through staging to production: tests on each environment, the go or no-go, the issues,
// the release on GitHub, deploys on GitHub Actions, and the same from a company server that may only ask.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Computers, refusal } from '../src/core/host/remote-runs.ts';
import { inEnvironment, parseQaSettings } from '../src/core/qa/settings.ts';
import { DEPLOY_WORKFLOW, deployWorkflow, workflowState } from '../src/core/release/ci.ts';
import { releaseCommand } from '../src/core/release/cli.ts';
import { places, savePlace } from '../src/core/release/environments.ts';
import * as flow from '../src/core/release/flow.ts';
import { issuesIn, stageOf } from '../src/core/release/follow.ts';
import { RoleStore } from '../src/core/roles/store.ts';
import { pipelinePageApi } from '../src/web/pipeline-page.ts';

/** Shaped like a credential, made here so that none is written down. */
const TOKEN = `ghp_${'0123456789'.repeat(4)}`;
const base = mkdtempSync(join(tmpdir(), 'crew-pipe-'));
process.env.ONECREW_HOME = join(base, 'home');
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

const QA = { version: 1, projects: { web: { url: 'http://localhost:3000', accounts: { user: { email: 'QA_EMAIL' } }, data: { users: 'npm run seed' } } } };

function repo(environments: object[] = [{ name: 'staging', deploy: 'deploy staging', tests: 'tag:smoke' }, { name: 'production', deploy: 'deploy production', rollback: 'undo production' }]) {
  const dir = join(base, `repo-${++n}`);
  mkdirSync(join(dir, '.onecrew'), { recursive: true });
  const git = (...a: string[]): string => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.invalid'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false'], ['core.autocrlf', 'false']]) git('config', k!, v!);
  git('remote', 'add', 'origin', 'https://github.com/acme/shop.git');
  writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'shop', workDir: '.work', release: { check: 'run-tests', tests: 'all', environments } }));
  writeFileSync(join(dir, '.onecrew', 'qa.json'), JSON.stringify({ ...QA, projects: { web: { ...QA.projects.web, environments: { staging: { url: 'https://staging.acme.dev' } } } } }));
  writeFileSync(join(dir, 'package.json'), '{\n  "name": "shop",\n  "version": "0.1.0"\n}\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'feat: a cart\n\nFixes #7');
  const ran: string[] = [], calls: string[][] = [], failing = new Set<string>(), said: string[] = [];
  const env = { PATH: process.env.PATH ?? '' };
  const io = {
    out: (t: string) => { said.push(t); }, ask: null, env,
    run: async (c: string) => { ran.push(c); return { code: failing.has(c) ? 1 : 0, output: failing.has(c) ? `it broke with token=${TOKEN}` : 'fine' }; },
    qa: async (a: string[]) => { const c = `qa ${a.join(' ')}`; ran.push(c); return failing.has(c) ? { code: 1, output: '1 passed, 1 failed. onecrew qa show Q-9 has the evidence.' } : { code: 0, output: '2 passed, 0 failed. onecrew qa show Q-1 has the evidence.' }; },
    gh: (a: string[]) => { calls.push(a); throw new Error('no GitHub in this test'); },
  };
  return { dir, git, ran, calls, failing, said, io, release: (...a: string[]) => releaseCommand(a, dir, io) };
}
const open = (dir: string): flow.Release => flow.openRelease(dir);

test('a run on an environment goes to its address alone, and to production only with the cases marked safe', () => {
  const p = QA.projects.web;
  const s = parseQaSettings({ version: 1, projects: { web: { ...p, environments: { staging: { url: 'https://staging.acme.dev' }, production: { url: 'https://acme.dev', only: 'safe' } } } } });
  const there = inEnvironment(s, 'staging').projects.web!;
  assert.deepEqual([there.url, there.on, there.data, there.allowedOrigins, there.accounts], ['https://staging.acme.dev', 'staging', {}, [], p.accounts]);
  assert.equal(inEnvironment(s, 'production').projects.web!.only, 'safe');
  assert.throws(() => inEnvironment(s, 'nowhere'), /no project has the environment/);
  assert.throws(() => parseQaSettings({ version: 1, projects: { web: { ...p, environments: { production: { url: 'https://acme.dev' } } } } }), /only is needed/);
  assert.throws(() => parseQaSettings({ version: 1, projects: { web: { ...p, environments: { local: { url: 'https://acme.dev' } } } } }), /not local/);
});

test('QA cases are a gate of the candidate and of each environment, and a failure is a bug with an issue ready to file', async () => {
  const r = repo();
  assert.equal(await r.release('plan', '0.2.0'), 0, r.said.join('\n'));
  assert.equal(await r.release('candidate', '--yes'), 0, r.said.join('\n'));
  r.failing.add('run-tests');
  assert.equal(await r.release('test'), 1);
  const bug = new RoleStore(r.dir).findings().find((x) => x.subject === 'release step test')!;
  assert.equal(bug.severity, 'high');
  assert.ok(!JSON.stringify(bug).includes(TOKEN), 'no credential is kept or filed');
  await r.release('verdict');
  assert.match(r.said.at(-1)!, /not ready/);
  r.failing.clear();
  assert.equal(await r.release('run'), 0, r.said.join('\n'));
  assert.deepEqual(r.ran, ['run-tests', 'run-tests', 'qa run all', 'deploy staging', 'qa run tag:smoke --on staging']);
  assert.equal(new RoleStore(r.dir).findings().find((x) => x.subject === 'release step test')!.status, 'done', 'a pass closes it');
  assert.equal(flow.nextStep(r.dir, open(r.dir)).command.split(' ')[2], 'approve');
});

test('a go needs nothing against it or a second word, and a no-go asks for a new candidate that is tested everywhere again', async () => {
  const r = repo();
  await r.release('plan', '0.2.0');
  await r.release('candidate', '--yes');
  await r.release('test');
  assert.equal(await r.release('approve', 'looks fine'), 1, 'staging has not seen it');
  assert.match(r.said.at(-1)!, /Works on staging: not deployed there yet/);
  await r.release('run');
  assert.equal(await r.release('no-go', 'the total is wrong'), 0);
  assert.match(flow.nextStep(r.dir, open(r.dir)).why, /no-go: the total is wrong/);
  assert.equal(await r.release('approve', 'after all'), 1);
  writeFileSync(join(r.dir, 'fix.js'), '1');
  r.git('add', '-A');
  r.git('commit', '-q', '-m', 'fix: the total');
  assert.equal(await r.release('candidate', '--yes'), 0, r.said.join('\n'));
  await r.release('test');
  assert.equal(flow.nextStep(r.dir, open(r.dir)).command, 'onecrew release deploy staging', 'what staging ran before was another candidate');
  await r.release('run');
  assert.equal(await r.release('approve', 'every case passes'), 0, r.said.join('\n'));
  const go = open(r.dir).events.findLast((e) => e.what === 'approved')!;
  assert.ok(go.reasons!.every((x) => x.ok));
  const record = readFileSync(join(flow.recordDir(r.dir), '0.2.0.md'), 'utf8');
  assert.match(record, /Go: every case passes/);
  assert.match(record, /\| Works on staging \| Yes \| QA tag:smoke: 2 passed, 0 failed, Q-1 \|/);
  assert.deepEqual(flow.dirty(r.dir), [], 'the record does not stop the next step');
});

test('the issues of a release follow it: ready for staging, staging, ready for release, released', async () => {
  const r = repo(), stage = () => stageOf(r.dir, open(r.dir));
  await r.release('plan', '0.2.0');
  assert.equal(stage(), undefined);
  await r.release('candidate', '--yes');
  assert.deepEqual(issuesIn(r.dir, open(r.dir)), [7]);
  assert.equal(stage(), 'readyForQA');
  await r.release('test');
  assert.equal(stage(), 'readyForStaging');
  await r.release('deploy', 'staging', '--yes');
  assert.equal(stage(), 'staging');
  await r.release('smoke', 'staging');
  assert.equal(stage(), 'readyForRelease');
  await r.release('approve', 'ready');
  await r.release('publish');
  await r.release('deploy', 'production', '--yes');
  await r.release('smoke', 'production', 'opened it');
  assert.equal(stage(), 'released');
  assert.deepEqual(r.calls, [], 'the board and GitHub are left alone until a person turns them on');
  assert.equal(await r.release('automate', 'board', 'on'), 1);
  assert.match(r.said.at(-1)!, /no project board is connected/);
});

test('publishing makes a draft release on GitHub with the record, finishing makes it public, and a failure there undoes nothing', async () => {
  const r = repo([{ name: 'production' }]), gh: string[][] = [];
  let there = false;
  Object.assign(r.io, { gh: (a: string[]) => { gh.push(a); if (a[1] === 'view') { if (!there) throw new Error('gh release view: release not found'); return '{"isDraft":true}'; } if (a[1] === 'create') there = true; return ''; } });
  assert.equal(await r.release('automate', 'github', 'on'), 0);
  r.git('add', '-A');
  r.git('commit', '-q', '-m', 'chore: automate');
  for (const s of [['plan', '0.2.0'], ['candidate', '--yes'], ['test'], ['approve', 'ready'], ['publish']]) assert.equal(await r.release(...s), 0, r.said.join('\n'));
  const made = gh.find((a) => a[1] === 'create')!;
  assert.ok(made.includes('--draft') && made.includes('--verify-tag') && made.some((a) => a.endsWith('0.2.0.md')));
  await r.release('deploy', 'production', '--yes');
  await r.release('smoke', 'production', 'opened it');
  assert.equal(await r.release('finish'), 0);
  assert.ok(gh.some((a) => a[1] === 'edit' && a.includes('--draft=false')));
});

test('an environment is arranged in one place, a secret is refused, and production always needs a go', () => {
  const r = repo([{ name: 'production' }]);
  savePlace(r.dir, { name: 'test', url: 'https://test.acme.dev', deploy: 'npm run deploy:test', tests: 'tag:smoke' });
  assert.deepEqual(places(r.dir).map((e) => e.name), ['test', 'staging', 'production']);
  assert.throws(() => savePlace(r.dir, { name: 'qa', tests: 'all' }), /give the address/);
  assert.throws(() => savePlace(r.dir, { name: 'production', approval: false }), /always needs/);
  assert.throws(() => savePlace(r.dir, { name: 'production', url: 'https://acme.dev' }), /only is needed/);
  assert.throws(() => savePlace(r.dir, { name: 'test', deploy: `deploy --token ${TOKEN}` }), /secret/);
  assert.equal(places(r.dir).find((e) => e.name === 'test')!.deploy, 'npm run deploy:test', 'a refused change writes nothing');
});

test('the workflow on GitHub runs the repository\'s commands and takes what was typed as values, never as commands', () => {
  const r = repo([{ name: 'staging', deploy: 'npm ci\nnpm run deploy', runs: 'github', secrets: ['DEPLOY_TOKEN'] }, { name: 'production' }]), text = deployWorkflow(r.dir);
  assert.equal(workflowState(r.dir), 'missing');
  assert.match(text, /run: \|\n {10}npm ci\n {10}npm run deploy/);
  assert.match(text, /DEPLOY_TOKEN: \$\{\{ secrets\.DEPLOY_TOKEN \}\}/);
  for (const block of text.split('run: |').slice(1)) assert.ok(!block.split('- name:')[0]!.includes('${{'), 'no input is pasted into a command');
  mkdirSync(join(r.dir, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(r.dir, DEPLOY_WORKFLOW), text);
  assert.equal(workflowState(r.dir), 'current');
  writeFileSync(join(r.dir, DEPLOY_WORKFLOW), 'name: ours\n');
  assert.equal(workflowState(r.dir), 'theirs');
});

test('the page takes the same steps, and a long one goes on after the request', async () => {
  const r = repo([{ name: 'production' }]);
  let finish: () => void = () => undefined;
  const page = pipelinePageApi({ root: r.dir, waitMs: 50, io: { ...r.io, run: () => new Promise((ok) => { finish = () => ok({ code: 0, output: 'fine' }); }) } });
  type View = { release: { version: string; next: { command: string } }; going?: { step: string }; ended?: { ok: boolean } };
  const view = (): View => page.view() as View, step = () => page.actions['release-step']!.run({ version: view().release.version, command: view().release.next.command }) as Promise<{ said: string }>;
  await page.actions['release-plan']!.run({ version: '0.2.0' });
  await step();
  assert.match((await step()).said, /goes on without this page/);
  assert.equal(view().going!.step, 'test');
  await assert.rejects(step(), /still running/);
  finish();
  while (view().going) await new Promise((ok) => setTimeout(ok, 20));
  assert.equal(view().ended!.ok, true);
  assert.equal(existsSync(join(r.dir, DEPLOY_WORKFLOW)), false);
});

test('a company server may only ask, and the computer decides from its own release what it allows', async () => {
  const r = repo(), task = (action: string, body = {}) => ({ id: 'x', action, body });
  await r.release('plan', '0.2.0');
  assert.match(refusal(r.dir, 'off', task('qa-start'))!, /does not let/);
  for (const a of ['environment-save', 'release-secret', 'release-ci', 'release-automate', 'start', 'constructor']) assert.match(refusal(r.dir, 'all', task(a))!, /only done on the computer/, a);
  assert.equal(refusal(r.dir, 'tests', task('qa-start')), undefined);
  assert.equal(refusal(r.dir, 'tests', task('release-step')), undefined, 'making a candidate');
  await r.release('candidate', '--yes');
  await r.release('run');
  assert.match(refusal(r.dir, 'tests', task('release-step'))!, /before production only/, 'the go');
  assert.match(refusal(r.dir, 'tests', task('release-rollback'))!, /before production only/);
  assert.equal(refusal(r.dir, 'all', task('release-step')), undefined);

  let now = 1000;
  const c = new Computers(() => now), report = { id: 'a1b2c3d4e5f6', name: 'laptop', allows: 'tests', view: { repository: true } };
  assert.throws(() => c.ask('ana', '', 'qa-start', {}), /not connected/);
  c.report('ana', report);
  assert.throws(() => c.ask('lee', report.id, 'qa-start', {}), /not connected/, "another person's computer");
  assert.throws(() => c.ask('ana', '', 'environment-save', {}), /only done on the computer/);
  const asked = c.ask('ana', '', 'qa-start', { tag: 'smoke', confirm: true, computer: report.id });
  assert.equal(c.take('lee', report.id), undefined);
  assert.deepEqual(c.take('ana', report.id), { id: asked.id, action: 'qa-start', body: { tag: 'smoke' } });
  assert.equal(c.take('ana', report.id), undefined, 'once');
  c.settle('ana', { computer: report.id, id: asked.id, ok: true, said: 'The run started' });
  assert.equal((c.view('ana', '') as { remote: { asked: { state: string }[] } }).remote.asked[0]!.state, 'done');
  assert.deepEqual(c.view('lee', ''), { remote: { computers: [] }, repository: false });
  now += 60_000;
  assert.throws(() => c.ask('ana', '', 'qa-start', {}), /not connected/);
});
