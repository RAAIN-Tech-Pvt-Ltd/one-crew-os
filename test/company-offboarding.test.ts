import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { approve, archive, find, propose, reject, setHiringApprovals } from '../src/core/company/decisions.ts';
import { hire } from '../src/core/company/hiring.ts';
import { completeOffboarding, startOffboarding, type GitHubSeam } from '../src/core/company/offboard.ts';
import { addEmployee, employees, importSnapshot, resolve } from '../src/core/company/people.ts';

const setup = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'crew-off-'));
  addEmployee(root, { id: 'dana', githubId: 1, login: 'dana', email: 'd@a.test', department: 'ops', position: 'COO', authority: 'company_owner' });
  addEmployee(root, { id: 'lee', githubId: 2, login: 'lee', email: 'l@a.test', department: 'eng', position: 'Eng', authority: 'employee' });
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [{ slug: 'eng', members: [1, 2], repos: [{ repo: 'acme/app', permission: 'write' }] }, { slug: 'all', members: [2], repos: [] }] });
  return root;
};
/** An org that does what it is told, or ignores a removal. */
const org = (stuck: string[] = []): GitHubSeam & { calls: string[] } => {
  const members = new Set(['eng/lee', 'all/lee']);
  const calls: string[] = [];
  return { calls,
    removeMember: (_o, t, l) => { calls.push(`${t}/${l}`); if (!stuck.includes(t)) members.delete(`${t}/${l}`); return { ok: true, response: '204' }; },
    isMember: (_o, t, l) => members.has(`${t}/${l}`) };
};

test('revocation waits for an approved decision, then removes the teams and checks each against the API', () => {
  const root = setup();
  const { decisionId } = startOffboarding(root, 'lee', { id: 'hr-bot', kind: 'agent' });
  const seam = org();
  assert.throws(() => completeOffboarding(root, 'lee', decisionId, seam), /revocation waits for an approval/);
  assert.deepEqual(seam.calls, [], 'nothing was revoked before approval');
  assert.equal(resolve(root, 'lee')?.employee.status, 'offboarding');
  approve(root, decisionId, { id: 'dana', kind: 'human' }, 'agreed with HR');
  const r = completeOffboarding(root, 'lee', decisionId, seam);
  assert.equal(r.done, true);
  assert.deepEqual(seam.calls.sort(), ['all/lee', 'eng/lee']);
  assert.equal(resolve(root, 'lee'), undefined);
  assert.equal(employees(root).find((e) => e.id === 'lee')!.status, 'offboarded');
});

test('when the API still shows a membership, the person is not reported offboarded', () => {
  const root = setup();
  const { decisionId } = startOffboarding(root, 'lee', { id: 'hr-bot', kind: 'agent' });
  approve(root, decisionId, { id: 'dana', kind: 'human' }, 'ok');
  const r = completeOffboarding(root, 'lee', decisionId, org(['all']));
  assert.equal(r.done, false);
  assert.deepEqual(r.stillGranted, ['all']);
  assert.equal(employees(root).find((e) => e.id === 'lee')!.status, 'offboarding');
  assert.deepEqual(resolve(root, 'lee')!.teams, ['all'], 'the snapshot keeps only what is still granted');
});

test("the departing person's decisions stay, attributed to them", () => {
  const root = setup();
  const mine = propose(root, { title: 'Use Postgres', action: 'other', by: { id: 'lee', kind: 'human' } });
  const { decisionId } = startOffboarding(root, 'lee', { id: 'hr-bot', kind: 'agent' });
  approve(root, decisionId, { id: 'dana', kind: 'human' }, 'ok');
  completeOffboarding(root, 'lee', decisionId, org());
  assert.equal(find(root, mine.id)!.proposedBy, 'lee');
  assert.equal(find(root, mine.id)!.title, 'Use Postgres');
});

test('another decision cannot be used to revoke, and an unknown employee is refused', () => {
  const root = setup();
  const other = propose(root, { title: 'Something', action: 'other', by: { id: 'lee', kind: 'human' } });
  approve(root, other.id, { id: 'dana', kind: 'human' }, 'ok');
  assert.throws(() => completeOffboarding(root, 'lee', other.id, org()), /not the offboarding decision/);
  assert.throws(() => startOffboarding(root, 'nobody', { id: 'dana', kind: 'human' }), /no employee/);
});

/** An org with direct collaborators and assigned issues, which can refuse to drop a collaborator or to reassign. */
const fullOrg = (o: { stuckRepo?: string; noReassign?: boolean } = {}) => {
  const base = org();
  const collaborators = new Set(['acme/app/lee', 'acme/site/lee', 'acme/site/dana']);
  const assignees = new Map<string, string[]>([['acme/app#7', ['lee']], ['acme/site#3', ['lee', 'dana']], ['acme/site#4', ['dana']]]);
  const calls = base.calls;
  const seam: GitHubSeam = {
    ...base,
    isCollaborator: (r, l) => collaborators.has(`${r}/${l}`),
    removeCollaborator: (r, l) => { calls.push(`uncollab ${r}/${l}`); if (r !== o.stuckRepo) collaborators.delete(`${r}/${l}`); return { ok: true, response: '204' }; },
    assigned: (r, l) => [...assignees].filter(([k, v]) => k.startsWith(`${r}#`) && v.includes(l)).map(([k]) => Number(k.split('#')[1])),
    reassign: (r, n, from, to) => {
      calls.push(`reassign ${r}#${n} ${from}->${to}`);
      if (o.noReassign) return { ok: false, response: 'not allowed' };
      const k = `${r}#${n}`; assignees.set(k, [...new Set([...assignees.get(k)!.filter((x) => x !== from), to])]); return { ok: true, response: '' };
    },
  };
  return { seam, calls, collaborators, assignees };
};
const withRepos = (root: string): void => {
  mkdirSync(join(root, '.onecrew', 'company'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'company', 'repositories.json'), JSON.stringify({ version: 1, org: 'acme', repos: [{ id: 1, fullName: 'acme/app', private: true }, { id: 2, fullName: 'acme/site', private: false }, { id: 3, fullName: 'acme/old', private: true, archived: true }], links: [] }));
};

test('offboarding passes open issues to the named person first, then removes direct repository access and checks it', () => {
  const root = setup();
  withRepos(root);
  const { decisionId } = startOffboarding(root, 'lee', { id: 'hr-bot', kind: 'agent' }, 'dana');
  assert.ok(find(root, decisionId)!.sources.includes('transfer-to:dana'));
  approve(root, decisionId, { id: 'dana', kind: 'human' }, 'ok');
  const o = fullOrg();
  const r = completeOffboarding(root, 'lee', decisionId, o.seam);
  assert.equal(r.done, true);
  assert.deepEqual(r.transferred, ['acme/app#7', 'acme/site#3']);
  assert.deepEqual(o.assignees.get('acme/site#3'), ['dana']);
  assert.deepEqual(r.removed.sort(), ['all', 'eng', 'repo:acme/app', 'repo:acme/site']);
  assert.ok(o.collaborators.has('acme/site/dana'), 'only the leaver loses access');
  assert.ok(!o.calls.some((c) => c.includes('acme/old')), 'an archived repository is left alone');
  assert.ok(o.calls.indexOf('reassign acme/app#7 lee->dana') < o.calls.indexOf('eng/lee'), 'work passes on before access goes');
  assert.match(r.notChecked.join('\n'), /Google Drive: no company Drive is set up/);
});

test('a direct grant GitHub still shows keeps them offboarding; with nobody named, open issues are listed, not moved', () => {
  const root = setup();
  withRepos(root);
  const { decisionId } = startOffboarding(root, 'lee', { id: 'hr-bot', kind: 'agent' });
  approve(root, decisionId, { id: 'dana', kind: 'human' }, 'ok');
  const o = fullOrg({ stuckRepo: 'acme/site' });
  const r = completeOffboarding(root, 'lee', decisionId, o.seam);
  assert.equal(r.done, false);
  assert.deepEqual(r.stillGranted, ['repo:acme/site']);
  assert.deepEqual(r.transferred, []);
  assert.deepEqual(r.stillAssigned, ['acme/app#7', 'acme/site#3']);
  assert.ok(!o.calls.some((c) => c.startsWith('reassign')));
  assert.equal(employees(root).find((e) => e.id === 'lee')!.status, 'offboarding');
});

test('a refused reassignment is reported as still assigned, and work never passes to someone who is leaving', () => {
  const root = setup();
  withRepos(root);
  const { decisionId } = startOffboarding(root, 'lee', { id: 'hr-bot', kind: 'agent' }, 'dana');
  approve(root, decisionId, { id: 'dana', kind: 'human' }, 'ok');
  const r = completeOffboarding(root, 'lee', decisionId, fullOrg({ noReassign: true }).seam);
  assert.deepEqual(r.stillAssigned, ['acme/app#7', 'acme/site#3']);
  assert.match(r.responses.join('\n'), /acme\/app#7: not reassigned not allowed/);

  const root2 = setup();
  const { decisionId: d2 } = startOffboarding(root2, 'lee', { id: 'hr-bot', kind: 'agent' }, 'dana');
  approve(root2, d2, { id: 'dana', kind: 'human' }, 'ok');
  addEmployee(root2, { id: 'ana', githubId: 3, login: 'ana', email: 'a@a.test', department: 'ops', position: 'CEO', authority: 'company_owner' });
  startOffboarding(root2, 'dana', { id: 'hr-bot', kind: 'agent' });
  assert.throws(() => completeOffboarding(root2, 'lee', d2, fullOrg().seam), /dana is offboarding; work cannot pass to them/);
});

test('a refused or withdrawn offboarding leaves the person at work, and asking twice makes one proposal', () => {
  const root = setup(), bot = { id: 'hr-bot', kind: 'agent' as const }, dana = { id: 'dana', kind: 'human' as const };
  const status = (): string => employees(root).find((e) => e.id === 'lee')!.status;
  const first = startOffboarding(root, 'lee', bot).decisionId;
  assert.equal(startOffboarding(root, 'lee', bot).decisionId, first);
  const second = startOffboarding(root, 'lee', bot, 'dana').decisionId;
  assert.deepEqual([find(root, first)!.status, find(root, second)!.status, status()], ['archived', 'proposed', 'offboarding'], 'one that passes work on replaces the first');
  reject(root, second, dana, 'they are staying');
  assert.equal(status(), 'active');
  archive(root, startOffboarding(root, 'lee', bot).decisionId);
  assert.equal(status(), 'active');
});

test('the only company owner cannot be offboarded', () => {
  const root = setup();
  assert.throws(() => startOffboarding(root, 'dana', { id: 'hr-bot', kind: 'agent' }), /the only company owner/);
  assert.equal(employees(root).find((e) => e.id === 'dana')!.status, 'active');
  addEmployee(root, { id: 'ana', githubId: 3, login: 'ana', email: 'a@a.test', department: 'ops', position: 'CEO', authority: 'company_owner' });
  assert.ok(startOffboarding(root, 'dana', { id: 'hr-bot', kind: 'agent' }).decisionId);
});

test('someone on their way out approves, rejects, hires and changes nothing, their own offboarding least of all', () => {
  const root = setup();
  addEmployee(root, { id: 'ann', githubId: 3, login: 'ann', email: 'a@a.test', department: 'ops', position: 'CTO', authority: 'company_owner', manager: 'dana' });
  const other = propose(root, { title: 'Raise', action: 'compensation', sources: [], by: { id: 'lee', kind: 'human' } });
  const { decisionId } = startOffboarding(root, 'ann', { id: 'dana', kind: 'human' });
  const ann = { id: 'ann', kind: 'human' as const };
  assert.throws(() => reject(root, decisionId, ann, 'I am staying'), /ann is being offboarded and approves nothing/);
  assert.throws(() => approve(root, other.id, ann, 'ok'), /being offboarded/);
  assert.throws(() => setHiringApprovals(root, 2, 'ann'), /being offboarded/);
  assert.throws(() => hire(root, { id: 'zed', githubId: 9, login: 'zed', email: 'z@a.test', department: 'eng', position: 'Eng', authority: 'company_owner' }, { as: 'ann' }), /being offboarded/);
  assert.equal(resolve(root, 'ann')!.employee.status, 'offboarding', 'and they still read what they work on');
});
