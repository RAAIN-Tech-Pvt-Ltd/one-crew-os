import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { companyCommand } from '../src/core/company/cli.ts';
import { fetchSnapshot, signedInEmployee } from '../src/core/company/github-org.ts';
import { addEmployee, resolve, snapshot } from '../src/core/company/people.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';

// Reading the organization from GitHub, and `--as me` from the GitHub sign-in (issue 215).

/** A GitHub that answers the reads the registry makes, with 150 members in one team to prove paging; it refuses writes. */
function org(user: { id: number; login: string } | null = { id: 101, login: 'dana' }): GitHubApi & { calls: string[] } {
  const calls: string[] = [];
  const many = Array.from({ length: 150 }, (_, i) => ({ id: 1000 + i, login: `m${i}` }));
  const lists: Record<string, unknown[]> = {
    'orgs/acme/teams': [{ slug: 'eng' }, { slug: 'finance' }],
    'orgs/acme/teams/eng/members': [{ id: 101, login: 'Dana' }, { id: 102, login: 'lee' }, ...many],
    'orgs/acme/teams/eng/repos': [{ full_name: 'acme/app', role_name: 'push' }, { full_name: 'acme/infra', permissions: { admin: false, maintain: true, push: true, pull: true } }],
    'orgs/acme/teams/finance/members': [{ id: 101, login: 'Dana' }],
    'orgs/acme/teams/finance/repos': [{ full_name: 'acme/ledger', role_name: 'admin' }],
  };
  return {
    calls,
    call(method, path) {
      calls.push(`${method} ${path}`);
      if (method !== 'GET') throw new Error('writes are not expected');
      if (path === 'user') { if (!user) throw new Error('gh could not run: not signed in'); return user; }
      const [base, query] = path.split('?');
      const page = Number(new URLSearchParams(query).get('page') ?? 1);
      const list = lists[base!];
      if (!list) throw new Error(`unknown ${path}`);
      return list.slice((page - 1) * 100, page * 100);
    },
  };
}

test('the snapshot is read from GitHub: every team, every page of members, and each repository with its permission', () => {
  const api = org();
  const s = fetchSnapshot('acme', api, new Date('2026-12-15T00:00:00Z'));
  assert.equal(s.org, 'acme');
  assert.equal(s.importedAt, '2026-12-15T00:00:00.000Z');
  assert.deepEqual(s.teams.map((t) => [t.slug, t.members.length]), [['eng', 152], ['finance', 1]]);
  assert.deepEqual(s.teams[0]!.repos, [{ repo: 'acme/app', permission: 'write' }, { repo: 'acme/infra', permission: 'maintain' }]);
  assert.deepEqual(s.teams[1]!.repos, [{ repo: 'acme/ledger', permission: 'admin' }]);
  assert.equal(s.logins!.dana, 101, 'logins are kept in lower case');
  assert.ok(api.calls.includes('GET orgs/acme/teams/eng/members?per_page=100&page=2'));
  assert.ok(api.calls.every((c) => c.startsWith('GET ')), 'nothing is changed in the organization');
  assert.throws(() => fetchSnapshot('acme/../x', api), /is not a GitHub organization name/);
});

test('company people import --org stores the snapshot, and access then comes from it', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-ghorg-'));
  addEmployee(root, { id: 'dana', githubId: 101, login: 'dana', email: 'd@a.test', department: 'finance', position: 'CFO', authority: 'company_owner' });
  const out: string[] = [];
  assert.equal(companyCommand(['people', 'import', '--org', 'acme', '--as', 'dana'], root, (t) => out.push(t), org()), 0, out.join('\n'));
  assert.equal(out.at(-1), 'Org snapshot imported from GitHub: 2 teams, 152 members, 3 repositories.');
  assert.equal(snapshot(root)!.org, 'acme');
  assert.deepEqual(resolve(root, 'dana')!.teams.sort(), ['eng', 'finance']);
  assert.equal(resolve(root, 'dana')!.repos['acme/ledger'], 'admin');
});

test('--as me is the employee the GitHub sign-in belongs to, matched by numeric id', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-ghme-'));
  addEmployee(root, { id: 'dana', githubId: 101, login: 'dana', email: 'd@a.test', department: 'finance', position: 'CFO', authority: 'company_owner' });
  assert.equal(signedInEmployee(root, org()).employee.id, 'dana');
  // A renamed login still matches: the id is the key.
  assert.equal(signedInEmployee(root, org({ id: 101, login: 'dana-renamed' })).employee.id, 'dana');
  assert.throws(() => signedInEmployee(root, org({ id: 555, login: 'stranger' })), /GitHub account stranger \(id 555\) is not an active employee/);
  assert.throws(() => signedInEmployee(root, org(null)), /--as me needs a GitHub sign-in on this computer/);

  const out: string[] = [];
  assert.equal(companyCommand(['people', 'whoami'], root, (t) => out.push(t), org()), 0);
  assert.match(out.at(-1)!, /^dana \(GitHub dana, id 101\): CFO, finance, company_owner/);
  assert.equal(companyCommand(['decision', 'propose', 'Move payroll to the 1st', '--action', 'other', '--as', 'me'], root, (t) => out.push(t), org()), 0, out.join('\n'));
  assert.equal(companyCommand(['decision', 'show', 'D-0001'], root, (t) => out.push(t), org()), 0);
  assert.match(out.join('\n'), /proposed by dana/);
  assert.equal(companyCommand(['decision', 'propose', 'Hire', '--action', 'other', '--as', 'me'], root, (t) => out.push(t), org({ id: 555, login: 'stranger' })), 1);
  assert.match(out.at(-1)!, /not an active employee/);
});
