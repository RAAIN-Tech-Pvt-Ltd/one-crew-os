import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee } from '../src/core/company/people.ts';
import { timeCommand, type Io } from '../src/core/company/time-cli.ts';
import { atLocal, localDate, mondayOf, weekOf } from '../src/core/company/time.ts';

const TZ = 'Asia/Kathmandu';
const at = (iso: string): Io => ({ now: new Date(iso), tz: TZ });

function company(): { root: string; home: string; run: (verb: 'clockin' | 'clockout' | 'timesheet', args: string, when: string) => { text: string; code: number } } {
  const root = mkdtempSync(join(tmpdir(), 'crew-time-'));
  const home = mkdtempSync(join(tmpdir(), 'crew-time-home-'));
  addEmployee(root, { id: 'dana', githubId: 1, login: 'dana', email: 'dana@acme.test', department: 'finance', position: 'CEO', authority: 'company_owner' });
  addEmployee(root, { id: 'lee', githubId: 2, login: 'lee', email: 'lee@acme.test', department: 'engineering', position: 'Engineer', authority: 'employee', manager: 'dana' });
  addEmployee(root, { id: 'kim', githubId: 3, login: 'kim', email: 'kim@acme.test', department: 'engineering', position: 'Lead', authority: 'department_lead' });
  addEmployee(root, { id: 'pat', githubId: 4, login: 'pat', email: 'pat@acme.test', department: 'engineering', position: 'Engineer', authority: 'employee' });
  addEmployee(root, { id: 'sam', githubId: 5, login: 'sam', email: 'sam@acme.test', department: 'finance', position: 'Lead', authority: 'department_lead' });
  const run = (verb: 'clockin' | 'clockout' | 'timesheet', args: string, when: string) => {
    const r = timeCommand(verb, args.match(/"[^"]*"|\S+/g)?.map((a) => a.replace(/^"|"$/g, '')) ?? [], root, { ...at(when), home, env: {} });
    return { text: r.lines.join('\n'), code: r.code };
  };
  return { root, home, run };
}

// Tuesday 15 December 2026, 08:45 in Kathmandu (UTC+05:45); the week starts Monday the 14th.
const TUE = '2026-12-15T03:00:00Z';
const TUE_LATER = '2026-12-15T11:30:00Z';

test('a week runs Monday to Sunday in the zone the session was recorded in', () => {
  const late = new Date('2026-12-20T20:00:00Z'); // Sunday evening in London, early Monday in Kathmandu
  assert.equal(localDate(late, 'Europe/London'), '2026-12-20');
  assert.equal(localDate(late, TZ), '2026-12-21');
  assert.equal(mondayOf(localDate(late, 'Europe/London')), '2026-12-14');
  assert.equal(mondayOf(localDate(late, TZ)), '2026-12-21');
  assert.equal(atLocal('2026-12-15', '17:30', TZ).toISOString(), '2026-12-15T11:45:00.000Z');
});

test('time records need a registry and a verified person, and are kept outside the repository', () => {
  const bare = mkdtempSync(join(tmpdir(), 'crew-time-bare-'));
  assert.match(timeCommand('clockin', ['--as', 'lee'], bare, { ...at(TUE), home: bare }).lines.join(), /no employee registry/);
  const { root, home, run } = company();
  assert.match(run('clockin', '', TUE).text, /needs --as/);
  assert.match(run('clockin', '--as nobody', TUE).text, /nobody is not an active employee/);
  const r = run('clockin', '--project web --as lee', TUE);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /clocked in at 08:45 \(Asia\/Kathmandu, this computer's clock\) on web/);
  assert.ok(readdirSync(join(home, 'records')).some((f) => f.endsWith('.sqlite')));
  assert.ok(!existsSync(join(root, '.onecrew', 'records')));
});

test('a second clock-in is refused while a session is open, and clock-out records the hours', () => {
  const { run } = company();
  run('clockin', '--as lee', TUE);
  const again = run('clockin', '--as lee', '2026-12-15T04:00:00Z');
  assert.equal(again.code, 1);
  assert.match(again.text, /already clocked in since 08:45 on 2026-12-15/);
  const out = run('clockout', '--as lee', TUE_LATER);
  assert.equal(out.code, 0, out.text);
  assert.match(out.text, /clocked out at 17:15: 8h 30m since 08:45/);
  assert.match(run('clockout', '--as lee', TUE_LATER).text, /not clocked in/);
  const week = run('timesheet', '--as lee', TUE_LATER).text;
  assert.match(week, /lee, week of 2026-12-14: 8h 30m, open/);
  assert.match(week, /2026-12-15 {2}08:45-17:15 {2}8h 30m/);
});

test('a session over 24 hours is refused at clock-out and closed by a correction with a reason', () => {
  const { run } = company();
  run('clockin', '--as lee', TUE);
  const late = run('clockout', '--as lee', '2026-12-16T05:00:00Z');
  assert.equal(late.code, 1);
  assert.match(late.text, /more than 24 hours ago/);
  const id = late.text.match(/session (\S+) started/)![1]!;
  assert.match(run('timesheet', `correct ${id} --out 17:00`, '2026-12-16T05:00:00Z').text, /needs --as|needs --reason/);
  assert.match(run('timesheet', `correct ${id} --out 07:00 --reason "forgot" --as lee`, '2026-12-16T05:00:00Z').text, /at or before it starts/);
  const fixed = run('timesheet', `correct ${id} --out 17:00 --reason "forgot to clock out" --as lee`, '2026-12-16T05:00:00Z');
  assert.equal(fixed.code, 0, fixed.text);
  assert.match(fixed.text, /now 08:45-17:00, 8h 15m/);
  assert.match(run('timesheet', 'status --as lee', '2026-12-16T05:00:00Z').text, /not clocked in/);
});

test('a week is submitted only when closed and with hours, and approved only by someone allowed to', () => {
  const { run } = company();
  assert.match(run('timesheet', 'submit --as lee', TUE).text, /no recorded hours/);
  run('clockin', '--as lee', TUE);
  assert.match(run('timesheet', 'submit --as lee', TUE_LATER).text, /still open/);
  run('clockout', '--as lee', TUE_LATER);
  const sub = run('timesheet', 'submit --as lee', TUE_LATER);
  assert.equal(sub.code, 0, sub.text);
  assert.match(sub.text, /submitted the week of 2026-12-14: 8h 30m/);
  assert.match(run('clockin', '--as lee', '2026-12-16T03:00:00Z').text, /is submitted, so clocking in/);

  const self = run('timesheet', 'approve lee --as lee', TUE_LATER);
  assert.match(self.text, /nobody approves their own timesheet; dana, their manager, can/);
  assert.match(run('timesheet', 'approve lee --as pat', TUE_LATER).text, /pat \(employee, engineering\) may not approve lee's timesheet/);
  assert.match(run('timesheet', 'approve lee --as sam', TUE_LATER).text, /sam \(department_lead, finance\) may not approve/);
  assert.match(run('timesheet', 'pending --as kim', TUE_LATER).text, /lee, week of 2026-12-14: 8h 30m/);
  assert.match(run('timesheet', 'pending --as sam', TUE_LATER).text, /no timesheets are waiting/);
  const ok = run('timesheet', 'approve lee --as dana', TUE_LATER);
  assert.equal(ok.code, 0, ok.text);
  assert.match(ok.text, /approved lee's week of 2026-12-14 \(8h 30m\), because dana is lee's manager/);
  assert.match(run('timesheet', 'approve lee --week 2026-12-14 --as kim', TUE_LATER).text, /is approved, not submitted/);
});

test('a lead of the same department approves someone without a manager; a rejection needs a reason and opens the week again', () => {
  const { run } = company();
  run('clockin', '--as pat', TUE);
  run('clockout', '--as pat', TUE_LATER);
  run('timesheet', 'submit --as pat', TUE_LATER);
  assert.match(run('timesheet', 'reject pat --as kim', TUE_LATER).text, /needs a reason/);
  const no = run('timesheet', 'reject pat --reason "missing project" --as kim', TUE_LATER);
  assert.equal(no.code, 0, no.text);
  assert.match(no.text, /rejected pat's week of 2026-12-14 \(8h 30m\), because kim is department_lead of engineering/);
  assert.match(run('timesheet', 'show --as pat', TUE_LATER).text, /rejected \(rejected by kim: missing project\)/);
  assert.equal(run('timesheet', 'submit --as pat', TUE_LATER).code, 0);
});

test('a correction to an approved week keeps the history and sends the week back for approval', () => {
  const { run } = company();
  run('clockin', '--as lee', TUE);
  run('clockout', '--as lee', TUE_LATER);
  run('timesheet', 'submit --as lee', TUE_LATER);
  run('timesheet', 'approve lee --as dana', TUE_LATER);
  const id = JSON.parse(run('timesheet', '--json --as lee', TUE_LATER).text).sessions[0].id as string;
  const fix = run('timesheet', `correct ${id} --in 09:00 --reason "badge reader was late" --as lee`, '2026-12-16T03:00:00Z');
  assert.equal(fix.code, 0, fix.text);
  assert.match(fix.text, /now 09:00-17:15, 8h 15m/);
  assert.match(fix.text, /the week of 2026-12-14 goes back for approval/);
  const week = JSON.parse(run('timesheet', '--json --as lee', '2026-12-16T03:00:00Z').text);
  assert.equal(week.status, 'submitted');
  assert.deepEqual(week.history.map((h: { action: string; minutes: number }) => [h.action, h.minutes]), [['submitted', 510], ['approved', 510], ['reopened', 495]]);
  assert.deepEqual(week.sessions[0].corrections.map((c: { field: string; from: string; to: string; by: string }) => [c.field, c.from, c.to, c.by]), [['in', '2026-12-15T03:00:00Z', '2026-12-15T03:15:00Z', 'lee']]);
  assert.match(run('timesheet', 'pending --as dana', '2026-12-16T03:00:00Z').text, /lee, week of 2026-12-14: 8h 15m/);
});

test('a correction that overlaps another session, or one made by someone not allowed, is refused', () => {
  const { run } = company();
  run('clockin', '--as lee', TUE);
  run('clockout', '--as lee', '2026-12-15T06:00:00Z');
  run('clockin', '--as lee', '2026-12-15T07:00:00Z');
  run('clockout', '--as lee', TUE_LATER);
  const [first, second] = JSON.parse(run('timesheet', '--json --as lee', TUE_LATER).text).sessions.map((s: { id: string }) => s.id);
  assert.match(run('timesheet', `correct ${first} --out 13:30 --reason "stayed" --as lee`, TUE_LATER).text, new RegExp(`overlap session ${second.replace(/\./g, '\\.')}`));
  assert.match(run('timesheet', `correct ${first} --out 11:00 --reason "x" --as pat`, TUE_LATER).text, /pat \(employee, engineering\) may not approve lee's timesheet/);
  assert.equal(run('timesheet', `correct ${first} --out 11:00 --reason "left early" --as kim`, TUE_LATER).code, 0);
});

test("someone else's week is shown only to a person who may approve it", () => {
  const { run } = company();
  run('clockin', '--as lee', TUE);
  assert.match(run('timesheet', '--for lee --as pat', TUE).text, /may not approve lee's timesheet/);
  assert.match(run('timesheet', '--for lee --as kim', TUE).text, /lee, week of 2026-12-14: 0h 00m, open[\s\S]*still open/);
});

test('a storage plan that keeps timesheets in PostgreSQL needs its address, and one that splits them from attendance is refused', () => {
  const { root, run } = company();
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  const plan = (attendance: string, timesheets: string) => writeFileSync(join(root, '.onecrew', 'storage-plan.json'), JSON.stringify({ version: 1, mode: 'solo', choices: { attendance, timesheets } }));
  plan('postgres', 'postgres');
  assert.match(run('clockin', '--as lee', TUE).text, /keeps attendance in PostgreSQL, but ONECREW_RECORDS_URL is not set/);
  plan('sqlite', 'postgres');
  assert.match(run('clockin', '--as lee', TUE).text, /attendance and timesheets are read together/);
});

test('a correction cannot start a session in the future, and a week is a real date', () => {
  const c = company();
  const id = /session (\S+)/.exec(c.run('clockin', '--as lee', TUE).text)?.[1] ?? 'lee.20261215T030000Z';
  const ahead = c.run('timesheet', `correct ${id} --in 23:00 --reason "typo" --as lee`, TUE_LATER);
  assert.equal(ahead.code, 1);
  assert.match(ahead.text, /start in the future/);
  assert.throws(() => weekOf('2026-02-30'), /is not a date/);
  assert.equal(weekOf('2026-12-15'), '2026-12-14');
});
