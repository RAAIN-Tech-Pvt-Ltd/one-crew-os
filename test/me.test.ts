import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { propose } from '../src/core/company/decisions.ts';
import { hrCommand } from '../src/core/company/leave-cli.ts';
import { meCommand } from '../src/core/company/me-cli.ts';
import { meView } from '../src/core/company/me.ts';
import { addEmployee, importSnapshot } from '../src/core/company/people.ts';
import { timeCommand } from '../src/core/company/time-cli.ts';
import { execute } from '../src/ui/commands.ts';

const NOW = '2026-12-15T03:00:00Z';

function company() {
  const root = mkdtempSync(join(tmpdir(), 'crew-me-'));
  const home = mkdtempSync(join(tmpdir(), 'crew-me-home-'));
  addEmployee(root, { id: 'dana', githubId: 1, login: 'dana', email: 'dana@acme.test', department: 'finance', position: 'CEO', authority: 'company_owner' });
  addEmployee(root, { id: 'lee', githubId: 2, login: 'lee', email: 'lee@acme.test', department: 'engineering', position: 'Engineer', authority: 'employee', manager: 'dana' });
  addEmployee(root, { id: 'kim', githubId: 3, login: 'kim', email: 'kim@acme.test', department: 'engineering', position: 'Lead', authority: 'department_lead' });
  addEmployee(root, { id: 'pat', githubId: 4, login: 'pat', email: 'pat@acme.test', department: 'engineering', position: 'Engineer', authority: 'employee', manager: 'ivy' });
  addEmployee(root, { id: 'ivy', githubId: 5, login: 'ivy', email: 'ivy@acme.test', department: 'engineering', position: 'Engineer', authority: 'employee' });
  addEmployee(root, { id: 'max', githubId: 6, login: 'max', email: 'max@acme.test', department: 'engineering', position: 'Head of Engineering', authority: 'employee' });
  addEmployee(root, { id: 'aud', githubId: 7, login: 'aud', email: 'aud@acme.test', department: 'finance', position: 'Auditor', authority: 'auditor' });
  importSnapshot(root, { version: 1, org: 'acme', importedAt: '2026-12-14T00:00:00Z', teams: [
    { slug: 'eng', members: [2, 4], repos: [{ repo: 'acme/app', permission: 'write' }] },
    { slug: 'leads', members: [3], repos: [{ repo: 'acme/app', permission: 'maintain' }, { repo: 'acme/handbook', permission: 'read' }] },
  ] });
  const io = { home, env: {}, now: new Date(NOW), tz: 'Asia/Kathmandu' };
  const me = (who: string) => meView(root, who, io);
  return { root, home, io, me };
}

test('two employees with different resolved access see different contents', () => {
  const { me } = company();
  const lee = me('lee');
  const kim = me('kim');
  assert.deepEqual(lee.access.repos, [{ repo: 'acme/app', permission: 'write' }]);
  assert.deepEqual(kim.access.repos, [{ repo: 'acme/app', permission: 'maintain' }, { repo: 'acme/handbook', permission: 'read' }]);
  assert.equal(lee.approvals, undefined);
  assert.equal(lee.decisions, undefined);
  assert.equal(lee.people, undefined);
  assert.deepEqual(kim.approvals, { timesheets: [], leave: [] });
  assert.deepEqual(kim.decisions, []);
  assert.deepEqual(kim.people, { scope: 'department', byDepartment: { engineering: 4 }, names: ['ivy', 'lee', 'max', 'pat'] });
  assert.notDeepEqual(JSON.stringify(lee), JSON.stringify({ ...kim, who: lee.who }));
});

test('a job title grants nothing; a manager sees their reports, an owner and an auditor see the company', () => {
  const { me } = company();
  const max = me('max');
  assert.equal(max.who.position, 'Head of Engineering');
  assert.equal(max.approvals, undefined);
  assert.equal(max.decisions, undefined);
  assert.equal(max.people, undefined);
  const ivy = me('ivy');
  assert.deepEqual(ivy.people, { scope: 'reports', byDepartment: { engineering: 1 }, names: ['pat'] });
  assert.ok(ivy.approvals, 'a manager may approve their report, so the part is shown');
  assert.equal(ivy.decisions, undefined);
  assert.deepEqual(me('dana').people?.byDepartment, { engineering: 5, finance: 1 });
  const aud = me('aud');
  assert.equal(aud.people?.scope, 'company');
  assert.equal(aud.decisions, undefined, 'an auditor approves no decision');
  assert.equal(aud.approvals, undefined);
});

test("what waits for someone's decision is only what they may decide", () => {
  const { root, io, me } = company();
  timeCommand('clockin', ['--as', 'pat'], root, io);
  timeCommand('clockout', ['--as', 'pat'], root, { ...io, now: new Date('2026-12-15T08:00:00Z') });
  timeCommand('timesheet', ['submit', '--as', 'pat'], root, { ...io, now: new Date('2026-12-15T08:00:00Z') });
  hrCommand(['leave', 'request', '--from', '2026-12-24', '--to', '2026-12-24', '--as', 'pat'], root, io);
  propose(root, { title: 'Raise the cloud budget', action: 'budget', by: { id: 'lee', kind: 'human' } });
  const kim = me('kim');
  assert.deepEqual(kim.approvals?.timesheets, [{ employee: 'pat', week: '2026-12-14', minutes: 300 }]);
  assert.equal(kim.approvals?.leave.length, 1);
  assert.deepEqual(kim.decisions?.map((d) => d.title), ['Raise the cloud budget']);
  assert.equal(me('ivy').approvals?.timesheets.length, 1, "pat's manager");
  assert.equal(me('dana').approvals?.leave.length, 1);
  assert.equal(me('lee').approvals, undefined);
  const pat = me('pat');
  assert.equal(pat.time.minutes, 300);
  assert.equal(pat.time.status, 'submitted');
  assert.deepEqual(pat.leave.map((l) => [l.from, l.status]), [['2026-12-24', 'requested']]);
});

test('the text view names each part and the command to act on it; records that cannot be read do not hide the rest', () => {
  const { root, io } = company();
  timeCommand('clockin', ['--as', 'lee'], root, io);
  const lee = meCommand(['--as', 'lee'], root, io);
  assert.equal(lee.code, 0, lee.lines.join('\n'));
  const text = lee.lines.join('\n');
  assert.match(text, /^lee, Engineer in engineering \(employee\), reports to dana/);
  assert.match(text, /clocked in since 08:45/);
  assert.match(text, /Repositories you may reach \(1\)\n {2}acme\/app {2}write\n {2}from the org snapshot of 2026-12-14/);
  assert.doesNotMatch(text, /Waiting for your decision|Decisions you may approve|People in/);
  const kim = meCommand(['--as', 'kim'], root, io).lines.join('\n');
  assert.match(kim, /Waiting for your decision: nothing/);
  assert.match(kim, /People in engineering \(4\)\n {2}ivy, lee, max, pat/);
  assert.match(meCommand([], root, io).lines.join(), /needs --as/);
  assert.match(meCommand(['--as', 'nobody'], root, io).lines.join(), /nobody is not an active employee/);
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'storage-plan.json'), JSON.stringify({ version: 1, mode: 'team', choices: { attendance: 'postgres', timesheets: 'postgres', leave: 'postgres' } }));
  const stuck = meCommand(['--as', 'kim'], root, io);
  assert.equal(stuck.code, 0);
  assert.match(stuck.lines.join('\n'), /hours and leave cannot be read: the storage plan keeps attendance in PostgreSQL, but ONECREW_RECORDS_URL is not set/);
  assert.match(stuck.lines.join('\n'), /People in engineering/);
});

test('onecrew me runs the same from the console and the browser terminal', async () => {
  const { root, home } = company();
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = home;
  try {
    const lines: string[] = [];
    const ctx = { client: { root, call: async () => { throw new Error('no daemon in this test'); } } as never, out: (t: string) => lines.push(t), interactive: true, json: false, ask: null };
    await execute('me --as kim', ctx);
    assert.match(lines.join('\n'), /kim, Lead in engineering \(department_lead\)[\s\S]*People in engineering/);
  } finally {
    if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous;
  }
});
