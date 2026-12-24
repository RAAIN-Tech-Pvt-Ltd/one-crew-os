// A storage plan change moves the records a feature reads (issue 219): each record is copied to the new provider and
// checked, a clash or a missing address saves nothing, and the old copy is left as it was.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee } from '../src/core/company/people.ts';
import { moveRecords, recordsSpec, withRecords, RECORDS_URL } from '../src/core/company/records.ts';
import { timeCommand } from '../src/core/company/time-cli.ts';
import { workspaceId } from '../src/core/paths.ts';
import { planCommand } from '../src/core/storage/plan-cli.ts';
import { readPlan, DEFAULTS } from '../src/core/storage/plan.ts';
import { SqliteStorage } from '../src/core/storage/sqlite.ts';
import type { Storage } from '../src/core/storage/index.ts';

/** A company with one worked session and one leave request kept in SQLite; "PostgreSQL" is a second SQLite file here. */
function company() {
  const root = mkdtempSync(join(tmpdir(), 'crew-move-'));
  const home = mkdtempSync(join(tmpdir(), 'crew-move-home-'));
  addEmployee(root, { id: 'lee', githubId: 2, login: 'lee', email: 'l@a.test', department: 'eng', position: 'Engineer', authority: 'employee' });
  const io = { tz: 'Asia/Kathmandu', home, env: {} };
  assert.equal(timeCommand('clockin', ['--as', 'lee'], root, { ...io, now: new Date('2026-12-15T03:00:00Z') }).code, 0);
  assert.equal(timeCommand('clockout', ['--as', 'lee'], root, { ...io, now: new Date('2026-12-15T11:00:00Z') }).code, 0);
  withRecords(root, 'leave', (s) => s.put('leave', 'lee.2026-12-24', { employee: 'lee', from: '2026-12-24' }), { home });
  const pgFile = join(home, 'pg.sqlite');
  const opened: string[] = [];
  const open = (spec: string): Storage => { opened.push(spec); return new SqliteStorage(spec.startsWith('postgres:') ? pgFile : spec.slice('sqlite:'.length)); };
  const env = { [RECORDS_URL]: 'postgres://server/onecrew' };
  const pg = () => new SqliteStorage(pgFile);
  const run = (args: string[], o: { env?: NodeJS.ProcessEnv } = { env }) => { const out: string[] = []; const code = planCommand(args, root, (t) => out.push(t), { home, open, ...o }); return { code, text: out.join('\n') }; };
  return { root, home, open, opened, env, pg, run };
}
const count = (s: Storage, c: string): number => s.keys(c).length;

test('a plan change copies the records it moves, checks them, and leaves the old copy', () => {
  const c = company();
  const preview = c.run(['set', 'attendance=postgres', 'timesheets=postgres', 'leave=postgres']);
  assert.equal(preview.code, 0);
  assert.match(preview.text, /Would move 1 attendance record from SQLite to PostgreSQL/);
  assert.match(preview.text, /Would move 1 leave record/);
  assert.equal(readPlan(c.root), undefined, 'nothing saved without --yes');
  let p = c.pg(); assert.equal(count(p, 'attendance'), 0, 'a preview writes nothing'); p.close();

  const done = c.run(['set', 'attendance=postgres', 'timesheets=postgres', 'leave=postgres', '--yes']);
  assert.equal(done.code, 0, done.text);
  assert.match(done.text, /Moved 1 attendance record from SQLite to PostgreSQL, each checked after copying; the old copy is left as it was/);
  assert.equal(readPlan(c.root)!.choices.attendance, 'postgres');
  p = c.pg();
  assert.equal(count(p, 'attendance'), 1);
  assert.equal(count(p, 'leave'), 1);
  assert.deepEqual(p.get('leave', 'lee.2026-12-24'), { employee: 'lee', from: '2026-12-24' });
  p.close();
  const old = new SqliteStorage(join(c.home, 'records', `${workspaceId(c.root)}.sqlite`));
  assert.equal(count(old, 'attendance'), 1, 'the old copy is left as it was');
  assert.equal(count(old, 'leave'), 1);
  old.close();
  assert.equal(recordsSpec(c.root, 'leave', { home: c.home, env: c.env }), `postgres:env:${RECORDS_URL}`, 'records are now read from the new provider');
  // Back again: the records match what SQLite still holds, so nothing clashes.
  assert.equal(c.run(['set', 'attendance=sqlite', 'timesheets=sqlite', 'leave=sqlite', '--yes']).code, 0);
});

test('a clash, a missing address or a split of records read together saves nothing', () => {
  const c = company();
  const p = c.pg(); p.put('leave', 'lee.2026-12-24', { employee: 'lee', from: '2026-12-31' }); p.close();
  const clash = c.run(['set', 'attendance=postgres', 'timesheets=postgres', 'leave=postgres', '--yes']);
  assert.equal(clash.code, 1);
  assert.match(clash.text, /Not saved: refused: PostgreSQL already holds leave record lee.2026-12-24 with a different value/);
  assert.equal(readPlan(c.root), undefined);

  const noUrl = c.run(['set', 'leave=postgres', '--yes'], { env: {} });
  assert.equal(noUrl.code, 1);
  assert.match(noUrl.text, /ONECREW_RECORDS_URL is not set/);
  assert.equal(readPlan(c.root), undefined);

  const split = c.run(['set', 'attendance=postgres', '--yes']);
  assert.equal(split.code, 1);
  assert.match(split.text, /attendance and timesheets are read together/);
  assert.equal(readPlan(c.root), undefined);
});

test('with no records kept yet, a change needs no address and moves nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-move-empty-'));
  const home = mkdtempSync(join(tmpdir(), 'crew-move-empty-home-'));
  assert.deepEqual(moveRecords(root, DEFAULTS.solo, DEFAULTS.team, { home, env: {} }).map((m) => m.records), [0, 0, 0, 0]);
  const out: string[] = [];
  assert.equal(planCommand(['default', 'team', '--yes'], root, (t) => out.push(t), { home, env: {} }), 0, out.join('\n'));
  assert.equal(readPlan(root)!.mode, 'team');
  assert.equal(existsSync(join(home, 'records')), false, 'no empty store is made where nothing was kept');
});
