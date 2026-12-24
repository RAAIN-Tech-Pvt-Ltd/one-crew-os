// Automations in the run list and the overview (#136): marked with their job, grouped by where they stand, and drawn
// in the deck's Agents overview.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { control } from '../src/core/runs/lifecycle.ts';
import { RunStore } from '../src/core/runs/store.ts';
import { automationSummary, automationsView, type JobLine } from '../src/core/schedule/overview.ts';
import { recorded } from '../src/core/schedule/run-record.ts';
import { stateDir, type RunDeps } from '../src/core/schedule/run.ts';
import { overviewRows } from '../src/core/agentpane/overview.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import type { Job } from '../src/core/schedule/schedule.ts';

test('an automation step is a run marked with its job, ending as the step answered, and not stopped from the run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-autorun-'));
  try {
    const d = { root: dir, home: join(dir, 'home') } as RunDeps;
    const job = { id: 'nightly', check: 'agent', at: 'daily 02:00', agent: 'claude' } as Job;
    const store = new RunStore(dir, d.home);
    let during = '';
    await recorded(async () => { during = store.list()[0]!.state; return { code: 0, account: 'work', costUsd: 0.5 }; })('p', dir, 1, d, job);
    const [done] = store.list();
    assert.equal(during, 'UNDERSTANDING');
    assert.equal(done!.job, 'nightly');
    assert.equal(done!.session, 'job:nightly');
    assert.equal(done!.state, 'COMPLETED');
    assert.equal(done!.account, 'work');
    assert.equal(done!.costUsd, 0.5);

    await recorded(async () => ({ code: 75, waitUntil: Date.now() + 1000, note: 'every account is at its limit' }))('p', dir, 1, d, job);
    const waiting = store.list().find((r) => r.state === 'BLOCKED')!;
    assert.match(waiting.activity, /at its limit/);
    const stop = await control({ store }, 'stop', waiting);
    assert.equal(stop.result, 'unsupported');
    assert.match(stop.message, /jobs stop schedule:nightly/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the overview groups automations by where they stand, with the next run and the platform cap', () => {
  const line = (id: string, state: JobLine['state'], status: string): JobLine => ({ id, kind: 'agent', what: '', where: 'this computer', delivers: '', state, status, next: '12-13 02:00', paused: false });
  const text = automationSummary({ jobs: [line('a', 'running', 'working now'), line('b', 'waiting', 'waiting for a limit to reset, continues 12-12 19:35 UTC'), line('c', 'failed', 'failed 2 h ago'), line('e', 'new', 'has not run yet')], platform: { used: 2, cap: 3 } }).map((r) => r.text).join('\n');
  assert.match(text, /running: 1\n\s+a\b.*working now/);
  assert.match(text, /waiting for a reset: 1\n\s+b\b.*continues 12-12 19:35 UTC/);
  assert.match(text, /finished: 1\n\s+c\b.*failed/);
  assert.match(text, /on our platform: 2 of 3/);
  assert.deepEqual(automationSummary({ jobs: [], platform: { used: 0, cap: 3 } }), []);
});

test('the deck\'s Agents overview draws running, waiting and finished automations, each in its own colour', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oc-overview-ws-'));
  const store = new AgentOpsStore(mkdtempSync(join(tmpdir(), 'oc-overview-ops-')));
  try {
    const now = Date.UTC(2026, 11, 12, 12, 0);
    const agent = (id: string): Job => ({ id, check: 'agent', at: 'daily 02:00', agent: 'claude', prompt: 'tidy the docs', budgetUsd: 0 } as Job);
    mkdirSync(join(root, '.onecrew'), { recursive: true });
    writeFileSync(join(root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs: [agent('nightly-fix'), agent('docs-sweep'), agent('weekly-audit')] }));
    const state = stateDir(root, store.home);
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, 'waiting.json'), JSON.stringify({
      'nightly-fix': { dir: root, branch: 'b', until: now + 3_600_000, attempts: 1, running: true },
      'docs-sweep': { dir: root, branch: 'b', until: Date.UTC(2026, 11, 12, 19, 35), attempts: 1 },
    }));
    writeFileSync(join(state, 'history.jsonl'), `${JSON.stringify({ job: 'weekly-audit', startedAt: now - 7_200_000, ms: 60_000, outcome: 'passed', exitCode: 0, tail: [] })}\n`);
    const rows = await overviewRows(root, [], [], now, store, new PaneStore(root, store.home));
    const at = (re: RegExp): { text: string; color?: string } => { const r = rows.find((x) => re.test(x.text)); assert.ok(r, `a row matching ${re}`); return r!; };
    assert.equal(at(/^Automations$/).color, 'cyan');
    assert.match(at(/running: 1/).text, /running: 1/);
    assert.equal(at(/nightly-fix/).color, 'green');
    assert.match(at(/nightly-fix/).text, /working now/);
    assert.equal(at(/docs-sweep/).color, 'yellow');
    assert.match(at(/docs-sweep/).text, /continues 12-12 19:35 UTC/);
    assert.match(at(/finished: 1/).text, /finished: 1/);
    assert.equal(at(/weekly-audit/).color, 'gray');
    // The order a person reads: running, then waiting, then finished.
    const order = ['nightly-fix', 'docs-sweep', 'weekly-audit'].map((id) => rows.findIndex((r) => r.text.includes(id)));
    assert.deepEqual([...order].sort((a, b) => a - b), order);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the web status page reads the same automation rows the deck draws, and none outside a repository', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oc-autoweb-'));
  const store = new AgentOpsStore(mkdtempSync(join(tmpdir(), 'oc-autoweb-ops-')));
  try {
    const now = Date.UTC(2026, 11, 12, 12, 0);
    assert.deepEqual(automationsView(root, now, store.home), { rows: [] }, 'not a repository yet');
    execFileSync('git', ['init', '-q'], { cwd: root });
    mkdirSync(join(root, '.onecrew'), { recursive: true });
    writeFileSync(join(root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs: [{ id: 'nightly-fix', check: 'agent', at: 'daily 02:00', agent: 'claude', prompt: 'x', budgetUsd: 0 }] }));
    const state = stateDir(root, store.home);
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, 'waiting.json'), JSON.stringify({ 'nightly-fix': { dir: root, branch: 'b', until: now + 60_000, attempts: 1, running: true } }));
    const web = automationsView(join(root, '.onecrew'), now, store.home).rows.map((r) => r.text);
    assert.ok(web.some((t) => /nightly-fix.*working now/.test(t)), 'a folder inside the repository reads the repository\'s automations');
    const deck = (await overviewRows(root, [], [], now, store, new PaneStore(root, store.home))).map((r) => r.text);
    for (const line of web) assert.ok(deck.includes(line), `the deck draws "${line}" too`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
