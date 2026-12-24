// Roles on a runner (issue 239): a role placed on a runner is scheduled only there, a runner without the role's
// connections is refused, and the runner's results reach this Inbox once, however often they are imported, by hand or
// through a shared relay folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { roleCommand } from '../src/core/roles/cli.ts';
import { parsePack } from '../src/core/roles/pack.ts';
import { connectRunner, placeRole, switchRole, type Where } from '../src/core/roles/service.ts';
import { exportState, inbox, mergeRemote, recordRun, reject, RoleStore } from '../src/core/roles/store.ts';
import { readSchedule } from '../src/core/schedule/run.ts';
import { readRelay, relayIn, relayOut } from '../src/core/roles/relay.ts';

const PACK = `---
name: watcher
title: Watcher
description: Watches the pipelines and reports what broke.
sources: [repository, ci]
outputs: [inbox]
cadence: weekdays 09:00
autonomy:
  inbox: act
budget:
  run: 0
  month: 0
model: small
runner: builtin:cto
---
`;

function workspace(): Where {
  const root = mkdtempSync(join(tmpdir(), 'crew-runner-root-'));
  const home = mkdtempSync(join(tmpdir(), 'crew-runner-home-'));
  mkdirSync(join(root, '.onecrew', 'roles', 'watcher'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'roles', 'watcher', 'SKILL.md'), PACK);
  writeFileSync(join(root, '.onecrew', 'roles.json'), JSON.stringify({ connections: ['ci'], enabled: [] }));
  return { root, home };
}
const pack = () => { const r = parsePack(PACK, 'repository'); if ('errors' in r) throw new Error(r.errors.join('; ')); return r.pack; };
const broke = (severity: 'medium' | 'high', title = 'The build is red') => ({ findings: [{ subject: 'o/app', kind: 'red', title, severity, evidence: [{ source: 'ci', ref: 'run 9' }] }] });

test('a role moves to a runner only when the runner has its connections, and its job is then named for that runner', () => {
  const w = workspace();
  switchRole(w, 'watcher', true);
  assert.throws(() => placeRole(w, 'watcher', 'office-box'), /cannot run on office-box: the runner does not have ci/);
  assert.equal(readSchedule(w.root).jobs.find((j) => j.id === 'role-watcher')!.runner, undefined, 'a refused move changes nothing');
  connectRunner(w.root, 'office-box', 'ci', true);
  assert.match(placeRole(w, 'watcher', 'office-box'), /runs on the runner office-box/);
  // The scheduler runs a job named for a runner only on that runner (test/schedule-serve.test.ts covers the filter).
  assert.equal(readSchedule(w.root).jobs.find((j) => j.id === 'role-watcher')!.runner, 'office-box');
  placeRole(w, 'watcher', 'here');
  assert.equal(readSchedule(w.root).jobs.find((j) => j.id === 'role-watcher')!.runner, undefined);
});

test('a runner\'s results reach this Inbox once: importing again or a later export adds no copy', async () => {
  const runner = workspace();
  const laptop = workspace();
  const there = new RoleStore(runner.root, runner.home);
  const here = new RoleStore(laptop.root, laptop.home);
  recordRun(there, pack(), broke('medium'), { trigger: 'schedule', now: 1000 });
  const first = exportState(there, 'office-box');
  assert.deepEqual(mergeRemote(here, first, 2000), { findings: 1, items: 1, runs: 1 });
  assert.deepEqual(mergeRemote(here, first, 3000), { findings: 0, items: 0, runs: 0 }, 'the same export twice adds nothing');
  // The runner sees it again, worse: the one local finding is updated and its item stays one item.
  recordRun(there, pack(), broke('high'), { trigger: 'schedule', now: 4000 });
  assert.deepEqual(mergeRemote(here, exportState(there, 'office-box'), 5000), { findings: 1, items: 0, runs: 1 });
  assert.equal(here.findings().length, 1);
  assert.equal(here.findings()[0]!.severity, 'high');
  assert.equal(inbox(here).length, 1);
  // Through the command, as the person runs it.
  const file = join(laptop.root, 'export.json');
  writeFileSync(file, JSON.stringify(exportState(there, 'office-box')));
  const said: string[] = [];
  await roleCommand(['import', file], laptop.root, (t) => said.push(t), { home: laptop.home! });
  assert.match(said.join('\n'), /imported 0 new or changed findings, 0 Inbox items and 0 runs/);
});

test('a note a runner sent to a role arrives here addressed to the same role, not to a person (issue 270)', () => {
  const runner = workspace();
  const laptop = workspace();
  const there = new RoleStore(runner.root, runner.home);
  const here = new RoleStore(laptop.root, laptop.home);
  recordRun(there, { ...pack(), reportsTo: ['team-lead'] }, broke('medium'), { trigger: 'schedule', now: 1000, roles: ['watcher', 'team-lead'] });
  assert.deepEqual(inbox(there, false, 'team-lead').length, 1, 'on the runner it is a note to team-lead');
  mergeRemote(here, exportState(there, 'office-box'), 2000);
  assert.deepEqual(here.findings()[0]!.to, ['team-lead']);
  assert.equal(here.findings()[0]!.level, 'roles');
  assert.equal(inbox(here, false, 'team-lead').length, 1);
  assert.deepEqual(inbox(here), [], 'no person Inbox item');
});

test('a finding dismissed here stays dismissed when the runner sends it again unchanged, and a broken export is refused', () => {
  const runner = workspace();
  const laptop = workspace();
  const there = new RoleStore(runner.root, runner.home);
  const here = new RoleStore(laptop.root, laptop.home);
  recordRun(there, pack(), broke('medium'), { now: 1000 });
  mergeRemote(here, exportState(there, 'office-box'), 2000);
  reject(here, inbox(here)[0]!.id, 'known flaky', 2500);
  recordRun(there, pack(), broke('medium', 'The build is red again'), { now: 3000 });
  mergeRemote(here, exportState(there, 'office-box'), 4000);
  assert.equal(inbox(here).length, 0);
  assert.equal(here.findings()[0]!.status, 'dismissed');
  assert.throws(() => mergeRemote(here, { findings: [] }), /not an export of onecrew roles/);
});

test('a runner\'s results travel by themselves through a relay folder: read once, a changed file read again, a broken one named', async () => {
  const runner = workspace();
  const laptop = workspace();
  const there = new RoleStore(runner.root, runner.home);
  const here = new RoleStore(laptop.root, laptop.home);
  const folder = mkdtempSync(join(tmpdir(), 'crew-relay-'));
  const said: string[] = [];
  const say = (t: string): void => { said.push(t); };
  assert.equal(await roleCommand(['pull'], laptop.root, say, { home: laptop.home! }), 2, 'no folder named yet');
  await roleCommand(['relay', folder], laptop.root, say, { home: laptop.home!, now: 2000 });
  assert.equal(readRelay(here).folder, folder);

  recordRun(there, pack(), broke('medium'), { trigger: 'schedule', now: 1000 });
  const file = relayOut(there, 'office-box', folder);
  assert.deepEqual(relayIn(here, 2000), { files: 1, findings: 1, items: 1, runs: 1, errors: [] });
  assert.deepEqual(relayIn(here, 2100), { files: 0, findings: 0, items: 0, runs: 0, errors: [] }, 'an unchanged file is not read again');

  // The runner writes again after its next round: the same finding, worse, is one finding here.
  recordRun(there, pack(), broke('high'), { trigger: 'schedule', now: 3000 });
  relayOut(there, 'office-box', folder);
  utimesSync(file, new Date(5000), new Date(5000));
  // A second runner's file is broken: it is named, and the first runner's file is still read.
  writeFileSync(join(folder, 'night-box.onecrew-roles'), '{"findings":');
  said.length = 0;
  assert.equal(await roleCommand(['pull'], laptop.root, say, { home: laptop.home!, now: 6000 }), 1);
  assert.match(said.join('\n'), /1 runner file read: 1 new or changed findings, 0 Inbox items and 1 runs/);
  assert.match(said.join('\n'), /not read: night-box\.onecrew-roles/);
  assert.equal(here.findings().length, 1);
  assert.equal(here.findings()[0]!.severity, 'high');
  assert.equal(inbox(here).length, 1);

  // The broken file is tried again next round, and read once it is fixed.
  writeFileSync(join(folder, 'night-box.onecrew-roles'), JSON.stringify(exportState((() => { const w = workspace(); return new RoleStore(w.root, w.home); })(), 'night-box')));
  assert.equal(relayIn(here, 7000).errors.length, 0);
  assert.throws(() => relayOut(there, '../escape', folder), /not a runner name/);
  await roleCommand(['relay', 'off'], laptop.root, say, { home: laptop.home! });
  assert.equal(readRelay(here).folder, undefined);
});
