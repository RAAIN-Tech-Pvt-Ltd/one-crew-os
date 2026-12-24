import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { finish, powerCommand, requestCancel, type FinishSeams } from '../src/core/schedule/finish.ts';
import { scheduleCommand } from '../src/core/schedule/cli.ts';
import { stateDir } from '../src/core/schedule/run.ts';

const START = Date.UTC(2026, 11, 6, 2, 0);

function repo(jobs: unknown[]) {
  const home = mkdtempSync(join(tmpdir(), 'finish-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs }));
  return { home, root, done: () => rmSync(home, { recursive: true, force: true }) };
}
const cmd = (id: string) => ({ id, check: 'command', run: 'node -e 0', at: 'every 15m' });

/** A clock that only moves when the run sleeps, and a power command that is recorded and not run. */
function fakes() {
  const clock = { t: START };
  const powered: string[][] = [];
  const slept: number[] = [];
  const seams: FinishSeams = { sleep: async (ms) => { slept.push(ms); clock.t += ms; }, power: (c) => { powered.push(c); return { ok: true }; } };
  return { clock, powered, slept, seams };
}

test('the power command is the right one for each operating system and action', () => {
  assert.deepEqual(powerCommand('shutdown', 'win32'), ['shutdown', '/s', '/t', '0']);
  assert.deepEqual(powerCommand('hibernate', 'win32'), ['shutdown', '/h']);
  assert.deepEqual(powerCommand('sleep', 'win32').slice(0, 2), ['rundll32.exe', 'powrprof.dll,SetSuspendState']);
  assert.deepEqual(powerCommand('shutdown', 'linux'), ['systemctl', 'poweroff']);
  assert.deepEqual(powerCommand('sleep', 'linux'), ['systemctl', 'suspend']);
  assert.deepEqual(powerCommand('hibernate', 'linux'), ['systemctl', 'hibernate']);
  assert.deepEqual(powerCommand('sleep', 'darwin'), ['pmset', 'sleepnow']);
  assert.equal(powerCommand('shutdown', 'darwin')[0], 'osascript');
});

test('with nothing to wait for, finish runs the jobs, counts down, and then powers down once', async () => {
  const r = repo([cmd('a'), cmd('b')]);
  try {
    const f = fakes();
    const said: string[] = [];
    const out = await finish({ root: r.root, onecrew: [], store: null, home: r.home, now: () => f.clock.t, out: (t) => said.push(t) }, { ids: ['a', 'b'], then: 'shutdown', countdownS: 5, platform: 'linux' }, f.seams);
    assert.deepEqual(out.ran.map((x) => x.job).sort(), ['a', 'b']);
    assert.equal(out.powered, 'shutdown');
    assert.deepEqual(f.powered, [['systemctl', 'poweroff']]);
    assert.equal(f.slept.filter((x) => x === 1000).length, 5, 'a second at a time, so a cancel is heard within a second');
    assert.ok(said.some((t) => /will shutdown in 5 seconds\. Cancel from another terminal: onecrew schedule cancel-power/.test(t)));
  } finally { r.done(); }
});

test('without --then the computer is never touched', async () => {
  const r = repo([cmd('a')]);
  try {
    const f = fakes();
    const out = await finish({ root: r.root, onecrew: [], store: null, home: r.home, now: () => f.clock.t }, { ids: ['a'] }, f.seams);
    assert.equal(out.powered, undefined);
    assert.deepEqual(f.powered, []);
    assert.equal(out.reason, 'done');
  } finally { r.done(); }
});

test('a cancel during the countdown leaves the computer on', async () => {
  const r = repo([cmd('a')]);
  try {
    const f = fakes();
    const deps = { root: r.root, onecrew: [], store: null, home: r.home, now: () => f.clock.t };
    let seconds = 0;
    const seams: FinishSeams = { ...f.seams, sleep: async (ms) => { f.clock.t += ms; if (ms === 1000 && ++seconds === 3) requestCancel(deps); } };
    const out = await finish(deps, { ids: ['a'], then: 'sleep', countdownS: 10 }, seams);
    assert.equal(out.cancelled, true);
    assert.equal(out.powered, undefined);
    assert.deepEqual(f.powered, []);
    assert.equal(seconds, 3, 'it stopped counting as soon as it was asked');
  } finally { r.done(); }
});

test('a power command that fails is reported, and the run does not claim it powered down', async () => {
  const r = repo([cmd('a')]);
  try {
    const f = fakes();
    const said: string[] = [];
    const out = await finish({ root: r.root, onecrew: [], store: null, home: r.home, now: () => f.clock.t, out: (t) => said.push(t) }, { ids: ['a'], then: 'hibernate', countdownS: 1, platform: 'linux' }, { ...f.seams, power: () => ({ ok: false, message: 'Hibernation not available' }) });
    assert.equal(out.powered, undefined);
    assert.match(out.reason, /the hibernate command failed/);
    assert.ok(said.some((t) => /could not hibernate: Hibernation not available/.test(t)));
  } finally { r.done(); }
});

test('a job still waiting for a limit at the deadline keeps the computer on', async () => {
  const r = repo([cmd('a')]);
  try {
    const f = fakes();
    const d = { root: r.root, onecrew: [], store: null, home: r.home, now: () => f.clock.t };
    mkdirSync(stateDir(r.root, r.home), { recursive: true });
    // A run that is waiting for a reset five hours from now, with a worktree the schedule does not need to touch here.
    const wait = (until: number) => writeFileSync(join(stateDir(r.root, r.home), 'waiting.json'), JSON.stringify({ agent: { dir: join(r.home, 'wt'), branch: 'onecrew/x', until, attempts: 1 } }));
    writeFileSync(join(r.root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs: [{ id: 'agent', check: 'agent', agent: 'claude', prompt: 'x', at: 'daily 02:00', budgetUsd: 1 }] }));
    wait(START + 5 * 3_600_000);
    const said: string[] = [];
    const out = await finish({ ...d, out: (t) => said.push(t) }, { ids: ['agent'], then: 'shutdown', deadlineHours: 1, platform: 'linux' }, f.seams);
    assert.deepEqual(out.waiting, ['agent']);
    assert.equal(out.powered, undefined);
    assert.deepEqual(f.powered, []);
    assert.match(out.reason, /still waiting at the deadline/);
    assert.ok(said.some((t) => /the computer stays on so they can continue/.test(t)));
    assert.ok(f.clock.t <= START + 3_600_000 + 1000, 'it did not sleep past the deadline');
  } finally { r.done(); }
});

test('the command: finish needs known jobs and a known power action, and cancel-power is accepted', async () => {
  const r = repo([cmd('a')]);
  try {
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), onecrew: [], home: r.home };
    assert.equal(await scheduleCommand(['finish', 'nope'], r.root, io), 2);
    assert.match(out.join(' '), /no job named nope/);
    out.length = 0;
    assert.equal(await scheduleCommand(['finish', 'a', '--then', 'explode'], r.root, io), 2);
    assert.match(out.join(' '), /--then is shutdown, sleep, hibernate/);
    out.length = 0;
    assert.equal(await scheduleCommand(['finish', 'a'], r.root, io), 0);
    assert.match(out.join('\n'), /done: 1 run\(s\), 0 failed/);
    out.length = 0;
    assert.equal(await scheduleCommand(['cancel-power'], r.root, io), 0);
  } finally { r.done(); }
});
