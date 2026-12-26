// Records on a real PostgreSQL server (issue 220): runs when ONECREW_TEST_POSTGRES holds a connection string whose
// person may create databases, and is skipped otherwise. The same moves are covered with a stand-in in records-move.test.ts.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee } from '../src/core/company/people.ts';
import { withRecords, RECORDS_URL } from '../src/core/company/records.ts';
import { timeCommand } from '../src/core/company/time-cli.ts';
import { planCommand } from '../src/core/storage/plan-cli.ts';
import { readPlan } from '../src/core/storage/plan.ts';
import { RemoteStorage } from '../src/core/storage/remote.ts';
import { execFileSync } from 'node:child_process';
import { ownDatabase } from './fixtures/own-database.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { runs, startRun } from '../src/core/workflows/engine.ts';
import { WORKFLOWS } from '../src/core/workflows/templates.ts';
import { savePlan, DEFAULTS } from '../src/core/storage/plan.ts';

const url = await ownDatabase(process.env.ONECREW_TEST_POSTGRES, 'records');

function clear(): void {
  const s = new RemoteStorage('postgres', url!);
  try { for (const c of s.collections()) for (const k of s.keys(c)) s.delete(c, k); } finally { s.close(); }
}

test('a team plan moves the records to PostgreSQL, and a second computer reads and adds to the same records', { skip: !url && 'set ONECREW_TEST_POSTGRES to run against a server' }, () => {
  clear();
  const root = mkdtempSync(join(tmpdir(), 'crew-pg-'));
  const home = mkdtempSync(join(tmpdir(), 'crew-pg-home-'));
  const env = { [RECORDS_URL]: url! };
  addEmployee(root, { id: 'lee', githubId: 2, login: 'lee', email: 'l@a.test', department: 'eng', position: 'Engineer', authority: 'employee' });
  const at = (iso: string, h = home) => ({ tz: 'Asia/Kathmandu', home: h, env: {}, now: new Date(iso) });
  assert.equal(timeCommand('clockin', ['--as', 'lee'], root, at('2026-12-15T03:00:00Z')).code, 0);
  assert.equal(timeCommand('clockout', ['--as', 'lee'], root, at('2026-12-15T11:00:00Z')).code, 0);
  withRecords(root, 'leave', (s) => s.put('leave', 'lee.2026-12-24', { employee: 'lee', from: '2026-12-24' }), { home });

  const out: string[] = [];
  assert.equal(planCommand(['default', 'team', '--yes'], root, (t) => out.push(t), { home, env }), 0, out.join('\n'));
  assert.match(out.join('\n'), /Moved 1 attendance record from SQLite to PostgreSQL/);
  assert.equal(readPlan(root)!.mode, 'team');

  const pg = new RemoteStorage('postgres', url!);
  try {
    assert.equal(pg.keys('attendance').length, 1);
    assert.deepEqual(pg.get('leave', 'lee.2026-12-24'), { employee: 'lee', from: '2026-12-24' });
  } finally { pg.close(); }

  // Another computer: its own data folder, the same server.
  const other = mkdtempSync(join(tmpdir(), 'crew-pg-other-'));
  const o2 = (iso: string) => ({ ...at(iso, other), env });
  assert.equal(timeCommand('clockin', ['--as', 'lee'], root, o2('2026-12-16T03:00:00Z')).code, 0);
  assert.equal(timeCommand('clockout', ['--as', 'lee'], root, o2('2026-12-16T09:00:00Z')).code, 0);
  // The first computer, reading from the server, sees both days.
  const sheet = timeCommand('timesheet', ['--as', 'lee'], root, { ...at('2026-12-17T00:00:00Z'), env });
  assert.equal(sheet.code, 0, sheet.lines.join('\n'));
  assert.match(sheet.lines.join('\n'), /lee, week of 2026-12-14: 14h/);
  clear();
});

test('two repositories on one server each see only their own workflow runs, on any computer', { skip: !url && 'set ONECREW_TEST_POSTGRES to run against a server' }, () => {
  clear();
  const repo = (origin: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'crew-pg-repo-'));
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin]);
    mkdirSync(join(dir, '.onecrew'), { recursive: true });
    writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'p', workDir: '.work' }));
    savePlan(dir, { version: 1, mode: 'team', choices: { ...DEFAULTS.team } });
    return dir;
  };
  const shop = repo('git@github.com:acme/shop.git');
  const site = repo('https://github.com/acme/site.git');
  const bugfix = WORKFLOWS.find((w) => w.id === 'bugfix')!;
  const saved = { home: process.env.ONECREW_HOME, url: process.env[RECORDS_URL] };
  try {
    process.env[RECORDS_URL] = url!;
    process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-pg-h1-'));
    startRun(shop, bugfix, 'checkout fails');
    startRun(site, bugfix, 'menu overlaps');
    assert.deepEqual(runs(shop).map((r) => r.goal), ['checkout fails']);
    assert.deepEqual(runs(site).map((r) => r.goal), ['menu overlaps']);
    // A teammate's clone of the shop, in another folder on another computer, sees the shop's run.
    process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-pg-h2-'));
    const clone = repo('https://github.com/Acme/Shop');
    assert.deepEqual(runs(clone).map((r) => r.goal), ['checkout fails']);
  } finally {
    for (const [k, v] of [['ONECREW_HOME', saved.home], [RECORDS_URL, saved.url]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  clear();
});
