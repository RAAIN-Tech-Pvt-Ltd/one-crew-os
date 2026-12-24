// Runners of one schedule: no job runs twice at once, the history says where each ran, and local runners have no cap.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { history, tick, writeSchedule } from '../src/core/schedule/run.ts';
import { installStandards } from '../src/core/standards/install.ts';
import { defaultOptions } from '../src/core/standards/options.ts';
import { storeFor } from '../src/core/work/brief.ts';
import type { Job } from '../src/core/schedule/schedule.ts';

const onecrew = [process.execPath, join(process.cwd(), 'bin', 'onecrew.js')];

function repo(): { root: string; home: string } {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-runners-'));
  execFileSync('git', ['init', '-q', root]);
  installStandards(root, { ...defaultOptions('demo'), agentPointers: false }, { actions: {} });
  storeFor(root, null).mutate('test', { kind: 'add', text: 'init' }, () => undefined);
  return { root, home: mkdtempSync(join(tmpdir(), 'onecrew-runners-home-')) };
}

const T0 = new Date(2026, 10, 28, 10, 30).getTime();
const job = (id: string, extra: Partial<Job> = {}): Job => ({ id, check: 'command', run: 'node -e "0"', at: 'hourly', ...extra });

test('two runners on one schedule never run a job at the same time, and a job named for one runner is not run by the other', async () => {
  const { root, home } = repo();
  writeSchedule(root, { version: 1, jobs: [job('slow', { run: 'node -e "setTimeout(() => {}, 1500)"', runner: 'one' }), job('theirs', { runner: 'two' })] });
  const base = { root, onecrew, store: storeFor(root, null), home };
  await tick({ ...base, runner: 'one', now: () => T0 });
  const later = T0 + 61 * 60_000;
  const first = tick({ ...base, runner: 'one', now: () => later });
  await new Promise((r) => setTimeout(r, 400));
  const second = await tick({ ...base, runner: 'two', now: () => later });
  assert.equal(second.skipped, 'locked', 'the second runner starts nothing while the first is mid-run');
  assert.deepEqual(second.ran, []);
  const done = await first;
  assert.deepEqual(done.ran.map((r) => r.job), ['slow'], "runner one runs its own job and not runner two's");
  const after = await tick({ ...base, runner: 'two', now: () => later + 1000 });
  assert.deepEqual(after.ran.map((r) => r.job), ['theirs'], 'once the lock is free, runner two runs its own job');
});

test('the history says which runner ran each job', async () => {
  const { root, home } = repo();
  writeSchedule(root, { version: 1, jobs: [job('a', { runner: 'server-1' }), job('b', { runner: 'laptop' })] });
  const base = { root, onecrew, store: storeFor(root, null), home };
  await tick({ ...base, runner: 'server-1', now: () => T0 });
  await tick({ ...base, runner: 'server-1', now: () => T0 + 61 * 60_000 });
  await tick({ ...base, runner: 'laptop', now: () => T0 + 62 * 60_000 });
  const ran = history(root, 20, home).map((r) => [r.job, r.runner]);
  assert.deepEqual(ran, [['a', 'server-1'], ['b', 'laptop']]);
});

test('twenty local automations on the free plan all run: nothing caps a local runner', async () => {
  const { root, home } = repo();
  writeSchedule(root, { version: 1, jobs: Array.from({ length: 20 }, (_, i) => job(`local-${i}`)) });
  const base = { root, onecrew, store: storeFor(root, null), home, runner: 'local' };
  await tick({ ...base, now: () => T0 });
  const r = await tick({ ...base, now: () => T0 + 61 * 60_000 });
  assert.equal(r.ran.length, 20);
  assert.ok(r.ran.every((x) => x.outcome === 'passed'));
});
