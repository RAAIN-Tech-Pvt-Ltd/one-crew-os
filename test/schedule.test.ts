import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDue, lastSlot, nextSlot, parseCadence, toCron, validate } from '../src/core/schedule/schedule.ts';

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);

test('schedules are written the way people say them, and anything else is refused with the reason', () => {
  assert.deepEqual(parseCadence('hourly'), { kind: 'interval', minutes: 60 });
  assert.deepEqual(parseCadence('every 30m'), { kind: 'interval', minutes: 30 });
  assert.deepEqual(parseCadence('Daily 02:00'), { kind: 'daily', hour: 2, minute: 0, weekdaysOnly: false });
  assert.deepEqual(parseCadence('weekly monday 08:30'), { kind: 'weekly', day: 1, hour: 8, minute: 30 });
  assert.deepEqual(parseCadence('monthly 1 03:00'), { kind: 'monthly', date: 1, hour: 3, minute: 0 });
  for (const [bad, why] of [['every 5m', /15 minutes/], ['daily 25:00', /HH:MM/], ['monthly 31 01:00', /1 to 28/], ['weekly funday 01:00', /day/], ['now', /not a schedule/]] as const) {
    assert.throws(() => parseCadence(bad), why);
  }
});

test('a job runs once for its latest time, however many times the computer slept through', () => {
  const daily = parseCadence('daily 02:00');
  assert.deepEqual(lastSlot(daily, at(2026, 11, 28, 1, 59)), at(2026, 11, 27, 2, 0));
  assert.deepEqual(lastSlot(daily, at(2026, 11, 28, 2, 0)), at(2026, 11, 28, 2, 0));
  const created = at(2026, 11, 20, 12).getTime();
  // Asleep from the 24th to the 28th: one run is due, not four.
  assert.equal(isDue(daily, at(2026, 11, 28, 9), at(2026, 11, 24, 2, 1).getTime(), created), true);
  assert.equal(isDue(daily, at(2026, 11, 28, 9), at(2026, 11, 28, 2, 3).getTime(), created), false);
  // A job added after today's time first runs tomorrow.
  assert.equal(isDue(daily, at(2026, 11, 28, 9), undefined, at(2026, 11, 28, 8).getTime()), false);
  const weekdays = parseCadence('weekdays 09:00');
  assert.deepEqual(lastSlot(weekdays, at(2026, 11, 29, 12)), at(2026, 11, 27, 9), 'Sunday looks back to Friday');
  assert.deepEqual(lastSlot(parseCadence('every 6h'), at(2026, 11, 28, 13, 5)), at(2026, 11, 28, 12));
  assert.deepEqual(nextSlot(parseCadence('weekly mon 08:00'), at(2026, 11, 28, 12)), at(2026, 11, 30, 8));
});

test('cron lines are in UTC and keep the local times; what cron cannot say is refused', () => {
  // Kathmandu is UTC+05:45.
  assert.equal(toCron(parseCadence('daily 02:00'), 345), '15 20 * * *');
  assert.equal(toCron(parseCadence('weekly mon 02:00'), 345), '15 20 * * 0', 'Monday 02:00 there is Sunday evening in UTC');
  assert.equal(toCron(parseCadence('weekdays 09:00'), 345), '15 3 * * 1,2,3,4,5');
  assert.equal(toCron(parseCadence('every 30m'), 345), '*/30 * * * *');
  assert.equal(toCron(parseCadence('every 6h'), 0), '0 0-23/6 * * *');
  assert.equal(toCron(parseCadence('monthly 1 09:00'), 345), '15 3 1 * *');
  assert.throws(() => toCron(parseCadence('monthly 1 02:00'), 345), /another day in UTC/);
  assert.throws(() => toCron(parseCadence('every 45m'), 0), /divide an hour/);
});

test('a schedule file is checked whole, and every problem is named', () => {
  assert.equal(validate({ version: 1, jobs: [{ id: 'nightly', check: 'audit', at: 'daily 02:00' }] }).ok, true);
  const r = validate({ version: 1, jobs: [
    { id: 'Bad Id', check: 'audit', at: 'daily 02:00' },
    { id: 'x', check: 'nope', at: 'whenever' },
    { id: 'x', check: 'command', at: 'hourly' },
    { id: 'fix', check: 'audit', at: 'hourly', mode: 'propose' },
  ] });
  assert.equal(r.ok, false);
  const text = r.ok ? '' : r.problems.join('\n');
  for (const word of ['lowercase', 'check must be', 'not a schedule', 'used twice', 'needs "run"', 'only an agent job can propose']) assert.ok(text.includes(word), word);
});

// ---- running jobs, in a real repository ----
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync as write, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installStandards } from '../src/core/standards/install.ts';
import { defaultOptions } from '../src/core/standards/options.ts';
import { storeFor } from '../src/core/work/brief.ts';
import { history, stateDir, tick, writeSchedule } from '../src/core/schedule/run.ts';
import { workflow } from '../src/core/schedule/export.ts';
import { planInstall } from '../src/core/schedule/install.ts';

const onecrew = [process.execPath, join(process.cwd(), 'bin', 'onecrew.js')];

function repoWithKit(): { root: string; home: string } {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-sched-'));
  execFileSync('git', ['init', '-q', root]);
  installStandards(root, { ...defaultOptions('demo'), agentPointers: false }, { actions: {} });
  storeFor(root, null).mutate('test', { kind: 'add', text: 'init' }, () => undefined);
  return { root, home: mkdtempSync(join(tmpdir(), 'onecrew-sched-home-')) };
}

test('a finding files one work item per job, and later findings add to it instead of piling up', async () => {
  const { root, home } = repoWithKit();
  writeSchedule(root, { version: 1, jobs: [
    { id: 'broken', check: 'command', run: 'node -e "console.log(\'FAIL something broke\'); process.exit(1)"', at: 'hourly' },
    { id: 'fine', check: 'command', run: 'node -e "process.exit(0)"', at: 'hourly' },
  ] });
  const store = storeFor(root, null);
  const first = await tick({ root, onecrew, store, home }, ['broken', 'fine']);
  assert.deepEqual(first.ran.map((r) => [r.job, r.outcome]), [['broken', 'found'], ['fine', 'passed']]);
  const item = first.ran[0]?.item;
  assert.ok(item, 'a work item was filed');
  const second = await tick({ root, onecrew, store, home }, ['broken']);
  assert.equal(second.ran[0]?.item, item, 'the same item, not a new one');
  const items = Object.values(store.load().items).filter((i) => i.labels.includes('schedule:broken'));
  assert.equal(items.length, 1);
  assert.match(readFileSync(store.itemPath(item), 'utf8'), /FAIL something broke[\s\S]*FAIL something broke/);
  assert.equal(history(root, 10, home).length, 3);
});

test('a tick runs only what is due, once, and a second tick at the same time runs nothing', async () => {
  const { root, home } = repoWithKit();
  writeSchedule(root, { version: 1, jobs: [{ id: 'hourly-ok', check: 'command', run: 'node -e "0"', at: 'hourly' }] });
  const t0 = new Date(2026, 10, 28, 10, 30).getTime();
  const deps = { root, onecrew, store: storeFor(root, null), home };
  assert.equal((await tick({ ...deps, now: () => t0 })).ran.length, 0, 'first seen at 10:30: the 10:00 run is before it');
  assert.equal((await tick({ ...deps, now: () => t0 + 31 * 60_000 })).ran.length, 1, '11:01: the 11:00 run is due');
  assert.equal((await tick({ ...deps, now: () => t0 + 40 * 60_000 })).ran.length, 0, 'and it runs once');
  // Asleep until 15:10: one catch-up run, not four.
  assert.equal((await tick({ ...deps, now: () => t0 + 280 * 60_000 })).ran.length, 1);
});

test('only one tick runs at a time', async () => {
  const { root, home } = repoWithKit();
  writeSchedule(root, { version: 1, jobs: [{ id: 'x', check: 'command', run: 'node -e "0"', at: 'hourly' }] });
  mkdirSync(stateDir(root, home), { recursive: true });
  write(join(stateDir(root, home), 'lock'), '1');
  assert.equal((await tick({ root, onecrew, store: null, home }, ['x'])).skipped, 'locked');
});

test('a onecrew check runs as a job', async () => {
  const { root, home } = repoWithKit();
  writeSchedule(root, { version: 1, jobs: [
    { id: 'todos', check: 'todos', at: 'daily 02:00' },
  ] });
  const r = await tick({ root, onecrew, store: null, home }, ['todos']);
  assert.equal(r.ran[0]?.outcome, 'passed', r.ran[0]?.tail.join('\n'));
});

test('the workflow runs each job at its time, and the install plan runs the tick every 15 minutes', () => {
  const text = workflow({ version: 1, jobs: [
    { id: 'nightly', check: 'audit', at: 'daily 02:00' }, { id: 'also-nightly', check: 'todos', at: 'daily 02:00' },
    { id: 'off', check: 'audit', at: 'hourly', paused: true },
  ] }, { offsetMinutes: 0, install: { kind: 'repository', command: 'node bin/onecrew.js' } });
  assert.match(text, /- cron: '0 2 \* \* \*'/);
  assert.match(text, /'0 2 \* \* \*'\) jobs="nightly also-nightly"/);
  assert.doesNotMatch(text, /off/);
  assert.match(text, /node bin\/onecrew\.js schedule run --ci \$jobs/);
  const target = { root: '/r/My Repo', node: '/usr/bin/node', entry: '/opt/onecrew/bin/onecrew.js', stateDir: '/s', home: '/h' };
  const win = planInstall({ ...target, platform: 'win32', root: String.raw`C:\Code\My Repo`, node: String.raw`C:\Program Files\nodejs\node.exe`, entry: String.raw`C:\oc\bin\onecrew.js`, stateDir: String.raw`C:\s` });
  assert.deepEqual(win.commands[0], ['schtasks', '/Create', '/F', '/TN', win.name, '/XML', String.raw`C:\s\task.xml`]);
  const xml = win.files[0]?.text ?? '';
  assert.equal(win.files[0]?.utf16, true, 'Task Scheduler reads its XML as UTF-16');
  // No window, no shell between Task Scheduler and node, and the tick writes its own log.
  assert.ok(xml.includes(String.raw`<Command>conhost.exe</Command><Arguments>--headless "C:\Program Files\nodejs\node.exe" C:\oc\bin\onecrew.js -C "C:\Code\My Repo" schedule tick --log C:\s\tick.log</Arguments>`), xml);
  for (const setting of ['<Interval>PT15M</Interval>', '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>', '<StartWhenAvailable>true</StartWhenAvailable>', '<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>', '<LogonType>InteractiveToken</LogonType>']) {
    assert.ok(xml.includes(setting), setting);
  }
  const mac = planInstall({ ...target, platform: 'darwin' });
  assert.match(mac.files[0]?.text ?? '', /<key>StartInterval<\/key><integer>900<\/integer>/);
  const sysd = planInstall({ ...target, platform: 'linux', systemdUser: true });
  assert.match(sysd.files[1]?.text ?? '', /OnCalendar=\*:0\/15\nPersistent=true/);
  const cron = planInstall({ ...target, platform: 'linux', systemdUser: false });
  assert.match(cron.cronLine ?? '', /^\*\/15 \* \* \* \* \/usr\/bin\/node \/opt\/onecrew\/bin\/onecrew\.js -C "\/r\/My Repo" schedule tick >> "\/s\/tick\.log" 2>&1 # onecrew-schedule /);
});

test('a credential a job prints never reaches the run history', async () => {
  const { root, home } = repoWithKit();
  const key = 'sk-' + 'abcdefghijklmnop1234';
  writeSchedule(root, { version: 1, jobs: [{ id: 'leaky', check: 'command', run: `node -e "console.log('FAIL key ${key}'); process.exit(1)"`, at: 'hourly' }] });
  await tick({ root, onecrew, store: null, home }, ['leaky']);
  const raw = readFileSync(join(stateDir(root, home), 'history.jsonl'), 'utf8');
  assert.ok(!raw.includes(key));
  assert.match(raw, /\[redacted\]/);
});
