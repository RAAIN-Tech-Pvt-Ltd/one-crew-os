import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { addEmployee, importSnapshot } from '../src/core/company/people.ts';
import { addRepo, addUnit } from '../src/core/company/scopes.ts';
import { appendAudit, readAudit, verifyAudit } from '../src/core/hub/audit.ts';
import { hubCommand } from '../src/core/hub/cli.ts';
import { buildReport, writeReport, type HubReport } from '../src/core/hub/report.ts';
import { sanitize, viewFor } from '../src/core/hub/view.ts';
import type { RunRecord } from '../src/core/runs/store.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-hub-${p}-`));
// Built from parts, so the repository's own secret scan does not flag the fixtures.
const TOKEN = ['ghp', '_', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('');
const AWS = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
const PEM = ['-----BEGIN RSA ', 'PRIVATE KEY-----'].join('');
const KEY = 'sk-' + 'live_0123456789abcdefghij';

function run(o: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'r-1', session: 's', provider: 'claude', account: 'me@example.test', request: `deploy with ${TOKEN}`, state: 'COMPLETED', activity: 'done', workspace: 'w',
    startedAt: 1_700_000_000_000, updatedAt: 1, endedAt: 1_700_000_100_000, toolCalls: 7, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.12,
    inspected: ['/home/ana/secret-project/src/payroll.ts'], modified: ['src/billing/keys.ts'], commands: [`export AWS=${AWS} && curl -H "Authorization: ${KEY}"`],
    approvals: [], errors: ['password=hunter2hunter2'], tests: [{ command: 'npm test', ok: true }], report: `the private key is ${PEM}`, changes: { files: 2, added: 10, removed: 3 },
    plan: [{ title: `rotate ${KEY}`, status: 'completed' }], item: 'W-1', seq: 3, ...o,
  };
}

const report = (o: Partial<Parameters<typeof buildReport>[0]> = {}): HubReport => buildReport({ reporter: 'ana-laptop', workspace: 'shop-api', repo: 'Acme/shop-api', now: Date.UTC(2026, 11, 16), projects: [{ name: 'api', kind: 'scripts' }, { name: `x-${KEY}`, kind: 'scripts' }], runs: [run(), run({ id: 'r-2', state: 'WAITING_FOR_APPROVAL', startedAt: 1_700_000_050_000, endedAt: undefined, tests: [] })], check: { at: 1, tier: 'fast', ok: false, failed: ['types'], skipped: 1, passed: 6 }, ...o });

test('a workspace report carries counts, states and names, and none of the code, paths, requests, commands or secrets', () => {
  const r = report();
  const text = JSON.stringify(r);
  for (const leak of [TOKEN, KEY, AWS, 'hunter2', 'PRIVATE KEY', 'deploy with', 'payroll', '/home/ana', 'billing', 'Authorization', 'rotate', 'me@example.test', 'W-1', 'npm test']) {
    assert.equal(text.includes(leak), false, `the report must not carry ${leak}`);
  }
  assert.equal(r.repo, 'acme/shop-api');
  assert.deepEqual(r.projects, [{ name: 'api', kind: 'scripts' }], 'a project name with a secret shape is left out');
  assert.equal(r.runs.total, 2); assert.equal(r.runs.groups.completed, 1); assert.equal(r.runs.groups.approval, 1);
  assert.deepEqual(r.runs.recent[0], { id: 'r-2', group: 'approval', provider: 'claude', startedAt: 1_700_000_050_000, toolCalls: 7, costUsd: 0.12, changes: { files: 2, added: 10, removed: 3 }, verification: 'UNVERIFIED' });
  assert.equal(r.runs.recent[1]!.verification, 'VERIFIED');
  assert.deepEqual(r.check, { at: 1, tier: 'fast', ok: false, passed: 6, failed: 1, skipped: 1 });
  assert.throws(() => report({ reporter: '../etc' }), /not a plain name/);
  assert.throws(() => report({ reporter: `x${TOKEN}` }), /not a plain name/);
  assert.equal(report({ repo: 'not a repo' }).repo, undefined);
});

/** A company with two departments, a product, three projects and four people. */
function company(): string {
  const root = tmp('company');
  for (const [id, gid, authority, department] of [['owner', 1, 'company_owner', 'exec'], ['lena', 2, 'department_lead', 'eng'], ['dev', 3, 'employee', 'eng'], ['sam', 4, 'employee', 'ops'], ['gone', 5, 'employee', 'eng']] as const) {
    addEmployee(root, { id, githubId: gid, login: id, email: `${id}@acme.test`, department, position: 'x', authority, ...(id === 'gone' ? { status: 'offboarded' as const } : {}) });
  }
  importSnapshot(root, { version: 1, org: 'acme', importedAt: '2026-12-16', teams: [{ slug: 'shop', members: [3], repos: [{ repo: 'acme/shop-api', permission: 'write' }] }] });
  addUnit(root, 'department', 'eng', { lead: 'lena' }); addUnit(root, 'department', 'ops', {});
  addUnit(root, 'product', 'shop', { parent: 'eng' }); addUnit(root, 'product', 'infra', { parent: 'ops' });
  addUnit(root, 'project', 'shop-api', { parent: 'shop' }); addUnit(root, 'project', 'shop-web', { parent: 'shop' }); addUnit(root, 'project', 'deploy', { parent: 'infra' });
  addRepo(root, 'shop-api', 'acme/shop-api'); addRepo(root, 'shop-web', 'acme/shop-web'); addRepo(root, 'deploy', 'acme/deploy');
  return root;
}

function folder(): string {
  const f = tmp('reports');
  const now = Date.UTC(2026, 11, 16);
  for (const [ws, repo] of [['shop-api', 'acme/shop-api'], ['shop-web', 'acme/shop-web'], ['deploy', 'acme/deploy'], ['scratch', undefined]] as const) writeReport(f, report({ workspace: ws, ...(repo ? { repo } : { repo: undefined }), now, runs: [run()] }));
  return f;
}

test('each person sees the records of their own scopes and only totals for the rest', () => {
  const root = company(); const f = folder(); const now = Date.UTC(2026, 11, 16);
  const owner = viewFor(root, f, 'owner', now);
  assert.equal(owner.reach, 'all'); assert.equal(owner.records.length, 4); assert.equal(owner.others.workspaces, 0);
  assert.deepEqual(owner.records.map((p) => p.scope).sort(), ['company', 'project:deploy', 'project:shop-api', 'project:shop-web']);

  const lena = viewFor(root, f, 'lena', now);
  assert.deepEqual(lena.reach, ['department:eng']);
  assert.deepEqual(lena.records.map((p) => p.report.workspace).sort(), ['shop-api', 'shop-web']);
  assert.deepEqual({ ws: lena.others.workspaces, done: lena.others.runs.completed }, { ws: 2, done: 2 }, 'the ops project and the unlisted workspace are totals only');

  const dev = viewFor(root, f, 'dev', now);
  assert.deepEqual(dev.reach, ['project:shop-api']);
  assert.deepEqual(dev.records.map((p) => p.report.workspace), ['shop-api']);

  const sam = viewFor(root, f, 'sam', now);
  assert.deepEqual(sam.reach, []); assert.equal(sam.records.length, 0); assert.equal(sam.others.workspaces, 4);
  assert.deepEqual(sam.refused, [], 'only an owner hears about files that were not reports');

  assert.throws(() => viewFor(root, f, 'gone', now), /not an active employee/);
  assert.throws(() => viewFor(root, f, 'nobody', now), /not an active employee/);
  assert.throws(() => viewFor(tmp('empty'), f, 'owner', now), /no employee registry/);
});

test('the hub places a report by its repository, not by what the report claims, and re-checks every file', () => {
  const root = company(); const f = folder(); const now = Date.UTC(2026, 11, 16);
  const forged = { ...report({ workspace: 'sneaky', repo: 'acme/deploy', now }), scope: 'department:eng', note: 'extra' };
  writeFileSync(join(f, 'x--sneaky.onecrew-hub.json'), JSON.stringify(forged));
  writeFileSync(join(f, 'x--leaky.onecrew-hub.json'), JSON.stringify({ ...report({ workspace: 'leaky', now }), projects: [{ name: `p-${KEY.slice(0, 20)}`, kind: 'scripts' }] }));
  writeFileSync(join(f, 'x--broken.onecrew-hub.json'), '{ not json');
  writeFileSync(join(f, 'x--path.onecrew-hub.json'), JSON.stringify({ ...report({ now }), workspace: '/home/ana/shop' }));
  const lena = viewFor(root, f, 'lena', now);
  assert.equal(lena.records.some((p) => p.report.workspace === 'sneaky'), false, 'a report for an ops repository stays in ops whatever it says');
  const owner = viewFor(root, f, 'owner', now);
  const sneaky = owner.records.find((p) => p.report.workspace === 'sneaky')!;
  assert.equal(sneaky.scope, 'project:deploy');
  assert.equal('scope' in sneaky.report || 'note' in sneaky.report, false, 'unknown fields are dropped');
  assert.deepEqual(owner.refused.map((r) => r.file).sort(), ['x--broken.onecrew-hub.json', 'x--leaky.onecrew-hub.json', 'x--path.onecrew-hub.json']);
  assert.match(owner.refused.find((r) => r.file.includes('leaky'))!.why, /carries an API key/);
  assert.throws(() => sanitize({ version: 2 }), /version 1/);
  const old = viewFor(root, f, 'owner', now + 8 * 86_400_000);
  assert.equal(old.records.every((p) => p.stale), true);
});

test('the audit trail shows a removed or changed entry', () => {
  const file = join(tmp('audit'), 'hub', 'audit.jsonl');
  for (const who of ['owner', 'lena', 'dev']) appendAudit(file, { who, what: 'hub view', scope: 'company', outcome: 'ok' });
  assert.deepEqual(verifyAudit(file), { ok: true, entries: 3 });
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
  writeFileSync(file, `${lines[0]}\n${lines[1]!.replace('lena', 'sam')}\n${lines[2]}\n`);
  assert.match(verifyAudit(file).problem!, /entry 2 was changed/);
  writeFileSync(file, `${lines[0]}\n${lines[2]}\n`);
  assert.match(verifyAudit(file).problem!, /missing or moved/);
  writeFileSync(file, `${lines[0]}\n${lines[1]}\n${lines[2]}\n`);
  const next = appendAudit(file, { who: 'x\ny', what: 'sign-in', scope: 'company', outcome: 'refused' });
  assert.equal(next.seq, 4); assert.equal(next.who, 'x y', 'a line break cannot start a fake entry');
  assert.equal(verifyAudit(file).ok, true);
});

test('hub report and hub view through the command, with the view recorded in the audit trail', () => {
  const home = tmp('home');
  const ws = tmp('ws');
  spawnSync('git', ['init', '-q'], { cwd: ws });
  spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/shop-api.git'], { cwd: ws });
  const said: string[] = [];
  assert.equal(hubCommand(['report', '--reporter', 'ana-laptop'], ws, (t) => said.push(t), home), 0);
  assert.match(said.join('\n'), /"repo": "acme\/shop-api"[\s\S]*Nothing was written/);
  const f = tmp('shared');
  assert.equal(hubCommand(['report', '--to', f, '--reporter', 'ana-laptop'], ws, (t) => said.push(t), home), 0);
  assert.deepEqual(readdirSync(f), [`ana-laptop--${basename(ws)}.onecrew-hub.json`]);

  const root = company();
  const out: string[] = [];
  assert.equal(hubCommand(['view', f, '--as', 'dev'], root, (t) => out.push(t), home), 0);
  assert.match(out.join('\n'), /dev sees project:shop-api[\s\S]*project:shop-api\s+\S+ on ana-laptop \(acme\/shop-api\)/);
  assert.equal(hubCommand(['view', f, '--as', 'gone'], root, (t) => out.push(t), home), 1);
  const trail = readAudit(join(home, 'hub', 'audit.jsonl'));
  assert.deepEqual(trail.map((e) => [e.who, e.outcome]), [['dev', 'ok'], ['gone', 'refused']]);
  const v: string[] = [];
  assert.equal(hubCommand(['audit', '--verify'], root, (t) => v.push(t), home), 0);
  assert.match(v[0]!, /whole: 2 entries/);
});
