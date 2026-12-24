import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { desktopCommand, markRead, noteRun, readNotices, recentNotices, unread, wants } from '../src/core/schedule/notify.ts';
import { scheduleCommand } from '../src/core/schedule/cli.ts';
import { tick } from '../src/core/schedule/run.ts';
import { validate, type Job } from '../src/core/schedule/schedule.ts';

const NOW = Date.UTC(2026, 11, 6, 2, 0);
const job = (extra: Partial<Job> = {}): Job => ({ id: 'j', check: 'command', run: 'node -e 0', at: 'every 15m', ...extra });
const run = (outcome: 'passed' | 'found' | 'failed', startedAt = NOW, line = 'x') => ({ job: 'j', startedAt, ms: 1, outcome, exitCode: 0, tail: [line] });

test('what each setting tells: findings is silent on a clean run, failure only on failures, always on everything, never on nothing', () => {
  assert.deepEqual(['passed', 'found', 'failed', 'timeout', 'waiting'].map((o) => wants('findings', o as never)), [false, true, true, true, false]);
  assert.deepEqual(['passed', 'found', 'failed', 'timeout'].map((o) => wants('failure', o as never)), [false, false, true, true]);
  assert.equal(wants('always', 'passed'), true);
  assert.equal(wants('never', 'failed'), false);
});

test('a failing job is told once, not once per retry; a clean run of a findings-only job is silent; a new failure is told again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notice-'));
  try {
    assert.equal(noteRun(dir, job(), run('passed')), undefined, 'clean and silent');
    assert.ok(noteRun(dir, job(), run('failed', NOW, 'boom')));
    assert.equal(noteRun(dir, job(), run('failed', NOW + 15 * 60_000, 'boom')), undefined, 'the same failure, retried');
    assert.equal(noteRun(dir, job(), run('failed', NOW + 30 * 60_000, 'boom')), undefined);
    assert.ok(noteRun(dir, job(), run('failed', NOW + 31 * 60_000, 'a different failure')), 'another failure');
    assert.ok(noteRun(dir, job(), run('failed', NOW + 7 * 3_600_000, 'boom')), 'told again after six hours');
    assert.equal(readNotices(dir).length, 3);
    assert.equal(unread(dir), 3);
    assert.equal(markRead(dir), 3);
    assert.equal(unread(dir), 0);
    assert.equal(noteRun(dir, job({ notify: 'never' }), run('failed', NOW + 9 * 3_600_000, 'zzz')), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a desktop notification is asked for only when the job wants one, with the text made safe, and its failure does not fail the run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notice-'));
  try {
    const shown: string[][] = [];
    noteRun(dir, job(), run('failed', NOW, 'quiet one'), { desktop: (t, x) => shown.push([t, x]) });
    assert.equal(shown.length, 0, 'not asked for');
    noteRun(dir, job({ desktop: true }), run('failed', NOW + 1, 'loud one'), { desktop: (t, x) => shown.push([t, x]) });
    assert.equal(shown.length, 1);
    assert.match(shown[0]![1]!, /j: failed: loud one/);
    assert.ok(noteRun(dir, job({ desktop: true }), run('failed', NOW + 2, 'third'), { desktop: () => { throw new Error('no display'); } }), 'the notice is still left');
    assert.deepEqual(desktopCommand('a "b"', "c'd $e", 'linux'), ['notify-send', 'a  b ', 'c d  e']);
    assert.equal(desktopCommand('t', 'x', 'darwin')[0], 'osascript');
    assert.equal(desktopCommand('t', 'x', 'win32')[0], 'powershell.exe');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('tick leaves the notice, the command lists and clears it, and the settings are checked', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notice-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  try {
    writeFileSync(join(root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs: [{ id: 'bad', check: 'command', run: 'node -e "process.exit(3)"', at: 'every 15m' }] }));
    const said: string[] = [];
    await tick({ root, onecrew: [], store: null, home, now: () => NOW, out: (t) => said.push(t) }, undefined);
    assert.ok(said.some((t) => /^notice: bad: finished/.test(t)), said.join('|'));
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), onecrew: [], home };
    assert.equal(await scheduleCommand(['notices'], root, io), 0);
    assert.match(out.join('\n'), /^\* .*bad: finished/m);
    out.length = 0;
    await scheduleCommand(['notices', '--clear'], root, io);
    assert.match(out.join('\n'), /Marked 1 notice\(s\) as read/);
    assert.equal(await scheduleCommand(['add', 'a', '--agent', 'claude', '--prompt', 'p', '--budget', '1', '--at', 'daily 02:00', '--notify', 'sometimes'], root, io), 2);
    assert.equal(validate({ version: 1, jobs: [{ id: 'x', check: 'agent', agent: 'claude', prompt: 'p', at: 'daily 02:00', budgetUsd: 1, notify: 'odd' }] }).ok, false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the web list is the latest notices, newest first, and says which are unread', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-recent-'));
  try {
    assert.deepEqual(recentNotices(dir), [], 'no notices is an empty list, not an error');
    for (let i = 0; i < 5; i++) noteRun(dir, job({ id: `j${i}` }), { ...run('failed', NOW + i * 1000, `boom ${i}`), job: `j${i}` }, { desktop: () => undefined });
    const three = recentNotices(dir, 3);
    assert.deepEqual(three.map((n) => n.job), ['j4', 'j3', 'j2']);
    markRead(dir);
    noteRun(dir, job({ id: 'late' }), { ...run('failed', NOW + 9000, 'late'), job: 'late' }, { desktop: () => undefined });
    assert.deepEqual(recentNotices(dir, 2).map((n) => [n.job, n.read === true]), [['late', false], ['j4', true]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
