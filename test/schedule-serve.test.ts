import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { history, tick } from '../src/core/schedule/run.ts';
import { serve } from '../src/core/schedule/serve.ts';
import { scheduleWarnings, validate, type Job } from '../src/core/schedule/schedule.ts';
import { scheduleCommand } from '../src/core/schedule/cli.ts';

function repo(jobs: Job[]) {
  const home = mkdtempSync(join(tmpdir(), 'serve-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs }));
  return { home, root, done: () => rmSync(home, { recursive: true, force: true }) };
}
const job = (id: string, runner?: string): Job => ({ id, check: 'command', run: 'node -e 0', at: 'every 15m', ...(runner ? { runner } : {}) });
const NOW = Date.UTC(2026, 11, 6, 12, 30);

test('a job named for another runner is left alone, and the history says which runner ran each job', async () => {
  const r = repo([job('mine', 'home-pc'), job('theirs', 'office-server'), job('anyone')]);
  try {
    const base = { root: r.root, onecrew: [], store: null, home: r.home, now: () => NOW };
    const a = await tick({ ...base, runner: 'home-pc' });
    assert.deepEqual(a.ran.map((x) => x.job).sort(), ['anyone', 'mine'], 'its own and the unassigned ones');
    assert.ok(a.ran.every((x) => x.runner === 'home-pc'));
    const other = repo([job('mine', 'home-pc'), job('theirs', 'office-server')]);
    try {
      const b = await tick({ root: other.root, onecrew: [], store: null, home: other.home, now: () => NOW, runner: 'office-server' });
      assert.deepEqual(b.ran.map((x) => x.job), ['theirs'], 'the other runner runs only its own');
      assert.equal(history(other.root, 20, other.home)[0]!.runner, 'office-server');
    } finally { other.done(); }
    assert.equal(validate({ version: 1, jobs: [{ ...job('x'), runner: 'Bad Name' }] }).ok, false, 'a runner name is checked');
  } finally { r.done(); }
});

test('with a default runner, a job naming no runner runs on that runner alone, and the schedule warns until one is set', async () => {
  const jobs = [job('mine', 'home-pc'), job('theirs', 'office-server'), job('anyone')];
  const warned = scheduleWarnings({ version: 1, jobs });
  assert.equal(warned.length, 1);
  assert.match(warned[0]!, /anyone names no runner.*home-pc, office-server.*default-runner/);
  assert.deepEqual(scheduleWarnings({ version: 1, jobs: [job('a'), job('b')] }), [], 'one machine and no runner names: nothing to warn about');
  assert.deepEqual(scheduleWarnings({ version: 1, jobs, defaultRunner: 'home-pc' }), []);
  assert.equal(validate({ version: 1, jobs, defaultRunner: 'Bad Name' }).ok, false, 'the default runner name is checked');
  const one = repo(jobs);
  const two = repo(jobs);
  try {
    for (const r of [one, two]) {
      const said: string[] = [];
      const io = { home: r.home, out: (t: string) => said.push(t), onecrew: [], now: () => NOW };
      await scheduleCommand(['check'], r.root, io);
      assert.ok(said.some((t) => t.startsWith('Warning: Job anyone')), said.join('\n'));
      said.length = 0;
      await scheduleCommand(['default-runner', 'office-server'], r.root, io);
      assert.ok(said.some((t) => t.includes('now run only on office-server')));
      said.length = 0;
      await scheduleCommand(['check'], r.root, io);
      assert.ok(!said.some((t) => t.startsWith('Warning')), said.join('\n'));
    }
    const a = await tick({ root: one.root, onecrew: [], store: null, home: one.home, now: () => NOW, runner: 'home-pc' });
    const b = await tick({ root: two.root, onecrew: [], store: null, home: two.home, now: () => NOW, runner: 'office-server' });
    assert.deepEqual(a.ran.map((x) => x.job), ['mine'], 'home-pc no longer runs the unassigned job');
    assert.deepEqual(b.ran.map((x) => x.job).sort(), ['anyone', 'theirs'], 'the default runner runs it');
    const said: string[] = [];
    await scheduleCommand(['default-runner', 'off'], one.root, { home: one.home, out: (t: string) => said.push(t), onecrew: [], now: () => NOW });
    assert.ok(said.some((t) => t.startsWith('Warning')), 'turning it off brings the warning back');
  } finally { one.done(); two.done(); }
});

test('there is no limit on local jobs: twenty run on one machine', async () => {
  const r = repo(Array.from({ length: 20 }, (_, i) => job(`job-${i}`)));
  try {
    const out = await tick({ root: r.root, onecrew: [], store: null, home: r.home, now: () => NOW, runner: 'box' });
    assert.equal(out.ran.length, 20);
    assert.ok(out.ran.every((x) => x.outcome === 'passed'));
  } finally { r.done(); }
});

test('serve keeps running rounds until it is stopped, a broken schedule file does not end it, and results are sent on after each round that ran', async () => {
  const r = repo([job('a')]);
  try {
    const controller = new AbortController();
    const said: string[] = [];
    let rounds = 0;
    let sent = 0;
    const sleep = async (): Promise<void> => {
      rounds += 1;
      if (rounds === 1) writeFileSync(join(r.root, '.onecrew', 'schedule.json'), '{ not json');
      if (rounds === 2) writeFileSync(join(r.root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs: [job('a')] }));
      if (rounds >= 3) controller.abort();
    };
    const total = await serve({ root: r.root, onecrew: [], store: null, home: r.home, now: () => NOW + rounds * 20 * 60_000, out: (t) => said.push(t), runner: 'box' }, 1000, controller.signal, sleep, () => { sent += 1; });
    assert.equal(total, 3);
    assert.ok(said.some((t) => /ERROR: .*schedule\.json is not valid JSON/.test(t)), 'the broken file is reported');
    assert.ok(history(r.root, 20, r.home).length >= 2, 'it ran before the break and again after the fix');
    assert.equal(sent, 2, 'the role relay is written after the two rounds that ran a job, not after the broken one');
  } finally { r.done(); }
});
