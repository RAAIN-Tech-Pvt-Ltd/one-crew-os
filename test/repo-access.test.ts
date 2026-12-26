/** Who can open a repository on GitHub, shown and changed from OneCrew (repo-access.ts), against a stand-in for GitHub. */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee, importSnapshot, snapshot } from '../src/core/company/people.ts';
import { changeAccess, keepTeamAccess, readAccess, type Change, type RepoCall } from '../src/core/company/repo-access.ts';
import { accessCommand } from '../src/core/company/repos-cli.ts';
import { PERMISSIONS } from '../src/core/host/github-app.ts';

const OS = 'acme/acme-os';
function company(): string {
  const root = mkdtempSync(join(tmpdir(), 'crew-access-'));
  for (const [id, gid, authority] of [['boss', 1, 'company_owner'], ['dev', 3, 'employee']] as const) addEmployee(root, { id, githubId: gid, login: id, email: `${id}@acme.test`, department: 'eng', position: 'x', authority });
  importSnapshot(root, { version: 1, org: 'acme', importedAt: '2026-12-27T00:00:00Z', logins: {}, owners: [1], teams: [{ slug: 'owners', members: [1], repos: [{ repo: OS, permission: 'admin' }] }, { slug: 'dev', members: [1, 3], repos: [{ repo: OS, permission: 'write' }, { repo: 'acme/shop', permission: 'write' }] }], repos: [{ repo: OS, kb: 1 }, { repo: 'acme/shop', kb: 1 }, { repo: 'acme/forgotten', kb: 1 }] });
  return root;
}
/** GitHub, with what it holds; `deny` is the answer an app gets that lacks the permission. */
function gitHub(o: { deny?: boolean; stuck?: boolean } = {}) {
  const s = { everyone: 'read', teams: { owners: 'admin', dev: 'push' } as Record<string, string>, people: {} as Record<string, string>, wrote: [] as string[] };
  const call: RepoCall = async (method, path, body) => {
    const b = body as Record<string, string> | undefined, p = path.split('?')[0]!;
    if (method !== 'GET') {
      s.wrote.push(`${method} ${p} ${JSON.stringify(b ?? null)}`);
      if (o.deny) throw new Error('GitHub refused: Resource not accessible by integration (HTTP 403)');
      if (o.stuck) return {};
      const team = /^orgs\/acme\/teams\/([\w-]+)\/repos\/acme\/acme-os$/.exec(p)?.[1], who = /collaborators\/([\w-]+)$/.exec(p)?.[1];
      if (team) { if (method === 'DELETE') delete s.teams[team]; else s.teams[team] = b!.permission!; } else if (who) { if (method === 'DELETE') delete s.people[who]; } else s.everyone = b!.default_repository_permission!;
      return {};
    }
    if (p === `repos/${OS}`) return { private: true };
    if (p === `repos/${OS}/teams`) return Object.entries(s.teams).map(([slug, permission]) => ({ slug, permission }));
    if (p === `repos/${OS}/collaborators`) return Object.entries(s.people).map(([login, role_name], i) => ({ id: 90 + i, login, role_name }));
    if (p === 'orgs/acme') return o.deny ? {} : { default_repository_permission: s.everyone };
    throw new Error(`unexpected ${path}`);
  };
  return { s, call };
}

test('it shows a company who can open its records, and says what to close', async () => {
  const root = company(), { s, call } = gitHub();
  s.people = { stranger: 'write' };
  const a = await readAccess(root, OS, OS, call);
  assert.deepEqual(a.teams, [{ team: 'owners', level: 'admin', people: ['boss'] }, { team: 'dev', level: 'write', people: ['boss', 'dev'] }]);
  assert.deepEqual(a.findings.map((f) => f.fix), [{ kind: 'team', who: 'dev', from: 'write', to: 'none' }, { kind: 'person', who: 'stranger', from: 'write', to: 'none' }, { kind: 'everyone', who: '', from: 'read', to: 'none' }]);
  assert.match(a.findings[2]!.effect!, /only organization owners will open them until you give a team access: acme\/forgotten\./, 'it names who else this touches');
  assert.deepEqual((await readAccess(root, OS, 'acme/other', call)).findings, [], 'only the company\'s own repository is judged');
  s.teams.fresh = 'pull';
  assert.match((await readAccess(root, OS, OS, call)).findings.map((f) => f.text).join(), /Team fresh can read .*people OneCrew has not read yet/, 'a team nobody read is told, never taken for harmless');
});

test('closing each one leaves nothing to close, and OneCrew\'s own list follows', async () => {
  const root = company(), { s, call } = gitHub();
  for (const f of (await readAccess(root, OS, OS, call)).findings) await changeAccess(root, OS, f.fix!, OS, call);
  assert.deepEqual(s.wrote, [`DELETE orgs/acme/teams/dev/repos/${OS} null`, 'PATCH orgs/acme {"default_repository_permission":"none"}']);
  assert.deepEqual((await readAccess(root, OS, OS, call)).findings, []);
  keepTeamAccess(root, OS, 'dev', 'none');
  assert.deepEqual(snapshot(root)!.teams[1]!.repos.map((r) => r.repo), ['acme/shop'], 'and nothing else of that team');
});

test('it changes nothing that moved since the person looked, and never calls done what GitHub did not do', async () => {
  const root = company(), { s, call } = gitHub(), dev = (from: string, to: string) => ({ kind: 'team', who: 'dev', from, to }) as Change;
  await assert.rejects(changeAccess(root, OS, dev('read', 'none'), OS, call), /changed since you looked: it is write now/);
  await assert.rejects(changeAccess(root, OS, { kind: 'everyone', who: '', from: 'read', to: 'write' }, OS, call), /no access or read/);
  await assert.rejects(changeAccess(root, OS, { kind: 'team', who: '../../orgs', from: 'none', to: 'read' }, OS, call), /which team or person/);
  assert.deepEqual(s.wrote, []);
  await assert.rejects(changeAccess(root, OS, dev('write', 'none'), OS, gitHub({ stuck: true }).call), /still says write/);
  await assert.rejects(changeAccess(root, OS, dev('write', 'none'), OS, gitHub({ deny: true }).call, { owner: 'acme', slug: 'crew' }), /github\.com\/organizations\/acme\/settings\/apps\/crew\/permissions/);
  assert.deepEqual([PERMISSIONS.administration, PERMISSIONS.organization_administration], ['write', 'write'], 'an app made from now on has it');
});

test('the terminal shows the same, and only a company owner changes it', async () => {
  const root = company(), { s, call } = gitHub(), run = async (...a: string[]) => { const out: string[] = []; const code = await accessCommand([OS, ...a], root, (t) => out.push(t), call); return { code, text: out.join('\n') }; };
  assert.match((await run()).text, /team dev\s+write\s+boss, dev/);
  assert.match((await run('--team', 'dev', '--level', 'none')).text, /from write to none[^]*Nothing changed/);
  assert.equal((await run('--team', 'dev', '--level', 'none', '--yes', '--as', 'dev')).code, 1);
  assert.equal((await run('--team', 'dev', '--everyone', '--level', 'none', '--yes', '--as', 'boss')).code, 2);
  assert.deepEqual(s.wrote, []);
  assert.match((await run('--team', 'dev', '--level', 'none', '--yes', '--as', 'boss')).text, /Team dev now has no access/);
});
