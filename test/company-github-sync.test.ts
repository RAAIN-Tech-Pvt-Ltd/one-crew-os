import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inviteByEmail, invitesOf, syncLine, syncOrg } from '../src/core/company/github-sync.ts';
import { hire } from '../src/core/company/hiring.ts';
import { onboardingOf, type OnboardSeam } from '../src/core/company/onboard.ts';
import { employees } from '../src/core/company/people.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';

const details = { department: 'eng', position: 'Engineer', authority: 'employee' as const };
const owner = { id: 'dana', githubId: 1, login: 'dana', email: 'd@a.test', department: 'ops', position: 'CEO', authority: 'company_owner' as const };

function fixture() {
  const sent: { path: string; body: unknown }[] = [];
  const api: GitHubApi = {
    call(method, path, body) {
      const [p, q] = path.split('?');
      if (method === 'POST') { sent.push({ path: p!, body }); return {}; }
      const page = Number(/[?&]page=(\d+)/.exec(q ?? '')?.[1] ?? 1);
      const rows = (r: unknown[]): unknown[] => (page === 1 ? r : []);
      if (p === 'orgs/acme/teams') return rows([{ slug: 'eng' }]);
      if (p === 'orgs/acme/teams/eng/members') return rows([{ id: 1, login: 'dana' }, { id: 2, login: 'lee' }]);
      if (p === 'orgs/acme/teams/eng/repos') return rows([{ full_name: 'acme/shop', role_name: 'write' }]);
      if (p === 'orgs/acme/members') return rows([{ id: 1, login: 'dana' }, { id: 2, login: 'lee' }, { id: 5, login: 'bo' }]);
      if (p === 'orgs/acme/teams/eng') return { id: 77 };
      if (p === 'users/lee') return { email: null };
      if (p === 'users/bo') return { email: 'bo@a.test' };
      throw new Error(`GitHub refused ${path}`);
    },
  };
  const held = new Set<string>(['lee']);
  const repos: Record<string, string> = {};
  const seam: OnboardSeam = {
    orgState: (_o, l) => (held.has(l) ? 'active' : 'none'), inviteToOrg: (_o, l) => { held.add(l); return { ok: true, response: '' }; },
    teamState: (_o, _t, l) => (held.has(l) ? 'active' : 'none'), addToTeam: () => ({ ok: true, response: '' }),
    repoState: (r, l) => (repos[`${r}/${l}`] ?? 'none') as never, addCollaborator: (r, l, p) => { repos[`${r}/${l}`] = p; return { ok: true, response: '' }; },
  };
  const root = mkdtempSync(join(tmpdir(), 'crew-sync-'));
  hire(root, owner);
  return { root, api, seam, sent };
}

test('sync adds the members of the organization who are not in the registry, and onboards those in teams', () => {
  const { root, api, seam } = fixture();
  const r = syncOrg(root, 'acme', 'dana', details, api, seam);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.added, ['bo', 'lee']);
  assert.deepEqual(r.onboarded, ['lee'], 'bo is in no team, so there is nothing to grant');
  assert.equal(onboardingOf(root, 'lee')!.completedAt !== undefined, true);
  const lee = employees(root).find((e) => e.id === 'lee')!;
  assert.equal(lee.email, '2+lee@users.noreply.github.com', 'GitHub does not give the private address');
  assert.equal(lee.addedBy, 'dana');
  assert.equal(employees(root).find((e) => e.id === 'bo')!.email, 'bo@a.test', 'a public profile address is used');
  assert.match(syncLine(r), /Added 2 \(bo in Eng, lee in Eng\), onboarded 1/);
  assert.deepEqual(syncOrg(root, 'acme', 'dana', details, api, seam).added, [], 'a second sync adds no one again');
});

test('sync is refused for someone who is not in the registry and for details that do not hold', () => {
  const { root, api, seam } = fixture();
  assert.throws(() => syncOrg(root, 'acme', 'stranger', details, api, seam), /not an active employee/);
  assert.throws(() => syncOrg(root, 'acme', 'dana', { ...details, authority: 'king' as never }, api, seam), /not an authority profile/);
  assert.throws(() => syncOrg(root, 'acme', 'dana', { ...details, position: ' ' }, api, seam), /department and a position/);
});

test('someone not in the organization is invited by email with the chosen teams, and the next sync adds them with those answers', () => {
  const { root, api, seam, sent } = fixture();
  assert.throws(() => inviteByEmail(root, 'acme', 'not-an-email', 'dana', details, { teams: [], repos: [] }, api), /not an email address/);
  assert.throws(() => inviteByEmail(root, 'acme', 'bo@a.test', 'dana', details, { teams: ['nope'], repos: [] }, api), /GitHub refused|no team/);
  const refusing: GitHubApi = { call: (m, p, b) => { if (m === 'POST') throw new Error('gh: Not Found (HTTP 404)'); return api.call(m, p, b); } };
  assert.throws(() => inviteByEmail(root, 'acme', 'bo@a.test', 'dana', details, { teams: [], repos: [] }, refusing), /HTTP 404.*admin:org/s);
  assert.equal(invitesOf(root).length, 0, 'an invitation GitHub refused is not kept');
  const said = inviteByEmail(root, 'acme', 'bo@a.test', 'dana', { department: 'design', position: 'Designer', authority: 'employee' }, { teams: ['eng'], repos: ['acme/shop=read'] }, api);
  assert.match(said, /bo@a.test an invitation to acme and eng/);
  assert.deepEqual(sent, [{ path: 'orgs/acme/invitations', body: { email: 'bo@a.test', role: 'direct_member', team_ids: [77] } }]);
  assert.equal(invitesOf(root).length, 1);
  const r = syncOrg(root, 'acme', 'dana', details, api, seam);
  const bo = employees(root).find((e) => e.id === 'bo')!;
  assert.deepEqual([bo.department, bo.position], ['design', 'Designer'], 'the invitation\'s answers, matched by the profile address');
  assert.equal(r.onboarded.includes('bo'), true);
  assert.equal(invitesOf(root).length, 0, 'a used invitation is dropped');
});
