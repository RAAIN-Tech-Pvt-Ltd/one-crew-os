import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee } from '../src/core/company/people.ts';
import { hrCommand } from '../src/core/company/leave-cli.ts';
import { span } from '../src/core/company/leave.ts';
import { execute } from '../src/ui/commands.ts';

function company() {
  const root = mkdtempSync(join(tmpdir(), 'crew-leave-'));
  const home = mkdtempSync(join(tmpdir(), 'crew-leave-home-'));
  addEmployee(root, { id: 'dana', githubId: 1, login: 'dana', email: 'dana@acme.test', department: 'finance', position: 'CEO', authority: 'company_owner' });
  addEmployee(root, { id: 'lee', githubId: 2, login: 'lee', email: 'lee@acme.test', department: 'engineering', position: 'Engineer', authority: 'employee', manager: 'dana' });
  addEmployee(root, { id: 'kim', githubId: 3, login: 'kim', email: 'kim@acme.test', department: 'engineering', position: 'Lead', authority: 'department_lead' });
  addEmployee(root, { id: 'pat', githubId: 4, login: 'pat', email: 'pat@acme.test', department: 'engineering', position: 'Engineer', authority: 'employee' });
  addEmployee(root, { id: 'sam', githubId: 5, login: 'sam', email: 'sam@acme.test', department: 'finance', position: 'Lead', authority: 'department_lead' });
  let tick = 0;
  const run = (args: string[], when = '2026-12-15T03:00:00Z') => {
    const now = new Date(Date.parse(when) + 1000 * tick++);
    const r = hrCommand(['leave', ...args], root, { home, env: {}, now, tz: 'Asia/Kathmandu' });
    return { text: r.lines.join('\n'), code: r.code };
  };
  const idOf = (text: string) => text.match(/Request (\S+)$/)![1]!;
  return { root, home, run, idOf };
}

test('a leave request counts whole days and weekdays, and refuses a span that ends first or is not a date', () => {
  assert.deepEqual(span('2026-12-24', '2026-12-28'), { days: 5, workdays: 3 });
  assert.throws(() => span('2026-12-28', '2026-12-24'), /cannot end \(2026-12-24\) before it starts/);
  assert.throws(() => span('2026-02-30', '2026-03-01'), /'2026-02-30' is not a date/);
});

test('leave needs a verified person, and overlapping requests are refused', () => {
  const { run, idOf } = company();
  assert.match(run(['request', '--from', '2026-12-24', '--to', '2026-12-28']).text, /needs --as/);
  assert.match(run(['request', '--from', '2026-12-24', '--to', '2026-12-28', '--as', 'nobody']).text, /nobody is not an active employee/);
  const r = run(['request', '--from', '2026-12-24', '--to', '2026-12-28', '--kind', 'annual', '--reason', 'family visit', '--as', 'lee']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /asked for annual from 2026-12-24 to 2026-12-28 \(5 days, 3 on weekdays\)/);
  const clash = run(['request', '--from', '2026-12-28', '--to', '2026-12-29', '--as', 'lee']);
  assert.equal(clash.code, 1);
  assert.match(clash.text, new RegExp(`overlaps lee's requested leave 2026-12-24 to 2026-12-28 \\(${idOf(r.text).replace(/\./g, '\\.')}\\)`));
  assert.match(run(['list', '--as', 'lee']).text, /2026-12-24 to 2026-12-28 {2}annual, 5 days, 3 on weekdays {2}requested/);
});

test('a leave approval requires the approver authority profile, not just any verified employee', () => {
  const { run, idOf } = company();
  const id = idOf(run(['request', '--from', '2026-12-24', '--to', '2026-12-24', '--as', 'pat']).text);
  assert.match(run(['approve', id, '--as', 'pat']).text, /nobody approves their own leave/);
  assert.match(run(['approve', id, '--as', 'lee']).text, /lee \(employee, engineering\) may not approve pat's leave/);
  assert.match(run(['approve', id, '--as', 'sam']).text, /sam \(department_lead, finance\) may not approve pat's leave/);
  assert.match(run(['pending', '--as', 'sam']).text, /no leave is waiting/);
  assert.match(run(['pending', '--as', 'kim']).text, /1 leave request waiting[\s\S]*pat {2}2026-12-24 to 2026-12-24/);
  const ok = run(['approve', id, '--as', 'kim']);
  assert.equal(ok.code, 0, ok.text);
  assert.match(ok.text, /approved pat's leave from 2026-12-24 to 2026-12-24 \(1 day\), because kim is department_lead of engineering/);
  assert.match(run(['approve', id, '--as', 'dana']).text, /is approved, so there is nothing to approve/);
  assert.match(run(['list', '--for', 'pat', '--as', 'dana']).text, /approved by kim/);
  assert.match(run(['list', '--for', 'pat', '--as', 'lee']).text, /may not approve pat's leave/);
});

test("a person's manager approves; a rejection needs a reason; cancelling stops once approved leave has started", () => {
  const { run, idOf } = company();
  const first = idOf(run(['request', '--from', '2026-12-24', '--to', '2026-12-25', '--as', 'lee']).text);
  assert.match(run(['reject', first, '--as', 'dana']).text, /needs a reason/);
  assert.match(run(['reject', first, '--reason', 'year-end close', '--as', 'dana']).text, /rejected lee's leave .* because dana is lee's manager/);
  assert.match(run(['list', '--as', 'lee']).text, /rejected by dana: year-end close/);
  const second = idOf(run(['request', '--from', '2026-12-16', '--to', '2026-12-17', '--as', 'lee']).text);
  run(['approve', second, '--as', 'dana']);
  assert.match(run(['cancel', second, '--as', 'kim']).text, /is lee's; only they can cancel it/);
  assert.match(run(['cancel', second, '--as', 'lee'], '2026-12-16T03:00:00Z').text, /started on 2026-12-16/);
  assert.match(run(['cancel', second, '--as', 'lee']).text, /cancelled your leave from 2026-12-16 to 2026-12-17/);
  assert.equal(run(['request', '--from', '2026-12-16', '--to', '2026-12-16', '--as', 'lee']).code, 0);
});

test('leave and timesheets run the same way from the console and the browser terminal, with quoted reasons kept whole', async () => {
  const { root, home } = company();
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = home;
  try {
    const lines: string[] = [];
    const ctx = { client: { root, call: async () => { throw new Error('no daemon in this test'); } } as never, out: (t: string) => lines.push(t), interactive: true, json: false, ask: null };
    await execute('hr leave request --from 2026-12-24 --to 2026-12-24 --reason "family visit" --as lee', ctx);
    const id = lines.join('\n').match(/Request (\S+)$/m)![1]!;
    await execute(`hr leave reject ${id} --reason "year-end close" --as dana`, ctx);
    await execute('hr leave list --as lee', ctx);
    assert.match(lines.join('\n'), /rejected by dana: year-end close/);
    await execute('clockin --as lee', ctx);
    await execute('timesheet status --as lee', ctx);
    assert.match(lines.join('\n'), /clocked in since/);
  } finally {
    if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous;
  }
});
