// The People and Decisions web pages (epic 167): the same registry and register the company commands use, read and
// decided through the same rules, with no email addresses shown.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { approve, list, propose } from '../src/core/company/decisions.ts';
import { addEmployee, importSnapshot } from '../src/core/company/people.ts';
import { setSignInRequired } from '../src/core/company/signin-rule.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';
import { companyPagesApi } from '../src/web/company-pages.ts';

const as = (id: number, login: string): GitHubApi => ({ call: (_m, path) => { if (path === 'user') return { id, login }; throw new Error(`unexpected ${path}`); } });
const NOBODY: GitHubApi = { call: () => { throw new Error('not signed in'); } };

function company(): string {
  const root = mkdtempSync(join(tmpdir(), 'crew-company-pages-'));
  addEmployee(root, { id: 'dana', githubId: 1, login: 'dana', email: 'd@a.test', department: 'ops', position: 'CEO', authority: 'company_owner' });
  addEmployee(root, { id: 'alice', githubId: 2, login: 'alice', email: 'a@a.test', department: 'eng', position: 'Engineer', authority: 'employee', manager: 'dana' });
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [{ slug: 'eng', members: [1, 2], repos: [{ repo: 'acme/app', permission: 'write' }] }] });
  return root;
}
type Person = { id: string; manager?: string; teams: string[]; access: Record<string, string>; onboarding: unknown };
type Row = { id: string; title: string; state: string; approvers: string[]; approval?: { by: string; reason: string }; rejection?: { by: string; reason: string } };

test('People lists each person with their teams and access, and never an email address', () => {
  const root = company();
  const got = companyPagesApi(root, NOBODY).endpoints.people!(new URLSearchParams()) as { signInRequired: boolean; people: Person[] };
  assert.equal(got.signInRequired, false);
  assert.deepEqual(got.people.map((p) => p.id), ['dana', 'alice']);
  const alice = got.people.find((p) => p.id === 'alice')!;
  assert.equal(alice.manager, 'dana');
  assert.deepEqual(alice.teams, ['eng']);
  assert.equal(alice.access['acme/app'], 'write');
  assert.equal(alice.onboarding, null);
  assert.doesNotMatch(JSON.stringify(got), /@a\.test|email/);
});

test('Decisions are newest first, with their state and who may approve them', () => {
  const root = company();
  writeFileSync(join(root, 'offer.md'), 'Offer to lee\n');
  const a = propose(root, { title: 'Hire lee', action: 'hiring', artifact: 'offer.md', by: { id: 'hr-bot', kind: 'agent' } });
  const b = propose(root, { title: 'New budget', action: 'budget', by: { id: 'alice', kind: 'human' } });
  approve(root, a.id, { id: 'dana', kind: 'human' }, 'budget agreed');
  const got = companyPagesApi(root, NOBODY).endpoints.decisions!(new URLSearchParams()) as { decisions: Row[] };
  assert.deepEqual(got.decisions.map((d) => d.id), [b.id, a.id]);
  assert.equal(got.decisions[0]!.state, 'proposed');
  assert.equal(got.decisions[1]!.state, 'approved');
  assert.equal(got.decisions[1]!.approval!.by, 'dana');
  assert.ok(got.decisions[0]!.approvers.includes('company_owner'));
  // A change to what was approved shows as stale, as `company decision list` shows it.
  writeFileSync(join(root, 'offer.md'), 'Offer to lee, at a higher salary\n');
  const later = companyPagesApi(root, NOBODY).endpoints.decisions!(new URLSearchParams()) as { decisions: Row[] };
  assert.equal(later.decisions[1]!.state, 'stale');
});

test('approving asks the browser to confirm, and keeps every rule the terminal has', () => {
  const root = company();
  const d = propose(root, { title: 'New budget', action: 'budget', by: { id: 'alice', kind: 'human' } });
  const { actions } = companyPagesApi(root, NOBODY);
  assert.equal(actions['decision-approve']!.confirm, true);
  assert.equal(actions['decision-reject']!.confirm, undefined);
  const ok = (name: string, body: Record<string, unknown>) => actions[name]!.run(body) as { said: string };
  assert.throws(() => ok('decision-approve', { id: d.id, by: 'dana' }), /a reason is required/);
  assert.throws(() => ok('decision-approve', { id: d.id, reason: 'fine' }), /by \(your employee id\) is required/);
  assert.throws(() => ok('decision-approve', { id: 'D-0099', by: 'dana', reason: 'fine' }), /no decision D-0099/);
  assert.throws(() => ok('decision-approve', { id: d.id, by: 'alice', reason: 'mine' }), /cannot approve/);
  assert.equal(list(root)[0]!.status, 'proposed');
  assert.match(ok('decision-approve', { id: d.id, by: 'dana', reason: 'fine' }).said, new RegExp(`${d.id} approved by dana`));
  assert.equal(list(root)[0]!.status, 'approved');
  const e = propose(root, { title: 'Second budget', action: 'budget', by: { id: 'alice', kind: 'human' } });
  assert.throws(() => ok('decision-reject', { id: e.id, by: 'dana' }), /a reason is required/);
  assert.match(ok('decision-reject', { id: e.id, by: 'dana', reason: 'too much' }).said, /rejected by dana/);
  assert.equal(list(root).find((x) => x.id === e.id)!.status, 'rejected');
});

test('where the company requires the sign-in, the person deciding is the GitHub sign-in, whatever was typed', () => {
  const root = company();
  setSignInRequired(root, true, 'me', as(1, 'dana'));
  const d = propose(root, { title: 'New budget', action: 'budget', by: { id: 'alice', kind: 'human' } });
  // alice is signed in; typing dana does not make her dana, so this is the proposer approving her own.
  assert.throws(() => companyPagesApi(root, as(2, 'alice')).actions['decision-approve']!.run({ id: d.id, by: 'dana', reason: 'x' }), /cannot approve/);
  assert.throws(() => companyPagesApi(root, NOBODY).actions['decision-approve']!.run({ id: d.id, reason: 'x' }), /sign-in/);
  const said = companyPagesApi(root, as(1, 'dana')).actions['decision-approve']!.run({ id: d.id, reason: 'fine' }) as { said: string };
  assert.match(said.said, /approved by dana/);
  assert.equal((companyPagesApi(root, NOBODY).endpoints.people!(new URLSearchParams()) as { signInRequired: boolean }).signInRequired, true);
});
