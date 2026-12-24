import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readSchedule } from '../src/core/schedule/run.ts';
import { roleCommand } from '../src/core/roles/cli.ts';
import { readSettings, settingsFile } from '../src/core/roles/pack.ts';
import { applyProfile, pickProfile, PROFILES, STARTER_MONTHLY_CAP } from '../src/core/roles/profile.ts';
import { packsAt } from '../src/core/roles/service.ts';
import { RoleStore } from '../src/core/roles/store.ts';
import { capReached } from '../src/core/roles/triggers.ts';

const dirs = (connections: string[] = ['issues', 'ci', 'pull-requests', 'releases', 'github-issue']): { root: string; home: string } => {
  const root = mkdtempSync(join(tmpdir(), 'role-profile-'));
  const home = mkdtempSync(join(tmpdir(), 'role-profile-home-'));
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(settingsFile(root), JSON.stringify({ connections, enabled: [] }));
  return { root, home };
};
const run = async (args: string[], root: string, home: string): Promise<{ code: number; text: string }> => {
  const lines: string[] = [];
  const code = await roleCommand(args, root, (t) => lines.push(t), { home });
  return { code, text: lines.join('\n') };
};

test('a company profile is picked from the stage and the size of the team', () => {
  assert.equal(pickProfile({ people: 1, revenue: false }), 'solo-founder');
  assert.equal(pickProfile({ people: 4, revenue: true }), 'small-team');
  assert.equal(pickProfile({ people: 40, revenue: true }), 'growing-company');
});

test('the solo founder profile switches on the product manager, CPO, CTO, developer, QA and marketing roles, each proposing only', () => {
  const { root, home } = dirs();
  const r = applyProfile({ root, home }, 'solo-founder', { objectives: ['Faster checkout'] });
  assert.deepEqual(r.on.sort(), ['cpo', 'cto', 'developer', 'marketing', 'product-manager', 'qa']);
  assert.deepEqual(readSettings(root).enabled.sort(), ['cpo', 'cto', 'developer', 'marketing', 'product-manager', 'qa']);
  assert.deepEqual(readSettings(root).objectives, ['Faster checkout']);
  const packs = packsAt({ root, home }).packs;
  for (const name of r.on) {
    const p = packs.find((x) => x.name === name)!;
    for (const o of p.outputs.filter((x) => x !== 'inbox')) assert.equal(p.autonomy[o], 'propose', `${name} ${o}`);
  }
});

test('every role a profile switches on has a starter monthly budget and tells you only about findings', () => {
  const { root, home } = dirs();
  applyProfile({ root, home }, 'solo-founder');
  const s = readSettings(root);
  for (const name of s.enabled) {
    assert.equal(typeof s.budgets?.[name], 'number', name);
    assert.ok(s.budgets![name]! <= STARTER_MONTHLY_CAP, name);
    assert.equal(s.notify?.[name], 'findings', name);
  }
  const jobs = readSchedule(root).jobs.filter((j) => j.check === 'role');
  assert.ok(jobs.length >= 3);
  for (const j of jobs) assert.equal(j.notify, 'findings', j.id);
  // The starter budget holds back a run the pack's own budget would allow.
  const store = new RoleStore(root, home);
  store.log({ at: Date.now(), role: 'qa', trigger: 'manual', outcome: 'ok', findings: 0, spent: 9.8 });
  const qa = packsAt({ root, home }).packs.find((p) => p.name === 'qa')!;
  assert.ok(qa.budget.month > s.budgets!.qa!);
  assert.equal(capReached(new RoleStore(root, home), qa, 'manual', Date.now()), undefined, 'the pack alone would run');
  assert.match(capReached(new RoleStore(root, home), qa, 'manual', Date.now(), s.budgets!.qa) ?? '', /of its \$10 monthly budget/);
});

test('a role whose connections are missing stays off and says what to connect', () => {
  const { root, home } = dirs(['issues']);
  const r = applyProfile({ root, home }, 'solo-founder');
  assert.ok(!r.on.includes('cto'));
  assert.match(r.needs.find((n) => n.role === 'cto')!.missing.join(' '), /ci, which is not connected/);
});

test('onecrew role objectives changes the objectives without running setup again', async () => {
  const { root, home } = dirs();
  assert.equal((await run(['setup', 'solo-founder', '--objective', 'Faster checkout'], root, home)).code, 0);
  const before = readSettings(root);
  const out = await run(['objectives', 'Offline mode', 'Faster checkout'], root, home);
  assert.equal(out.code, 0);
  const after = readSettings(root);
  assert.deepEqual(after.objectives, ['Offline mode', 'Faster checkout']);
  assert.deepEqual(after.enabled, before.enabled);
  assert.deepEqual(after.budgets, before.budgets);
  assert.match((await run(['objectives'], root, home)).text, /- Offline mode/);
  const list = await run(['setup'], root, home);
  for (const name of Object.keys(PROFILES)) assert.match(list.text, new RegExp(name));
});
