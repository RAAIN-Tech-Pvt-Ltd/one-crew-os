import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inQuiet, parseQuiet, quietEnds } from '../src/core/schedule/quiet.ts';
import { stateDir, tick } from '../src/core/schedule/run.ts';
import { validate } from '../src/core/schedule/schedule.ts';
import { scheduleCommand } from '../src/core/schedule/cli.ts';

// 2026-12-07 is a Monday; 2026-12-12 a Saturday. Local time, like the schedule.
const at = (day: number, h: number, m = 0): Date => new Date(2026, 11, day, h, m);

test('quiet hours are read and tested in local time, with weekdays, a window across midnight, and the end named', () => {
  assert.deepEqual(parseQuiet('weekdays 09:00-17:30'), { weekdaysOnly: true, from: 540, to: 1050 });
  for (const bad of ['9-5', '09:00-09:00', 'weekdays', '25:00-26:00']) assert.throws(() => parseQuiet(bad), /quiet hours|starts and ends/, bad);
  assert.equal(inQuiet('09:00-17:00', at(7, 9, 0)), true);
  assert.equal(inQuiet('09:00-17:00', at(7, 16, 59)), true);
  assert.equal(inQuiet('09:00-17:00', at(7, 17, 0)), false, 'the end is the first free minute');
  assert.equal(inQuiet('weekdays 09:00-17:00', at(12, 10)), false, 'a Saturday');
  assert.equal(inQuiet('weekdays 09:00-17:00', at(7, 10)), true);
  assert.equal(inQuiet('22:00-06:00', at(7, 23)), true);
  assert.equal(inQuiet('22:00-06:00', at(8, 5, 59)), true);
  assert.equal(inQuiet('22:00-06:00', at(8, 6)), false);
  assert.equal(inQuiet('weekdays 22:00-06:00', at(13, 2)), false, 'Sunday 02:00 belongs to Saturday night');
  assert.equal(inQuiet('weekdays 22:00-06:00', at(8, 2)), true, 'Tuesday 02:00 belongs to Monday night');
  assert.equal(quietEnds('09:00-17:00', at(7, 10))!.getHours(), 17);
  assert.equal(quietEnds('22:00-06:00', at(7, 23))!.getDate(), 8);
  assert.equal(quietEnds('09:00-17:00', at(7, 8)), undefined);
});

test('a job with quiet hours does not start or continue inside them, starts after, and a run asked for by name still runs', async () => {
  const home = mkdtempSync(join(tmpdir(), 'quiet-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  try {
    writeFileSync(join(root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs: [{ id: 'night', check: 'command', run: 'node -e 0', at: 'every 15m', quiet: 'weekdays 09:00-17:00' }] }));
    const said: string[] = [];
    const deps = (now: Date) => ({ root, onecrew: [], store: null, home, now: () => now.getTime(), out: (t: string) => said.push(t) });
    await tick(deps(at(7, 8, 0)), []);
    const first = await tick(deps(at(7, 10, 0)), undefined);
    assert.deepEqual(first.ran, [], 'inside the hours');
    assert.ok(said.some((t) => /night: quiet hours weekdays 09:00-17:00, waits until 17:00/.test(t)));
    const asked = await tick(deps(at(7, 10, 30)), ['night']);
    assert.deepEqual(asked.ran.map((r) => r.job), ['night'], 'named by the person');
    const after = await tick(deps(at(7, 17, 15)), undefined);
    assert.deepEqual(after.ran.map((r) => r.job), ['night'], 'free again');
    assert.ok(stateDir(root, home));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the setting is checked, taken by the command, and removed with off', async () => {
  const home = mkdtempSync(join(tmpdir(), 'quiet-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  try {
    assert.equal(validate({ version: 1, jobs: [{ id: 'x', check: 'agent', agent: 'claude', prompt: 'p', at: 'daily 02:00', budgetUsd: 1, quiet: 'noon' }] }).ok, false);
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), onecrew: [], home };
    assert.equal(await scheduleCommand(['add', 'a', '--agent', 'claude', '--prompt', 'p', '--budget', '1', '--at', 'daily 02:00', '--quiet', 'weekdays 09:00-17:00'], root, io), 0);
    assert.match(readFileSync(join(root, '.onecrew', 'schedule.json'), 'utf8'), /"quiet": ?"weekdays 09:00-17:00"/);
    assert.equal(await scheduleCommand(['edit', 'a', '--quiet', 'off'], root, io), 0);
    assert.doesNotMatch(readFileSync(join(root, '.onecrew', 'schedule.json'), 'utf8'), /quiet/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
