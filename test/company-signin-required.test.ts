// Requiring the sign-in (issue 215): once a company turns it on, a typed --as <id> is refused everywhere a person is
// named, and --as me, which GitHub vouches for, is the only way to say who you are.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { companyCommand } from '../src/core/company/cli.ts';
import { list } from '../src/core/company/decisions.ts';
import { addEmployee } from '../src/core/company/people.ts';
import { proveActor, setSignInRequired, signInRequired, signInSetting } from '../src/core/company/signin-rule.ts';
import { timeCommand } from '../src/core/company/time-cli.ts';
import { hrCommand } from '../src/core/company/leave-cli.ts';
import { meCommand } from '../src/core/company/me-cli.ts';
import { searchCommand } from '../src/core/knowledge/cli.ts';
import { answerItem, storeAt, type Where } from '../src/core/roles/service.ts';
import type { Pack } from '../src/core/roles/pack.ts';
import { recordRun } from '../src/core/roles/store.ts';
import { hubCommand } from '../src/core/hub/cli.ts';
import { rolePagesApi } from '../src/web/pages.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';

const make = (): string => mkdtempSync(join(tmpdir(), 'crew-signin-'));
/** GitHub, as far as these commands ask it: who is signed in. */
const as = (id: number, login: string): GitHubApi => ({ call: (_m, path) => { if (path === 'user') return { id, login }; throw new Error(`unexpected ${path}`); } });
const OWNER = as(1, 'dana');
const ALICE = as(2, 'alice');
const NOBODY: GitHubApi = { call: () => { throw new Error('not signed in'); } };
const people = (root: string): void => {
  addEmployee(root, { id: 'dana', githubId: 1, login: 'dana', email: 'd@a.test', department: 'ops', position: 'CEO', authority: 'company_owner' });
  addEmployee(root, { id: 'alice', githubId: 2, login: 'alice', email: 'a@a.test', department: 'eng', position: 'Engineer', authority: 'employee', manager: 'dana' });
};
const run = (args: string[], root: string, api: GitHubApi): { code: number; text: string } => { const out: string[] = []; const code = companyCommand(args, root, (t) => out.push(t), api); return { code, text: out.join('\n') }; };

test('without the setting a typed id is still accepted, and --as me is proven', () => {
  const root = make();
  people(root);
  assert.equal(signInRequired(root), false);
  assert.equal(proveActor(root, 'alice', NOBODY), 'alice');
  assert.equal(proveActor(root, 'me', ALICE), 'alice');
  assert.equal(proveActor(root, undefined, NOBODY), undefined);
  assert.throws(() => proveActor(root, 'me', NOBODY), /--as me needs a GitHub sign-in/);
});

test('only a company owner or system administrator, proven by their sign-in, turns it on or off', () => {
  const bare = make();
  assert.throws(() => setSignInRequired(bare, true, 'me', OWNER), /no employee registry exists/);
  const root = make();
  people(root);
  assert.throws(() => setSignInRequired(root, true, 'dana', OWNER), /needs --as me.*--as dana is only a typed id/);
  assert.throws(() => setSignInRequired(root, true, undefined, OWNER), /needs --as me/);
  assert.throws(() => setSignInRequired(root, true, 'me', ALICE), /only company_owner or system_administrator.*alice is employee/);
  assert.throws(() => setSignInRequired(root, true, 'me', NOBODY), /GitHub sign-in/);
  assert.equal(signInRequired(root), false, 'nothing changed after the refusals');
  const on = setSignInRequired(root, true, 'me', OWNER, new Date('2026-12-18T15:00:00Z'));
  assert.equal(on.required, true);
  assert.deepEqual(on.history, [{ required: true, by: 'dana', at: '2026-12-18T15:00:00.000Z' }]);
  assert.throws(() => setSignInRequired(root, false, 'me', ALICE), /alice is employee/);
  const off = setSignInRequired(root, false, 'me', OWNER, new Date('2026-12-18T16:00:00Z'));
  assert.equal(off.required, false);
  assert.equal(off.history.length, 2, 'each change is kept, with who made it');
});

test('a setting file that cannot be read counts as required, never as off', () => {
  const root = make();
  people(root);
  mkdirSync(join(root, '.onecrew', 'company'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'company', 'sign-in.json'), '{"version": 1, "required": "yes"}');
  assert.equal(signInRequired(root), true);
  assert.throws(() => signInSetting(root), /is not a sign-in setting/);
  assert.throws(() => proveActor(root, 'alice', NOBODY), /requires people to sign in/);
  assert.equal(setSignInRequired(root, false, 'me', OWNER).required, false, 'an owner can still repair it by turning it off');
});

test('once required, company commands refuse a typed id and take --as me', () => {
  const root = make();
  people(root);
  assert.equal(run(['signin', 'require', '--as', 'me'], root, OWNER).code, 0);
  const typed = run(['decision', 'propose', 'Move payroll to the 1st', '--action', 'other', '--as', 'alice'], root, ALICE);
  assert.equal(typed.code, 1);
  assert.match(typed.text, /requires people to sign in, so --as alice is not accepted; use --as me/);
  assert.equal(list(root).length, 0, 'nothing is recorded on a refusal');
  assert.equal(run(['decision', 'propose', 'Move payroll to the 1st', '--action', 'other', '--as', 'me'], root, ALICE).code, 0);
  assert.equal(list(root)[0]!.proposedBy, 'alice', 'recorded as the person GitHub vouched for');
  assert.equal(run(['decision', 'propose', 'Draft travel policy', '--action', 'policy', '--as', 'planner', '--agent'], root, NOBODY).code, 0, 'an agent still names itself');
  assert.equal(list(root)[1]!.proposerKind, 'agent');
  const approve = run(['decision', 'approve', list(root)[0]!.id, '--reason', 'fine', '--as', 'dana'], root, OWNER);
  assert.equal(approve.code, 1, 'approving by a typed id is refused too');
  assert.equal(run(['decision', 'approve', list(root)[0]!.id, '--reason', 'fine', '--as', 'me'], root, OWNER).code, 0);
  assert.match(run(['signin', 'status'], root, NOBODY).text, /Sign-in is required[\s\S]*Turned on by dana/);
  assert.match(run(['signin', 'optional', '--as', 'dana'], root, OWNER).text, /needs --as me/);
});

test('once required, timesheets, leave, me and search refuse a typed id', () => {
  const root = make();
  const home = make();
  people(root);
  setSignInRequired(root, true, 'me', OWNER);
  const io = { home, env: {}, api: ALICE, now: new Date('2026-12-18T09:00:00Z'), tz: 'UTC' };
  const refused = /requires people to sign in, so --as alice is not accepted/;
  assert.match(timeCommand('clockin', ['--as', 'alice'], root, io).lines.join('\n'), refused);
  assert.equal(existsSync(join(home, 'records')), false, 'no session was started');
  const clocked = timeCommand('clockin', ['--as', 'me'], root, io);
  assert.equal(clocked.code, 0, clocked.lines.join('\n'));
  assert.match(hrCommand(['leave', 'list', '--as', 'alice'], root, io).lines.join('\n'), refused);
  assert.equal(hrCommand(['leave', 'list', '--as', 'me'], root, io).code, 0);
  assert.match(meCommand(['--as', 'alice'], root, io).lines.join('\n'), refused);
  assert.equal(meCommand(['--as', 'me'], root, io).code, 0);
  const s = searchCommand(['payroll', '--as', 'alice'], root, { home, api: ALICE });
  assert.equal(s.code, 1);
  assert.match(s.lines.join('\n'), refused);
});

test('once required, an Inbox answer and a hub view refuse a typed id', async () => {
  const w: Where = { root: make(), home: make() };
  people(w.root);
  setSignInRequired(w.root, true, 'me', OWNER);
  const st = storeAt(w);
  const pack = { name: 'cfo', outputs: ['inbox'] as Pack['outputs'], autonomy: { inbox: 'act' } as Pack['autonomy'], runner: 'builtin:x', reportsTo: [] as string[] };
  recordRun(st, pack, { findings: [{ subject: 'cash', kind: 'runway', title: 'Runway is under six months', severity: 'high', evidence: [{ source: 'ledger', ref: 'Nov' }] }] }, { roles: ['cfo'], now: 1 });
  const id = st.items()[0]!.id;
  await assert.rejects(answerItem(w, id, 'done', { now: 2, as: { id: 'dana' }, api: OWNER }), /--as dana is not accepted/);
  assert.equal(storeAt(w).items()[0]!.status, 'open');
  recordRun(st, pack, { findings: [{ subject: 'cash', kind: 'burn', title: 'Burn doubled', severity: 'high', evidence: [{ source: 'ledger', ref: 'Dec' }] }] }, { roles: ['cfo'], now: 3 });
  const web = st.items().find((i) => i.id !== id)!.id;
  const done = await rolePagesApi(w, ALICE).actions['inbox-done']!.run({ id: web, by: 'dana' }) as { history?: unknown };
  assert.ok(done);
  assert.match(JSON.stringify(storeAt(w).items().find((i) => i.id === web)), /"alice"/, 'the web answer is recorded as the signed-in person, not the typed one');
  assert.doesNotMatch(JSON.stringify(storeAt(w).items().find((i) => i.id === web)), /"dana"/);
  assert.equal((await answerItem(w, id, 'done', { now: 2, as: { id: 'me' }, api: OWNER })).status, 'read');
  const out: string[] = [];
  assert.equal(await hubCommand(['view', w.root, '--as', 'dana'], w.root, (t) => out.push(t), w.home, { api: OWNER }), 1);
  assert.match(out.join('\n'), /--as dana is not accepted/);
});
