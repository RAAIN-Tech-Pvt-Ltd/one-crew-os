import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { roleCommand } from '../src/core/roles/cli.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';
import { inbox, recordRun, RoleStore } from '../src/core/roles/store.ts';
import { EVENTS_JOB, roleJobId } from '../src/core/roles/triggers.ts';
import { readSchedule, writeSchedule } from '../src/core/schedule/run.ts';
import { commandFor } from '../src/core/schedule/schedule.ts';

const REPO = 'example-org/app';
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'roles', name), 'utf8'));

const workspace = (): { root: string; home: string } => {
  const root = mkdtempSync(join(tmpdir(), 'crew-triggers-root-'));
  const home = mkdtempSync(join(tmpdir(), 'crew-triggers-home-'));
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'roles.json'), JSON.stringify({ connections: ['ci', 'pull-requests', 'issues', 'releases', 'dependency-alerts', 'github-issue'], enabled: [], repositories: [REPO] }));
  return { root, home };
};

const role = async (args: string[], root: string, extra: Parameters<typeof roleCommand>[3]): Promise<{ code: number; text: string }> => {
  const lines: string[] = [];
  const code = await roleCommand(args, root, (t) => lines.push(t), extra);
  return { code, text: lines.join('\n') };
};

/** Answers from recorded GitHub responses; every call is kept so a test can count them. */
function recorded(answers: Record<string, unknown>): GitHubApi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    call(_m, path) {
      calls.push(path);
      for (const [prefix, body] of Object.entries(answers)) if (path.startsWith(prefix)) return body;
      return path.includes('/releases') || path.includes('/events') ? [] : { workflow_runs: [] };
    },
  };
}

test('switching a role on adds one schedule job with its cadence and caps; off removes it and keeps its findings', async () => {
  const { root, home } = workspace();
  writeSchedule(root, { version: 1, jobs: [{ id: 'nightly-tests', check: 'tests', at: 'daily 02:00' }] });
  assert.equal((await role(['on', 'security'], root, { home })).code, 0);
  let jobs = readSchedule(root).jobs;
  const job = jobs.find((j) => j.id === roleJobId('security'))!;
  assert.deepEqual({ check: job.check, role: job.role, at: job.at }, { check: 'role', role: 'security', at: 'daily 07:00' });
  assert.equal(typeof job.budgetUsd, 'number');
  assert.deepEqual(commandFor(job), { onecrew: ['role', 'run', 'security', '--trigger', 'schedule'] });
  assert.equal((await role(['on', 'security'], root, { home })).code, 0);
  assert.equal(readSchedule(root).jobs.filter((j) => j.role === 'security').length, 1, 'switching on twice adds no second job');

  const store = new RoleStore(root, home);
  recordRun(store, { name: 'security', outputs: ['inbox'], autonomy: { inbox: 'act' } }, { findings: [{ subject: 'config.js', kind: 'secret', title: 'A key is committed', evidence: [{ source: 'repository', ref: 'config.js' }], severity: 'high' }] });
  assert.equal((await role(['off', 'security'], root, { home })).code, 0);
  jobs = readSchedule(root).jobs;
  assert.deepEqual(jobs.map((j) => j.id), ['nightly-tests'], 'other jobs stay');
  assert.equal(store.findings().length, 1);
  assert.equal(inbox(store).length, 1);
});

test('a role that listens for events schedules the events job while it is on', async () => {
  const { root, home } = workspace();
  await role(['on', 'cto'], root, { home });
  assert.ok(readSchedule(root).jobs.some((j) => j.id === EVENTS_JOB && j.check === 'role-events'));
  assert.deepEqual(commandFor(readSchedule(root).jobs.find((j) => j.id === EVENTS_JOB)!), { onecrew: ['role', 'watch'] });
  await role(['off', 'cto'], root, { home });
  assert.ok(!readSchedule(root).jobs.some((j) => j.id === EVENTS_JOB));
});

test('a failed CI run on a watched repository starts the listening roles once', async () => {
  const { root, home } = workspace();
  await role(['on', 'cto'], root, { home });
  const before = recorded({ [`repos/${REPO}/actions/runs?status=failure`]: fixture('ci-failed-before.json') });
  const first = await role(['watch'], root, { home, api: before, now: Date.UTC(2026, 11, 12) });
  assert.match(first.text, /nothing new/, 'the first poll only notes what is already there');
  const store = new RoleStore(root, home);
  assert.equal(store.runs().length, 0);

  const after = recorded({ [`repos/${REPO}/actions/runs?status=failure`]: fixture('ci-failed-after.json') });
  const second = await role(['watch'], root, { home, api: after, now: Date.UTC(2026, 11, 12, 1) });
  assert.match(second.text, /ci-failed in example-org\/app.*ran cto/);
  const runs = store.runs();
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.trigger, `ci-failed:${REPO}:9002`);

  const third = await role(['watch'], root, { home, api: after, now: Date.UTC(2026, 11, 12, 2) });
  assert.match(third.text, /nothing new/);
  assert.equal(store.runs().length, 1, 'the same event does not start the role twice');
});

test('a role at its monthly budget does not start and says so in the Inbox', async () => {
  const { root, home } = workspace();
  const dir = join(root, '.onecrew', 'roles', 'paid');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---
name: paid
title: Paid role
description: A role that spends money on each run.
sources: [repository]
outputs: [inbox]
autonomy:
  inbox: act
budget:
  run: 2
  month: 5
model: small
runner: builtin:security
---
Look for secrets.
`);
  const now = Date.UTC(2026, 11, 20);
  const store = new RoleStore(root, home);
  store.log({ at: Date.UTC(2026, 11, 2), role: 'paid', trigger: 'schedule', outcome: 'ok', findings: 0, spent: 3.5 });
  store.log({ at: Date.UTC(2026, 10, 28), role: 'paid', trigger: 'schedule', outcome: 'ok', findings: 0, spent: 4 });
  const r = await role(['run', 'paid', '--trigger', 'schedule'], root, { home, now, tracked: () => [] });
  assert.equal(r.code, 1);
  assert.match(r.text, /did not run: paid has spent \$3\.50 of its \$5 monthly budget/);
  const items = inbox(store);
  assert.equal(items.length, 1);
  assert.match(items[0]!.title, /at its monthly budget \(2026-12\)/);
  assert.equal(store.runs().at(-1)!.outcome, 'refused');

  await role(['run', 'paid'], root, { home, now: now + 1000, tracked: () => [] });
  assert.equal(inbox(store).length, 1, 'held again in the same month: the same Inbox item, not a new one');

  const next = await role(['run', 'paid'], root, { home, now: Date.UTC(2027, 0, 3), tracked: () => [] });
  assert.equal(next.code, 0, 'last month does not count against the new one');
});

test('an agent role records what its run cost, and the trigger must be a short name', async () => {
  const { root, home } = workspace();
  const out = join(root, 'out.json');
  writeFileSync(out, JSON.stringify({ findings: [] }));
  assert.equal((await role(['record', 'architect', out, '--spent', '0.42'], root, { home })).code, 0);
  assert.equal(new RoleStore(root, home).runs().at(-1)!.spent, 0.42);
  assert.equal((await role(['record', 'architect', out, '--spent', 'lots'], root, { home })).code, 2);
  assert.equal((await role(['run', 'security', '--trigger', 'x; rm -rf'], root, { home })).code, 2);
});
