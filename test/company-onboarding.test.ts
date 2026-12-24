// Onboarding (issue 174): GitHub access is granted on an approved hiring decision, by a person who may approve hiring,
// and each grant is read back; onboarding is complete only when GitHub confirms every grant.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { approve, propose } from '../src/core/company/decisions.ts';
import { hire } from '../src/core/company/hiring.ts';
import { onboard, onboardingOf, parseRepoGrant, type OnboardSeam } from '../src/core/company/onboard.ts';
import { addEmployee, importSnapshot, resolve, setStatus, snapshot, type Permission } from '../src/core/company/people.ts';
import { addRepo, addUnit, setPolicy } from '../src/core/company/scopes.ts';
import { companyCommand } from '../src/core/company/cli.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';

const NOBODY: GitHubApi = { call: () => { throw new Error('not signed in'); } };

/** dana owns the company; ann is an employee; lee is hired on D-0001. */
function company(): { root: string; decision: string } {
  const root = mkdtempSync(join(tmpdir(), 'crew-onboard-'));
  addEmployee(root, { id: 'dana', githubId: 1, login: 'dana', email: 'd@a.test', department: 'eng', position: 'CEO', authority: 'company_owner' });
  addEmployee(root, { id: 'ann', githubId: 3, login: 'ann', email: 'a@a.test', department: 'eng', position: 'Engineer', authority: 'employee' });
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [{ slug: 'eng', members: [1, 3], repos: [{ repo: 'acme/app', permission: 'write' }] }, { slug: 'ops', members: [1], repos: [{ repo: 'acme/infra', permission: 'admin' }] }] });
  const d = propose(root, { title: 'Hire lee', action: 'hiring', by: { id: 'hr-bot', kind: 'agent' } });
  approve(root, d.id, { id: 'dana', kind: 'human' }, 'budget agreed');
  hire(root, { id: 'lee', githubId: 2, login: 'lee', email: 'l@a.test', department: 'eng', position: 'Engineer', authority: 'employee' }, { as: 'dana', decision: d.id });
  return { root, decision: d.id };
}

/** An org that records each call; `accepts` says whether lee has accepted the org invitation yet. */
function org(o: { accepts?: boolean; holds?: Record<string, Permission> } = {}): OnboardSeam & { calls: string[]; accept(): void } {
  const calls: string[] = [];
  let invited = false; let accepted = false;
  const teams = new Set<string>();
  const repos: Record<string, Permission | 'pending'> = { ...(o.holds ?? {}) };
  const member = (): 'active' | 'pending' | 'none' => (accepted ? 'active' : invited ? 'pending' : 'none');
  return {
    calls,
    accept() { if (invited) { accepted = true; for (const [r, p] of Object.entries(repos)) if (p === 'pending') repos[r] = pendingPerm[r]!; } },
    orgState: () => member(),
    inviteToOrg: (_org, l) => { calls.push(`org/${l}`); invited = true; if (o.accepts) accepted = true; return { ok: true, response: '200' }; },
    teamState: (_org, t) => (teams.has(t) ? (accepted ? 'active' : 'pending') : 'none'),
    addToTeam: (_org, t, l) => { calls.push(`team:${t}/${l}`); teams.add(t); return { ok: true, response: '200' }; },
    repoState: (r) => repos[r] ?? 'none',
    addCollaborator: (r, l, p) => { calls.push(`repo:${r}/${l}=${p}`); pendingPerm[r] = p; repos[r] = accepted ? p : 'pending'; return { ok: true, response: '201' }; },
  };
}
const pendingPerm: Record<string, Permission> = {};

test('access is granted only on the approved hiring decision, by someone who may approve hiring', () => {
  const { root, decision } = company();
  const seam = org({ accepts: true });
  assert.throws(() => onboard(root, 'lee', { plan: { teams: ['eng'] } }, seam), /say who you are with --as/);
  assert.throws(() => onboard(root, 'lee', { as: 'ann', plan: { teams: ['eng'] } }, seam), /approved by company_owner or department_lead; ann is employee/);
  assert.throws(() => onboard(root, 'lee', { as: 'nobody', plan: { teams: ['eng'] } }, seam), /nobody is not an active employee/);
  assert.throws(() => onboard(root, 'lee', { as: 'dana', decision: 'D-0099', plan: { teams: ['eng'] } }, seam), /lee was added under D-0001, not D-0099/);
  // ann was added before there was a hiring decision; she needs one of her own, and one that added nobody else.
  assert.throws(() => onboard(root, 'ann', { as: 'dana', plan: { teams: ['eng'] } }, seam), /needs an approved decision/);
  assert.throws(() => onboard(root, 'ann', { as: 'dana', decision, plan: { teams: ['eng'] } }, seam), /D-0001 added lee; each person is onboarded on their own hiring decision/);
  const pending = propose(root, { title: 'Hire ann', action: 'hiring', by: { id: 'hr-bot', kind: 'agent' } });
  assert.throws(() => onboard(root, 'ann', { as: 'dana', decision: pending.id, plan: { teams: ['eng'] } }, seam), /is proposed; it must be approved/);
  assert.throws(() => onboard(root, 'lee', { as: 'dana', plan: { teams: ['nope'] } }, seam), /no team nope in the acme snapshot/);
  assert.throws(() => onboard(root, 'lee', { as: 'dana', plan: {} }, seam), /nothing to grant/);
  setStatus(root, 'lee', 'offboarding');
  assert.throws(() => onboard(root, 'lee', { as: 'dana', plan: { teams: ['eng'] } }, seam), /lee is offboarding; only an active employee is onboarded/);
  setStatus(root, 'lee', 'active');
  assert.deepEqual(seam.calls, [], 'nothing was granted by a refused request');
  assert.equal(onboardingOf(root, 'lee'), undefined);
});

test('grants are read back: invitations not accepted leave onboarding open, and a rerun completes it without granting twice', () => {
  const { root } = company();
  const seam = org();
  const first = onboard(root, 'lee', { as: 'dana', plan: { teams: ['eng'], repos: [{ repo: 'acme/docs', permission: 'triage' }] }, now: '2026-12-18T10:00:00Z' }, seam);
  assert.equal(first.done, false);
  assert.deepEqual(seam.calls, ['org/lee', 'team:eng/lee', 'repo:acme/docs/lee=triage']);
  assert.deepEqual(first.waiting, ['org acme: invitation not accepted yet by lee', 'eng: waits on the org invitation', 'repo:acme/docs: invitation not accepted yet']);
  assert.equal(onboardingOf(root, 'lee')!.completedAt, undefined);
  assert.ok(!snapshot(root)!.teams.find((t) => t.slug === 'eng')!.members.includes(2), 'the snapshot does not list a membership GitHub has not confirmed');
  assert.ok(first.manual.some((m) => /Claude subscriptions are individual/.test(m)) && first.manual.some((m) => /Google Workspace/.test(m)));

  seam.accept();
  const again = onboard(root, 'lee', { as: 'dana', now: '2026-12-19T09:00:00Z' }, seam);
  assert.equal(again.done, true);
  assert.deepEqual(seam.calls, ['org/lee', 'team:eng/lee', 'repo:acme/docs/lee=triage'], 'the rerun used the recorded plan and sent nothing twice');
  const rec = onboardingOf(root, 'lee')!;
  assert.equal(rec.startedAt, '2026-12-18T10:00:00Z');
  assert.equal(rec.completedAt, '2026-12-19T09:00:00Z');
  assert.equal(rec.by, 'dana');
  assert.equal(rec.decision, 'D-0001');
  assert.deepEqual(resolve(root, 'lee')!.teams, ['eng'], 'the snapshot now lists what GitHub confirmed');
  assert.equal(snapshot(root)!.logins!.lee, 2);
});

test('a higher grant already held is left alone and keeps onboarding open; a refused grant is reported', () => {
  const { root } = company();
  const seam = org({ accepts: true, holds: { 'acme/docs': 'admin' } });
  const r = onboard(root, 'lee', { as: 'dana', plan: { repos: [{ repo: 'acme/docs', permission: 'write' }] } }, seam);
  assert.ok(!seam.calls.some((c) => c.startsWith('repo:')), 'access is never lowered by onboarding');
  assert.equal(r.done, false);
  assert.match(r.waiting.join('\n'), /already holds admin, more than the write planned/);

  const { root: root2 } = company();
  const refusing: OnboardSeam = { ...org({ accepts: true }), addToTeam: () => ({ ok: false, response: '403 Must have admin rights' }) };
  const r2 = onboard(root2, 'lee', { as: 'dana', plan: { teams: ['eng'] } }, refusing);
  assert.equal(r2.done, false);
  assert.match(r2.responses.join('\n'), /eng: failed 403/);
  assert.match(r2.waiting.join('\n'), /eng: not a member/);
});

test('the scope policy: a direct grant above its cap is refused, a team above it is reported', () => {
  const { root } = company();
  addUnit(root, 'department', 'eng', {});
  addUnit(root, 'product', 'app', { parent: 'eng' });
  addUnit(root, 'project', 'app', { parent: 'app' });
  addRepo(root, 'app', 'acme/app');
  setPolicy(root, 'project:app', { access: { employee: 'read' } });
  const seam = org({ accepts: true });
  assert.throws(() => onboard(root, 'lee', { as: 'dana', plan: { repos: [{ repo: 'acme/app', permission: 'write' }] } }, seam), /refused: acme\/app: GitHub grants write, the policy at project:app allows read/);
  assert.deepEqual(seam.calls, []);
  const r = onboard(root, 'lee', { as: 'dana', plan: { teams: ['eng'], repos: [{ repo: 'acme/app', permission: 'read' }] } }, seam);
  assert.equal(r.done, true);
  assert.deepEqual(r.heldBelow, ['acme/app: GitHub grants write, the policy at project:app allows read']);
});

test('the command: repeated --team and --repo, and refusals', () => {
  const { root } = company();
  const run = (line: string[]): { code: number; text: string } => { const out: string[] = []; const code = companyCommand(line, root, (t) => out.push(t), NOBODY); return { code, text: out.join('\n') }; };
  assert.deepEqual(parseRepoGrant('acme/app=maintain'), { repo: 'acme/app', permission: 'maintain' });
  assert.deepEqual(parseRepoGrant('acme/app'), { repo: 'acme/app', permission: 'read' });
  assert.throws(() => parseRepoGrant('acme/app=owner'), /--repo takes owner\/name=/);
  const r = run(['people', 'onboard', 'lee', '--team', 'eng', '--team', 'nope', '--as', 'dana']);
  assert.equal(r.code, 1);
  assert.match(r.text, /no team nope/, 'both --team values were read');
  assert.match(run(['people', 'onboard', 'lee', '--team', 'eng', '--as', 'ann']).text, /ann is employee/);
  assert.equal(existsSync(join(root, '.onecrew', 'company', 'onboarding.json')), false);
  assert.match(run(['people', 'show', 'lee']).text, /^lee: Engineer/);
});
