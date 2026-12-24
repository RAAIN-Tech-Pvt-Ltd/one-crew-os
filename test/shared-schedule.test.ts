import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { tick } from '../src/core/schedule/run.ts';
import { scheduleCommand } from '../src/core/schedule/cli.ts';
import { sharedServerProblems, validate, type Job } from '../src/core/schedule/schedule.ts';
import { MAKE_SHARED, runnerName, sharedDir } from '../src/core/shared-host.ts';
import { machineProblems, personReport } from '../src/core/server-doctor.ts';

// A shared server (#267): the schedule lives in the repository, so Ann's and Ben's onecrew both serve it. Each person
// has their own repository clone and data home here, as each would on the server.
const ann = { uid: 1001, name: 'ann' };
const ben = { uid: 1002, name: 'ben' };
const HOST = 'build-box';
const NOW = Date.UTC(2026, 11, 18, 12, 30);
const job = (id: string, runner?: string): Job => ({ id, check: 'command', run: 'node -e 0', at: 'every 15m', ...(runner ? { runner } : {}) });

function clone(base: string, who: string, jobs: Job[], defaultRunner?: string) {
  const home = join(base, who, 'state');
  const root = join(base, who, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs, ...(defaultRunner ? { defaultRunner } : {}) }));
  return { root, home };
}

test('on a shared server each person has their own runner name; a laptop keeps its host name', () => {
  assert.equal(runnerName(HOST, ann, false), 'build-box', 'a laptop, or a server nobody marked: unchanged');
  assert.equal(runnerName(HOST, ann, true), 'build-box-ann');
  assert.equal(runnerName(HOST, ben, true), 'build-box-ben');
  const long = runnerName('a-very-long-host-name-for-the-build-server.example.com', { uid: 1003, name: 'Firstname.Lastname' }, true);
  assert.ok(long.length <= 40 && long.endsWith('-firstname-lastname'), long);
  assert.equal(validate({ version: 1, jobs: [job('x', long)] }).ok, true, 'it is a valid runner name');
  const dir = mkdtempSync(join(tmpdir(), 'onecrew-shared-'));
  try {
    assert.equal(sharedDir({ ONECREW_SHARED_DIR: dir }), dir, 'the folder marks the machine as shared');
    assert.equal(sharedDir({ ONECREW_SHARED_DIR: join(dir, 'missing') }), null);
    assert.equal(sharedDir({ ONECREW_SHARED_DIR: 'off' }), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('with two people serving one schedule, each job runs once, for the person it names', async () => {
  const base = mkdtempSync(join(tmpdir(), 'onecrew-shared-'));
  try {
    const jobs = [job('anns', 'build-box-ann'), job('bens', 'build-box-ben'), job('everyone'), job('the-server', HOST)];
    const a = clone(base, 'ann', jobs);
    const b = clone(base, 'ben', jobs);
    const ranA = (await tick({ root: a.root, onecrew: [], store: null, home: a.home, now: () => NOW, runner: runnerName(HOST, ann, true), shared: true })).ran.map((r) => r.job);
    const ranB = (await tick({ root: b.root, onecrew: [], store: null, home: b.home, now: () => NOW, runner: runnerName(HOST, ben, true), shared: true })).ran.map((r) => r.job);
    assert.deepEqual(ranA, ['anns']);
    assert.deepEqual(ranB, ['bens']);
    assert.ok(![...ranA, ...ranB].includes('everyone') && ![...ranA, ...ranB].includes('the-server'), 'a job naming nobody\'s runner runs for nobody, not for everybody');

    // Asked for by name, a job runs for the person who asked.
    const forced = await tick({ root: b.root, onecrew: [], store: null, home: b.home, now: () => NOW + 60_000, runner: runnerName(HOST, ben, true), shared: true }, ['everyone']);
    assert.deepEqual(forced.ran.map((r) => r.job), ['everyone']);

    // A default runner gives the unassigned job to one person.
    const c = clone(base, 'cara', jobs, 'build-box-ann');
    const ranC = (await tick({ root: c.root, onecrew: [], store: null, home: c.home, now: () => NOW, runner: 'build-box-ann', shared: true })).ran.map((r) => r.job).sort();
    assert.deepEqual(ranC, ['anns', 'everyone']);

    // On a laptop nothing changes: its host name runs its own jobs and the unassigned ones.
    const l = clone(base, 'laptop', jobs);
    const ranL = (await tick({ root: l.root, onecrew: [], store: null, home: l.home, now: () => NOW, runner: HOST })).ran.map((r) => r.job).sort();
    assert.deepEqual(ranL, ['everyone', 'the-server']);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('the schedule names each job that would run for nobody, with the command that gives it to you', async () => {
  const problems = sharedServerProblems({ jobs: [job('everyone'), job('also'), job('the-server', HOST), job('anns', 'build-box-ann')] }, 'build-box-ann', HOST);
  assert.equal(problems.length, 2);
  assert.match(problems[0]!, /^everyone, also name no runner, so on this shared server they run for nobody: onecrew schedule default-runner build-box-ann/);
  assert.match(problems[1]!, /^the-server is assigned to build-box, the server's own name.*onecrew schedule edit the-server --runner build-box-ann/);
  assert.match(sharedServerProblems({ jobs: [job('x')], defaultRunner: HOST }, 'build-box-ann', HOST).join('\n'), /default runner is build-box.*onecrew schedule default-runner build-box-ann/);
  assert.deepEqual(sharedServerProblems({ jobs: [job('x')], defaultRunner: 'build-box-ann' }, 'build-box-ann', HOST), []);

  const base = mkdtempSync(join(tmpdir(), 'onecrew-shared-'));
  const before = process.env.ONECREW_SHARED_DIR;
  try {
    const a = clone(base, 'ann', [job('everyone')]);
    const said: string[] = [];
    const io = { home: a.home, out: (t: string) => said.push(t), onecrew: [], now: () => NOW };
    process.env.ONECREW_SHARED_DIR = 'off';
    await scheduleCommand(['check'], a.root, io);
    assert.ok(!said.some((t) => t.startsWith('Warning')), 'a laptop: one machine, nothing to warn about');
    said.length = 0;
    process.env.ONECREW_SHARED_DIR = base;
    await scheduleCommand(['check', '--runner', 'build-box-ann'], a.root, io);
    assert.ok(said.some((t) => /^Warning: everyone names no runner, so on this shared server it runs for nobody: onecrew schedule default-runner build-box-ann/.test(t)), said.join('\n'));
  } finally {
    if (before === undefined) delete process.env.ONECREW_SHARED_DIR; else process.env.ONECREW_SHARED_DIR = before;
    rmSync(base, { recursive: true, force: true });
  }
});

test('doctor server says whether the machine is marked as shared, and names each person\'s runner and stranded jobs', () => {
  assert.match(machineProblems(null, 3).join('\n'), new RegExp(`3 people can sign in to this machine, but it is not marked as a shared server.*${MAKE_SHARED.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}`));
  assert.deepEqual(machineProblems('/var/lib/onecrew', 3), [], 'marked: nothing to fix');
  assert.deepEqual(machineProblems(null, 1), [], 'one person: a laptop or a single-user server');

  const base = mkdtempSync(join(tmpdir(), 'onecrew-shared-'));
  try {
    const home = join(base, 'ann');
    const data = join(home, '.local', 'state', 'onecrew');
    mkdirSync(data, { recursive: true });
    const repo = clone(base, 'ann-work', [job('everyone'), job('anns', 'build-box-ann')]);
    writeFileSync(join(data, 'workspaces.json'), JSON.stringify({ workspaces: [{ root: repo.root, companions: [], owner: ann.uid }] }));
    const stat = (p: string) => (p.startsWith(home) ? { uid: ann.uid, mode: 0o40700 } : null);
    const r = personReport({ ...ann, home }, { stat, shared: base, host: HOST });
    assert.equal(r.runner, 'build-box-ann');
    assert.match(r.problems.join('\n'), /ann, repo: everyone names no runner, so on this shared server it runs for nobody: onecrew schedule default-runner build-box-ann/);
    const laptop = personReport({ ...ann, home }, { stat, shared: null, host: HOST });
    assert.equal(laptop.runner, 'build-box');
    assert.doesNotMatch(laptop.problems.join('\n'), /runs for nobody/, 'not a shared server: nothing stranded');
  } finally { rmSync(base, { recursive: true, force: true }); }
});
