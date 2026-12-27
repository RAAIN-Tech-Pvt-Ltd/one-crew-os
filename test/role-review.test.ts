import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CHART, READERS } from '../src/core/roles/builtin.ts';
import { weeklyReview, weeklyRoles, weekStart } from '../src/core/roles/review.ts';
import { packsAt, scheduleRole } from '../src/core/roles/service.ts';
import { limitsIn, recordRun, RoleStore, type RawFinding } from '../src/core/roles/store.ts';

const temp = (): string => mkdtempSync(join(tmpdir(), 'role-review-'));
const friday = new Date(2026, 11, 18, 17, 0).getTime();
const role = (name: string) => ({ name, outputs: ['inbox'] as never, autonomy: { inbox: 'act' } as never });
const finding = (subject: string, kind: string, severity: RawFinding['severity'], title = `${subject} ${kind}`): RawFinding => ({ subject, kind, severity, title, evidence: [{ source: 'repository', ref: subject }] });

test('the weekly review waits until every weekly role has run this week, finished or failed', () => {
  const store = new RoleStore(temp(), temp());
  const roles = ['cpo', 'designer'];
  recordRun(store, role('designer'), { findings: [] }, { now: weekStart(friday) - 1 });
  recordRun(store, role('cpo'), { findings: [] }, { now: friday - 3_600_000 });
  assert.deepEqual(weeklyReview(store, { roles, objectives: [], now: friday }).waiting, ['designer'], 'last week\'s run does not count');
  const failed = recordRun(store, role('designer'), { not: 'an output' }, { now: friday - 60_000 });
  assert.notEqual(failed.log.outcome, 'ok');
  assert.deepEqual(weeklyReview(store, { roles, objectives: [], now: friday }).waiting, []);
});

test('the weekly review lists at most five decisions, most severe and oldest first, each linked to its findings', () => {
  const store = new RoleStore(temp(), temp());
  const day = 86_400_000;
  recordRun(store, role('cto'), { findings: [finding('o/a', 'pipeline-broken', 'high', 'The checkout pipeline keeps failing')] }, { now: friday - 2 * day });
  recordRun(store, role('qa'), { findings: [finding('o/b', 'flaky', 'medium'), finding('o/c', 'flaky', 'low'), finding('o/d', 'flaky', 'low')] }, { now: friday - 3 * day });
  recordRun(store, role('hr'), { findings: [finding('o/e', 'single-person-dependency', 'medium'), finding('o/f', 'x', 'low'), finding('o/g', 'y', 'high')] }, { now: friday - day });
  const r = weeklyReview(store, { roles: [], objectives: ['Faster checkout'], now: friday });
  assert.equal(r.decisions.length, 5);
  assert.deepEqual(r.decisions.map((d) => d.severity), ['high', 'high', 'medium', 'medium', 'low']);
  assert.equal(r.decisions[0]!.title, 'The checkout pipeline keeps failing', 'the older high finding comes first');
  assert.equal(r.decisions[0]!.objective, 'Faster checkout');
  const ids = new Set(store.findings().map((f) => f.id));
  for (const d of r.decisions) { assert.ok(d.findings.length > 0); for (const id of d.findings) assert.ok(ids.has(id), id); }
  for (const d of r.decisions) assert.ok(r.lines.some((l) => l.includes(d.findings[0]!)), 'each line names its findings');
  assert.equal(r.lines.length, 6);
});

test('a finding raised by two roles is one decision in the review', () => {
  const store = new RoleStore(temp(), temp());
  recordRun(store, role('cto'), { findings: [finding('o/app', 'pipeline-broken', 'medium')] }, { now: friday - 1000 });
  recordRun(store, role('qa'), { findings: [finding('O/app ', 'pipeline-broken', 'high', 'Every run fails')] }, { now: friday - 500 });
  const r = weeklyReview(store, { roles: [], objectives: [], now: friday });
  assert.equal(r.decisions.length, 1);
  assert.deepEqual(r.decisions[0]!.roles, ['cto', 'qa']);
  assert.equal(r.decisions[0]!.findings.length, 2);
  assert.equal(r.decisions[0]!.severity, 'high');
  assert.equal(r.decisions[0]!.title, 'Every run fails');
});

test('the CEO writes the review from the switched-on weekly roles', () => {
  const store = new RoleStore(temp(), temp());
  const packs = [{ name: 'cpo', cadence: 'weekly mon 09:00' }, { name: 'security', cadence: 'daily 07:00' }, { name: 'designer', cadence: 'weekly mon 10:00' }, { name: 'ceo', cadence: 'weekly fri 16:00' }];
  const settings = { connections: [], enabled: ['cpo', 'security', 'ceo'] };
  assert.deepEqual(weeklyRoles(packs, settings, 'ceo'), ['cpo']);
  const out = READERS.ceo!({ root: '.', settings, api: { call: () => ({}) }, now: friday, store, packs: packs as never });
  assert.match(out.brief![0]!, /waits for cpo/);
  recordRun(store, role('cpo'), { findings: [finding('Offline mode', 'objective-without-work', 'medium')] }, { now: friday - 1000 });
  assert.match(READERS.ceo!({ root: '.', settings, api: { call: () => ({}) }, now: friday, store, packs: packs as never }).brief![0]!, /^Weekly review: 1 decision for you/);
});

// Roll-up level by level.

const charted = (name: string) => ({ ...role(name), reportsTo: [...(CHART[name] ?? [])] });
const tops = (store: RoleStore) => ({
  ceo: weeklyReview(store, { roles: [], objectives: [], now: friday, chart: CHART, top: 'ceo', otherTops: ['chief-of-staff'] }),
  cos: weeklyReview(store, { roles: [], objectives: [], now: friday, chart: CHART, top: 'chief-of-staff', name: 'Daily report', when: 'today' }),
});

test('a medium note settled at the team lead never reaches either top report', () => {
  const store = new RoleStore(temp(), temp());
  recordRun(store, charted('developer'), { findings: [finding('login', 'flaky-test', 'medium', 'The login test is flaky')] }, { now: friday - 1000 });
  const { ceo, cos } = tops(store);
  assert.deepEqual(ceo.decisions, []);
  assert.deepEqual(cos.decisions, []);
  assert.match(ceo.lines[0]!, /^Weekly review: no role has an open finding for you this week\.$/);
});

test('an unsettled finding reaches its own top through the roles above it, with the path named', () => {
  const store = new RoleStore(temp(), temp());
  recordRun(store, charted('architect'), { findings: [finding('billing', 'coupling', 'high', 'Billing and orders share one database table')] }, { now: friday - 2000 });
  recordRun(store, charted('developer'), { findings: [finding('deploy', 'broken', 'medium', 'Deploys fail on every run'), finding('auth', 'secret', 'low', 'A token sits in the auth tests')].map((f, i) => (i ? { ...f, escalate: true } : { ...f, severity: 'critical' as const })) }, { now: friday - 1000 });
  const { ceo, cos } = tops(store);
  assert.deepEqual(ceo.decisions.map((d) => d.title), ['Billing and orders share one database table']);
  assert.deepEqual(ceo.decisions[0]!.through, ['cto']);
  assert.match(ceo.lines[1]!, /raised by architect; came up through cto;/);
  assert.deepEqual(cos.decisions.map((d) => d.title), ['Deploys fail on every run', 'A token sits in the auth tests']);
  assert.deepEqual(cos.decisions[0]!.through, ['team-lead', 'project-manager']);
  assert.match(cos.lines[1]!, /raised by developer; came up through team-lead and project-manager;/);
  assert.match(cos.lines[0]!, /^Daily report: 2 decisions for you today\.$/);
});

test('a note sent straight to a top is in its report; each roll-up keeps to five linked decisions', () => {
  const store = new RoleStore(temp(), temp());
  recordRun(store, charted('cfo'), { findings: [finding('2026-12', 'over-budget', 'medium', 'Spending passed the budget')] }, { now: friday - 3000 });
  for (let i = 0; i < 7; i++) recordRun(store, charted('qa'), { findings: [finding(`t${i}`, 'broken', 'high', `Test ${i} broke`)] }, { now: friday - 2000 + i });
  const { ceo, cos } = tops(store);
  assert.deepEqual(ceo.decisions.map((d) => d.title), ['Spending passed the budget'], 'a medium note to the CEO reached it');
  assert.equal(cos.decisions.length, 5);
  // A role with no chart of its own reaches the CEO, not the chief of staff.
  recordRun(store, role('custom-role'), { findings: [finding('x', 'y', 'high', 'A custom role found something')] }, { now: friday - 100 });
  assert.ok(tops(store).ceo.decisions.some((d) => d.title === 'A custom role found something'));
  assert.ok(!tops(store).cos.decisions.some((d) => d.title === 'A custom role found something'));
  const ids = new Set(store.findings().map((f) => f.id));
  for (const d of cos.decisions) { assert.ok(d.findings.length); for (const id of d.findings) assert.ok(ids.has(id)); assert.ok(cos.lines.some((l) => l.includes(`Findings: ${d.findings.join(', ')}.`))); }
});

test('the chief of staff report holds its decisions, the company records and a count of the rest', () => {
  const store = new RoleStore(temp(), temp());
  for (let i = 0; i < 8; i++) recordRun(store, charted('qa'), { findings: [finding(`t${i}`, 'broken', 'high', `Test ${i} broke`)] }, { now: friday - 2000 + i });
  recordRun(store, charted('architect'), { findings: [finding('billing', 'coupling', 'high')] }, { now: friday - 1000 });
  const out = READERS['chief-of-staff']!({ root: temp(), settings: { connections: [], enabled: [] }, api: { call: () => ({}) }, store, now: friday }).brief!;
  assert.match(out[0]!, /^Daily report: 5 decisions for you today\.$/);
  assert.equal(out.at(-1), '4 more open in your Inbox: onecrew inbox lists them.', 'three more from QA and the architect\'s, which is the CEO\'s to decide');
  assert.ok(out.length <= 12);
});

test('a company that sets decisions to 3 gets at most three decisions in each roll-up, and the rest counted', () => {
  const store = new RoleStore(temp(), temp());
  for (const [i, sev] of (['critical', 'high', 'high', 'medium', 'low'] as const).entries()) recordRun(store, role('qa'), { findings: [finding(`s${i}`, 'k', sev)] }, { now: friday - 1000 });
  const r = weeklyReview(store, { roles: [], objectives: [], now: friday, max: limitsIn({ limits: { decisions: 3 } }).decisions, countLeft: true });
  assert.equal(r.decisions.length, 3);
  assert.equal(r.left, 2);
  assert.equal(r.lines.at(-1), '2 more matters not listed here: onecrew inbox lists them.');
  const cos = READERS['chief-of-staff']!({ root: temp(), settings: { connections: [], enabled: [], limits: { decisions: 3 } }, api: { call: () => ({}) }, now: friday, store, packs: [] });
  assert.match(cos.brief![0]!, /^Daily report: 3 decisions for you today\.$/);
  assert.match(cos.brief!.at(-1)!, /^2 more open in your Inbox/);
});

test('a company chooses when an assistant runs, and goes back to its own time', () => {
  const w = { root: temp(), home: temp() }, of = () => packsAt(w).packs.find((p) => p.name === 'cto')!, usual = of().cadence;
  assert.match(scheduleRole(w, 'cto', 'Weekly  Mon 07:30'), /runs weekly mon 07:30/);
  assert.deepEqual([of().cadence, of().usual], ['weekly mon 07:30', usual ?? 'manual']);
  scheduleRole(w, 'cto', 'manual');
  assert.equal(of().cadence, undefined);
  assert.throws(() => scheduleRole(w, 'cto', 'once 2027-01-05 09:00'), /runs again and again/);
  assert.throws(() => scheduleRole(w, 'cto', 'whenever'));
  scheduleRole(w, 'cto', 'usual');
  assert.deepEqual([of().cadence, of().usual], [usual, undefined]);
});
