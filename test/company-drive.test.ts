// The company Drive in the asset inventory (issue 176) and in offboarding (issue 216), against the stand-in Drive.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assess, migrationLinks, publish, takeInventory } from '../src/core/company/assets.ts';
import { assetsCommand } from '../src/core/company/assets-cli.ts';
import { approve } from '../src/core/company/decisions.ts';
import { addDrive, publishToDrive } from '../src/core/company/drive-assets.ts';
import { completeOffboarding, startOffboarding, type GitHubSeam } from '../src/core/company/offboard.ts';
import { revokeDrive } from '../src/core/company/offboard-drive.ts';
import { addEmployee, employees, importSnapshot } from '../src/core/company/people.ts';
import { DOC, FOLDER, SHEET } from '../src/core/drive/api.ts';
import { setUp } from '../src/core/drive/company-drive.ts';
import { expand, writeConfig, type DriveConfig } from '../src/core/drive/layout.ts';
import { StandInDrive } from '../src/core/drive/standin.ts';
import { DEFAULTS, savePlan } from '../src/core/storage/plan.ts';

const NOW = new Date('2026-12-24T00:00:00Z');
const everyone = { type: 'domain' as const, role: 'writer' as const, domain: 'acme.test' };
const to = (id: string, role: 'reader' | 'writer' | 'owner' = 'writer') => ({ type: 'user' as const, role, emailAddress: `${id}@acme.test` });

async function company() {
  const root = mkdtempSync(join(tmpdir(), 'crew-drive-'));
  addEmployee(root, { id: 'dana', githubId: 1, login: 'dana', email: 'dana@acme.test', department: 'HR', position: 'COO', authority: 'company_owner' });
  addEmployee(root, { id: 'eli', githubId: 2, login: 'eli', email: 'eli@acme.test', department: 'Engineering', position: 'Engineer', authority: 'employee' });
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [{ slug: 'eng', members: [2], repos: [] }] });
  const api = new StandInDrive(join(root, '.onecrew', 'drive-standin.json'), [everyone]);
  const layout = expand(employees(root));
  const { config } = await setUp(api, layout, { version: 1, backend: 'stand-in', folders: {} }, api.root().id);
  writeConfig(root, config);
  const who = (id: string) => employees(root).find((e) => e.id === id)!;
  return { root, api, layout, config, who };
}
const empty = (root: string) => takeInventory(root, { get: () => { throw new Error('not asked'); } }, [], NOW);

test('the inventory reads the Drive as one person, and never the restricted folders', async () => {
  const c = await company();
  const text = (t: string) => ({ text: t, type: 'text/markdown' });
  const f = c.config.folders;
  const leave = await c.api.create(f['company/policies']!, 'Leave', DOC, text('# Leave policy\n\nTwenty days a year.'));
  const sub = await c.api.create(f['company/knowledge']!, 'Meetings', FOLDER);
  await c.api.create(sub.id, 'Weekly sync', DOC, text('# Weekly sync\n\nAttendees: Dana, Eli'));
  await c.api.create(f['departments/engineering']!, 'Runbook', DOC, text('# Runbook'));
  await c.api.create(f['company/knowledge']!, 'Budget', SHEET, { text: 'a,b\n', type: 'text/csv' });
  await c.api.create(f['hr/contracts']!, 'Eli contract', DOC, text('salary'));
  const quiet = await c.api.create(f['company/knowledge']!, 'Only Dana', DOC, text('private to Dana'));
  c.api.share(quiet.id, [to('dana', 'owner')]);

  const inv = await addDrive(empty(c.root), c, c.who('eli'));
  const names = inv.assets.map((a) => a.name).sort();
  assert.deepEqual(names, ['Engineering/Runbook', 'Knowledge base/Budget', 'Knowledge base/Meetings/Weekly sync', 'Policies and handbook/Leave']);
  assert.doesNotMatch(JSON.stringify(inv), /salary|private to Dana|Eli contract/, 'nothing restricted or shared with others only is read');
  assert.ok(inv.inaccessible.some((i) => i.source === 'Google Drive restricted folders' && /never read into a report/.test(i.why)));
  assert.equal(inv.assets.find((a) => a.name.endsWith('Runbook'))!.department, 'engineering');
  const { entries } = assess(c.root, inv, NOW);
  const kind = (n: string) => entries.find((e) => e.asset.name.endsWith(n))!;
  assert.deepEqual([kind('Leave').kind, kind('Weekly sync').kind], ['policy', 'meeting-note']);
  assert.equal(kind('Leave').asset.id, `drive:${leave.id}`);
  savePlan(c.root, { version: 1, mode: 'solo', choices: { ...DEFAULTS.solo, policies: 'drive', projects: 'github' } });
  const after = assess(c.root, inv, NOW).entries;
  assert.match(after.find((e) => e.asset.name.endsWith('Leave'))!.action, /^keep in place: already in Google Drive/);
  assert.match(after.find((e) => e.asset.name.endsWith('Budget'))!.action, /^link only/);

  // Dana is the company owner: other departments' folders open, contracts still never enter the report.
  assert.doesNotMatch(JSON.stringify(await addDrive(empty(c.root), c, c.who('dana'))), /salary/);
});

test('records the plan keeps in Drive are copied there as new files by someone who may write, and nowhere else', async () => {
  const c = await company();
  savePlan(c.root, { version: 1, mode: 'solo', choices: { ...DEFAULTS.solo, policies: 'drive' } });
  const inv = { ...empty(c.root), assets: [{ platform: 'github' as const, id: 'github:acme/handbook:policies/travel.md', name: 'policies/travel.md', location: 'https://github.com/acme/handbook/blob/main/policies/travel.md', version: 'v1', access: 'private' as const, text: '# Travel policy\n\nBook early.' }] };
  const into = mkdtempSync(join(tmpdir(), 'crew-into-'));
  assert.deepEqual(publish(c.root, inv, into, { now: NOW }).written, [], 'a checkout never gets what the plan keeps in Drive');

  const refused = await publishToDrive(c.root, inv, c, c.who('eli'), { now: NOW });
  assert.match(refused.failed[0]!.why, /refused: eli may not write to company\/policies/);
  const done = await publishToDrive(c.root, inv, c, c.who('dana'), { now: NOW });
  assert.deepEqual(done.written, ['company/policies/acme-handbook-policies-travel']);
  const [file] = await c.api.children(c.config.folders['company/policies']!);
  assert.match(await c.api.content(file!.id), /source: https:\/\/github\.com\/acme\/handbook[^]*Book early\./);
  assert.equal(migrationLinks(c.root).records['github:acme/handbook:policies/travel.md']!.to, `drive:${file!.id}`);
  assert.match((await publishToDrive(c.root, inv, c, c.who('dana'), { now: NOW })).skipped[0]!.why, /already migrated/);
  assert.equal((await c.api.children(c.config.folders['company/policies']!)).length, 1);
});

test('the inventory command reads the Drive only when it is told who is reading', async () => {
  const c = await company();
  await c.api.create(c.config.folders['company/knowledge']!, 'Guide', DOC, { text: '# Guide', type: 'text/markdown' });
  const run = async (...a: string[]) => { const out: string[] = []; const code = await assetsCommand(a, c.root, (t) => out.push(t), { call: () => { throw new Error('no GitHub here'); } } as never); return { code, text: out.join('\n') }; };
  assert.match((await run('inventory', '--repo', 'acme/x')).text, /Google Drive \(say who is reading with --as/);
  const read = await run('inventory', '--as', 'eli');
  assert.equal(read.code, 0, read.text);
  assert.match(readFileSync(join(c.root, 'docs', 'implementation', 'ASSET_INVENTORY.md'), 'utf8'), /\| drive \| Knowledge base\/Guide \|/);
});

const github: GitHubSeam = { removeMember: () => ({ ok: true, response: '204' }), isMember: () => false, isCollaborator: () => false };

test('offboarding ends what the Drive shares with the person by name, and keeps the files and everyone else', async () => {
  const c = await company();
  const folder = await c.api.create(c.config.folders.projects!, 'Launch', FOLDER);
  c.api.share(folder.id, [everyone, to('eli')]);
  const plan = await c.api.create(folder.id, 'Plan', DOC, { text: 'plan', type: 'text/plain' });
  const { decisionId } = startOffboarding(c.root, 'eli', { id: 'hr-bot', kind: 'agent' });
  approve(c.root, decisionId, { id: 'dana', kind: 'human' }, 'agreed');
  const drive = await revokeDrive(c.api, c.config, c.who('eli'));
  assert.deepEqual(drive.removed, ['drive:Launch', 'drive:Plan']);
  assert.deepEqual(await c.api.sharedWith('eli@acme.test'), []);
  assert.deepEqual((await c.api.permissions(plan.id)).map(({ id: _id, ...p }) => p), [everyone], "everyone else's access stays");
  assert.equal(await c.api.content(plan.id), 'plan');
  assert.ok(drive.notChecked.some((n) => /suspend their Google Workspace account/.test(n)));
  assert.equal(completeOffboarding(c.root, 'eli', decisionId, github, drive).done, true);
});

test('a share the Drive still shows, or a file they own, keeps them offboarding', async () => {
  const c = await company();
  const own = await c.api.create(c.config.folders.projects!, 'Notes', DOC, { text: 'n', type: 'text/plain' });
  c.api.share(own.id, [everyone, to('eli', 'owner')]);
  const config: DriveConfig = { ...c.config, groups: { 'eng@acme.test': ['eli'] } };
  const stuck = Object.assign(Object.create(c.api) as StandInDrive, { unshare: async () => { throw new Error('Google Drive answered 403'); } });
  const kept = await c.api.create(c.config.folders.projects!, 'Kept', DOC, { text: 'k', type: 'text/plain' });
  c.api.share(kept.id, [to('eli')]);
  const drive = await revokeDrive(stuck, config, c.who('eli'));
  assert.deepEqual(drive.stillShared.sort(), ['drive:Kept', 'drive:Notes']);
  assert.ok(drive.responses.some((r) => /Notes: they own it/.test(r)) && drive.responses.some((r) => /Kept: failed .*403/.test(r)));
  assert.ok(drive.notChecked.some((n) => /take them out of eng@acme\.test/.test(n)));
  const { decisionId } = startOffboarding(c.root, 'eli', { id: 'hr-bot', kind: 'agent' });
  approve(c.root, decisionId, { id: 'dana', kind: 'human' }, 'agreed');
  const r = completeOffboarding(c.root, 'eli', decisionId, github, drive);
  assert.equal(r.done, false);
  assert.equal(c.who('eli').status, 'offboarding');
});

test("a file outside the company's folder is left alone", async () => {
  const c = await company();
  const other = c.api.root('Elsewhere');
  c.api.share(other.id, [to('eli')]);
  const drive = await revokeDrive(c.api, c.config, c.who('eli'));
  assert.deepEqual([drive.removed, drive.stillShared], [[], []]);
  assert.ok(drive.notChecked.some((n) => /1 file\(s\) outside the company's folder/.test(n)));
  assert.equal((await c.api.sharedWith('eli@acme.test')).length, 1);
});
