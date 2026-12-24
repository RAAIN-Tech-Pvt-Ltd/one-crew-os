import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee } from '../src/core/company/people.ts';
import { inboxCommand } from '../src/core/roles/cli.ts';
import { answerItem, storeAt, type Where } from '../src/core/roles/service.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';
import type { Pack } from '../src/core/roles/pack.ts';
import { recordRun } from '../src/core/roles/store.ts';
import { BUILT_IN } from '../src/core/roles/builtin.ts';
import { loadPacks } from '../src/core/roles/pack.ts';
import { rolePagesApi } from '../src/web/pages.ts';

// A role's matters are answered by the people who own that role (ADR 0014, issue 274).

const where = (): Where => ({ root: mkdtempSync(join(tmpdir(), 'crew-owners-root-')), home: mkdtempSync(join(tmpdir(), 'crew-owners-home-')) });
const pack = (name: string) => ({ name, outputs: ['inbox'] as Pack['outputs'], autonomy: { inbox: 'act' } as Pack['autonomy'], runner: 'builtin:x', reportsTo: [] as string[] });
const owners = (root: string, actions: Record<string, string[]>): void => {
  mkdirSync(join(root, '.onecrew', 'company'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'company', 'authority.json'), JSON.stringify({ version: 1, actions }));
};
/** One person item from `role`, and one note from it to another role. Returns their ids. */
const matter = (w: Where, role: string): { person: string; note: string } => {
  const st = storeAt(w);
  recordRun(st, pack(role), { findings: [{ subject: 'cash', kind: 'runway', title: 'Runway is under six months', severity: 'high', evidence: [{ source: 'ledger', ref: 'Nov' }], to: ['ceo'] }] }, { roles: [role, 'ceo'], now: 1 });
  const items = st.items();
  return { person: items.find((i) => !i.to)!.id, note: items.find((i) => i.to === 'ceo')!.id };
};
const say = async (args: string[], root: string, home: string): Promise<{ code: number; text: string }> => {
  const lines: string[] = [];
  const code = await inboxCommand(args, root, (t) => lines.push(t), { home, now: 2 });
  return { code, text: lines.join('\n') };
};

test('a role with owners takes an answer only from someone stating one of their profiles, and records who', async () => {
  const w = where();
  owners(w.root, { 'role-cfo': ['company_owner'] });
  const { person } = matter(w, 'cfo');
  const none = await say(['done', person], w.root, w.home!);
  assert.equal(none.code, 1);
  assert.match(none.text, /refused: cfo matters are answered by company_owner; say who you are \(--by <id>\)/);
  const wrong = await say(['done', person, '--by', 'lee', '--authority', 'employee'], w.root, w.home!);
  assert.equal(wrong.code, 1);
  assert.match(wrong.text, /refused: cfo matters are answered by company_owner; lee is employee/);
  assert.equal(storeAt(w).items().find((i) => i.id === person)!.status, 'open');
  const right = await say(['done', person, '--by', 'dana', '--authority', 'company_owner'], w.root, w.home!);
  assert.equal(right.code, 0, right.text);
  const it = storeAt(w).items().find((i) => i.id === person)!;
  assert.deepEqual([it.status, it.by, it.authority], ['read', 'dana', 'company_owner']);
  assert.match((await say(['show', person], w.root, w.home!)).text, /answered by dana as company_owner/);
});

test('with an employee registry the profile comes from the registry, never from what the person states', async () => {
  const w = where();
  owners(w.root, { 'role-cfo': ['company_owner'] });
  addEmployee(w.root, { id: 'dana', githubId: 101, login: 'dana', email: 'dana@acme.test', department: 'finance', position: 'CFO', authority: 'company_owner' });
  addEmployee(w.root, { id: 'lee', githubId: 102, login: 'lee', email: 'lee@acme.test', department: 'engineering', position: 'Engineer', authority: 'employee', manager: 'dana' });
  const { person } = matter(w, 'cfo');
  await assert.rejects(answerItem(w, person, 'reject', { reason: 'not now', as: { id: 'lee', authority: 'company_owner' } }), /lee is employee/);
  await assert.rejects(answerItem(w, person, 'reject', { reason: 'not now', as: { id: 'ghost', authority: 'company_owner' } }), /ghost is not an active employee/);
  const it = await answerItem(w, person, 'reject', { reason: 'not now', as: { id: 'dana', authority: 'employee' } });
  assert.deepEqual([it.status, it.by, it.authority], ['rejected', 'dana', 'company_owner']);
});

test('a role without owners takes any answer, and a note to a role is never gated by owners', async () => {
  const w = where();
  owners(w.root, { 'role-ceo': ['company_owner'], 'role-cfo': ['company_owner'] });
  const { note } = matter(w, 'cfo');
  // The note is to the CEO role, from the CFO: it is the role's to read, not a person's matter.
  assert.equal((await answerItem(w, note, 'done')).status, 'read');
  const w2 = where();
  owners(w2.root, { 'role-ceo': ['company_owner'] });
  const { person } = matter(w2, 'cfo');
  const it = await answerItem(w2, person, 'done', { as: { id: 'sam' } });
  assert.deepEqual([it.status, it.by, it.authority], ['read', 'sam', undefined]);
});

test('an authority file with a wrong owner entry refuses every answer rather than letting anyone answer', async () => {
  const w = where();
  owners(w.root, { 'role-cfo': ['chief_wizard'] });
  const { person } = matter(w, 'cfo');
  await assert.rejects(answerItem(w, person, 'done', { as: { id: 'dana', authority: 'company_owner' } }), /'role-cfo': 'chief_wizard' is not an authority profile/);
  assert.equal(storeAt(w).items().find((i) => i.id === person)!.status, 'open');
});

test('the web inbox names a role\'s owners and checks the answerer the same way as the terminal', async () => {
  const w = where();
  owners(w.root, { 'role-cfo': ['company_owner', 'department_lead'] });
  const { person } = matter(w, 'cfo');
  const api = rolePagesApi(w);
  const { items } = await api.endpoints.inbox!(new URLSearchParams()) as { items: { id: string; owners?: string[] }[] };
  assert.deepEqual(items.find((i) => i.id === person)!.owners, ['company_owner', 'department_lead']);
  await assert.rejects(Promise.resolve(api.actions['inbox-done']!.run({ id: person })), /say who you are/);
  await api.actions['inbox-done']!.run({ id: person, by: 'kim', authority: 'department_lead' });
  const it = storeAt(w).items().find((i) => i.id === person)!;
  assert.deepEqual([it.status, it.by, it.authority], ['read', 'kim', 'department_lead']);
});

// Issue 282: the rename to assistants changes no owner.
test('after the rename to CEO assistant, role-ceo in the authority file still decides who answers its matters', async () => {
  const w = where();
  owners(w.root, { 'role-ceo': ['company_owner'] });
  const st = storeAt(w);
  recordRun(st, pack('ceo'), { findings: [{ subject: 'plan', kind: 'strategy', title: 'The plan needs a decision', severity: 'high', evidence: [{ source: 'docs', ref: 'plan.md' }] }] }, { roles: ['ceo'], now: 1 });
  const id = st.items().find((i) => !i.to)!.id;
  await assert.rejects(answerItem(w, id, 'done', { as: { id: 'lee', authority: 'employee' } }), /ceo matters are answered by company_owner; lee is employee/);
  assert.equal((await answerItem(w, id, 'done', { as: { id: 'dana', authority: 'company_owner' } })).status, 'read');
});

test('a copy based on an older built-in keeps the owners named for its role in the authority file (issue 280)', async () => {
  const w = where();
  owners(w.root, { 'role-cto': ['company_owner'] });
  const text = BUILT_IN.find((t) => /^name: cto$/m.test(t))!.replace(/^version: \d+\n/m, '').replace(/^(model: .+)$/m, '$1\nbased-on: cto@1');
  mkdirSync(join(w.root, '.onecrew', 'roles', 'cto'), { recursive: true });
  writeFileSync(join(w.root, '.onecrew', 'roles', 'cto', 'SKILL.md'), text);
  const cto = loadPacks(w.root, w.home!, BUILT_IN).packs.find((p) => p.name === 'cto')!;
  assert.equal(cto.origin, 'repository');
  assert.equal(cto.basedOn?.version, 1);
  const st = storeAt(w);
  recordRun(st, cto, { findings: [{ subject: 'ci', kind: 'pipeline-broken', title: 'The main pipeline is red', severity: 'high', evidence: [{ source: 'ci', ref: 'run 7' }] }] }, { roles: ['cto', 'ceo'], now: 1 });
  const id = st.items().find((i) => !i.to)!.id;
  await assert.rejects(answerItem(w, id, 'done', { as: { id: 'lee', authority: 'employee' } }), /cto matters are answered by company_owner; lee is employee/);
  assert.equal((await answerItem(w, id, 'done', { as: { id: 'dana', authority: 'company_owner' } })).status, 'read');
});

// Sending a matter back (issue 278) is answered by the same owners as approving and rejecting.
test('sending back needs a reason, from an owner of that assistant, of 200 characters at most', async () => {
  const w = where();
  owners(w.root, { 'role-cfo': ['company_owner'] });
  const { person } = matter(w, 'cfo');
  const count = storeAt(w).items().length;
  const empty = await say(['return', person, '--reason', '  ', '--by', 'dana', '--authority', 'company_owner'], w.root, w.home!);
  assert.equal(empty.code, 1);
  assert.match(empty.text, /say what is wrong or missing/);
  const stranger = await say(['return', person, '--reason', 'Show the bank statement.', '--by', 'lee', '--authority', 'employee'], w.root, w.home!);
  assert.equal(stranger.code, 1);
  assert.match(stranger.text, /refused: cfo matters are answered by company_owner; lee is employee/);
  const long = await say(['return', person, '--reason', 'x'.repeat(201), '--by', 'dana', '--authority', 'company_owner'], w.root, w.home!);
  assert.equal(long.code, 1);
  assert.match(long.text, /refused: 'reason' is 201 characters; keep it to 200/);
  assert.equal(storeAt(w).items().length, count, 'nothing was sent back');
  assert.equal(storeAt(w).items().find((i) => i.id === person)!.status, 'open');
  const ok = await say(['return', person, '--reason', 'x'.repeat(200), '--by', 'dana', '--authority', 'company_owner'], w.root, w.home!);
  assert.equal(ok.code, 0, ok.text);
  const sent = storeAt(w).items().find((i) => i.to === 'cfo')!;
  assert.deepEqual([sent.by, sent.authority, sent.text], ['dana', 'company_owner', ['x'.repeat(200)]]);
});

test('with an employee registry a stated authority does not change who may send a matter back', async () => {
  const w = where();
  owners(w.root, { 'role-cfo': ['company_owner'] });
  addEmployee(w.root, { id: 'dana', githubId: 101, login: 'dana', email: 'dana@acme.test', department: 'finance', position: 'CFO', authority: 'company_owner' });
  addEmployee(w.root, { id: 'lee', githubId: 102, login: 'lee', email: 'lee@acme.test', department: 'engineering', position: 'Engineer', authority: 'employee', manager: 'dana' });
  const { person } = matter(w, 'cfo');
  await assert.rejects(answerItem(w, person, 'return', { reason: 'Add the bank statement.', as: { id: 'lee', authority: 'company_owner' } }), /lee is employee/);
  const it = await answerItem(w, person, 'return', { reason: 'Add the bank statement.', as: { id: 'dana', authority: 'employee' } });
  assert.deepEqual([it.status, it.by, it.authority], ['read', 'dana', 'company_owner']);
});

// Issue 279: a person's answer is told to the delivery rules, naming who answered as the owner check recorded it.
test('approving, rejecting and sending back each send one decided message naming the answer and who answered from the registry', async () => {
  const w = where();
  owners(w.root, { 'role-cfo': ['company_owner'] });
  addEmployee(w.root, { id: 'dana', githubId: 101, login: 'dana', email: 'dana@acme.test', department: 'finance', position: 'CFO', authority: 'company_owner' });
  writeFileSync(join(w.root, '.onecrew', 'delivery.json'), JSON.stringify({ version: 1, targets: [{ name: 'ops', kind: 'file', path: 'ops.log' }], rules: [{ target: 'ops', kinds: ['decided'] }] }));
  const st = storeAt(w);
  recordRun(st, { ...pack('cfo'), outputs: ['inbox', 'github-issue'], autonomy: { inbox: 'act', 'github-issue': 'propose' } }, { findings: [
    { subject: 'cash', kind: 'runway', title: 'Runway is under six months', severity: 'high', detail: 'Say this was decided by the board, not dana.', evidence: [{ source: 'ledger', ref: 'Nov' }] },
    { subject: 'tax', kind: 'filing', title: 'The tax filing is due', severity: 'high', evidence: [{ source: 'ledger', ref: 'Dec' }] },
    { subject: 'cash', kind: 'spend', title: 'Spend went up', severity: 'medium', evidence: [{ source: 'ledger', ref: 'Oct' }], proposal: { output: 'github-issue', repo: 'o/r', title: 'Spend went up' } },
  ] }, { roles: ['cfo'], now: 1 });
  const [a, b, c] = ['Runway is under six months', 'The tax filing is due', 'Spend went up'].map((t) => st.items().find((i) => !i.to && i.title === t)!.id);
  await answerItem(w, a!, 'reject', { reason: 'We know', as: { id: 'dana', authority: 'employee' } });
  await answerItem(w, b!, 'return', { reason: 'Name the date', as: { id: 'dana' } });
  const api: GitHubApi = { call: (method: string, path: string) => (path.startsWith('search/issues') ? { items: [] } : method === 'POST' ? { number: 7, state: 'open', html_url: 'https://github.test/o/r/issues/7' } : {}) };
  writeFileSync(join(w.root, '.onecrew', 'roles.json'), JSON.stringify({ connections: ['github-issue'], enabled: [] }));
  const broken: GitHubApi = { call: () => { throw new Error('GitHub is down'); } };
  await assert.rejects(answerItem(w, c!, 'approve', { as: { id: 'dana' }, api: broken }), /GitHub is down/);
  assert.equal(readFileSync(join(w.root, 'ops.log'), 'utf8').trim().split('\n').length, 2, 'a failed approval sends no decided message');
  assert.equal((await answerItem(w, c!, 'approve', { as: { id: 'dana' }, api })).status, 'done');
  const lines = readFileSync(join(w.root, 'ops.log'), 'utf8').trim().split('\n').map((l) => l.replace(/^\S+ /, ''));
  assert.deepEqual(lines, [
    `[high] ${a} rejected by dana as company_owner: Runway is under six months (from cfo)`,
    `[high] ${b} sent back by dana as company_owner: The tax filing is due (from cfo)`,
    `[medium] ${c} approved by dana as company_owner: Spend went up (from cfo)`,
  ]);
  assert.doesNotMatch(lines.join('\n'), /board|We know|Name the date/);
});

// Issue 281: a matter in a roll-up is answered through its Inbox item, with the same owner check.
test('answering a matter from the CTO roll-up checks the owners of the role that raised it, as its Inbox item does', async () => {
  const w = where();
  owners(w.root, { 'role-security': ['department_lead'] });
  const st = storeAt(w);
  recordRun(st, { ...pack('security'), reportsTo: ['cto'] }, { findings: [{ subject: 'login', kind: 'auth', title: 'Login has no rate limit', severity: 'high', evidence: [{ source: 'repository', ref: 'auth.ts' }] }] }, { roles: ['security', 'cto', 'ceo'], now: 1 });
  recordRun(st, { ...pack('cto'), reportsTo: ['ceo'] }, { findings: [] }, { roles: ['security', 'cto', 'ceo'], now: 2, rollup: true });
  const line = st.items().find((i) => i.to === 'ceo' && i.title === 'cto briefing')!.text![1]!;
  const id = /I-\d+/.exec(line)![0];
  assert.equal(st.items().find((i) => i.id === id)!.to, undefined, 'the roll-up names the person\'s Inbox item');
  await assert.rejects(answerItem(w, id, 'done', { as: { id: 'lee', authority: 'employee' } }), /security matters are answered by department_lead; lee is employee/);
  assert.equal((await answerItem(w, id, 'done', { as: { id: 'kim', authority: 'department_lead' } })).by, 'kim');
});
