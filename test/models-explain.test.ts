/** `onecrew models explain` says what would run each step, and why, without running anything (#381). */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { runTask } from '../src/core/agentops/runner.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';
import { explainRequest, type ExplainedStep } from '../src/core/routing/explain.ts';
import { savePersonalPolicy, type Policy } from '../src/core/routing/policy.ts';
import { storeFor } from '../src/core/work/brief.ts';
import { addItem as add } from '../src/core/work/ops.ts';
import type { Item } from '../src/core/work/model.ts';
import type { WorkStore } from '../src/core/work/store.ts';

const NOW = Date.UTC(2026, 11, 23, 12);

function addItem(map: WorkStore, title: string, over: Partial<Item>): string {
  const { id } = add(map, { session: 'test', agent: 'human' }, { title });
  map.mutate('test', { kind: 'note', item: id }, (q) => { Object.assign(q.items[id]!, over); });
  return id;
}

/** Any program started from here fails the test: the folder on PATH holds agents that write a file when they are run. */
function setup(policy: Policy) {
  const dir = mkdtempSync(join(tmpdir(), 'explain-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  mkdirSync(join(dir, '.onecrew'));
  writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'p' }));
  const store = new AgentOpsStore(join(dir, 'ops'));
  store.saveAccounts((['claude', 'codex'] as const).map((provider, i) => ({ id: provider, provider, label: provider, auth: 'cli-login', configDir: join(dir, provider), priority: i + 1, enabled: true })));
  savePersonalPolicy(store.home, policy);
  const full = (id: string) => store.recordCapacity(id, { rate_limits: { five_hour: { used_percentage: 100, resets_at: NOW / 1000 + 7200 } } }, NOW);
  const out: string[] = [];
  const io = { out: (t: string) => out.push(t), err: (t: string) => out.push(t), store, now: () => NOW };
  const cmd = async (json: boolean, ...a: string[]) => { out.length = 0; return { code: await runAgentOps(['models', 'explain', ...a, '--cwd', dir], json, io), text: out.join('\n') }; };
  return { dir, store, full, cmd };
}

test('a request shows its kind, its route and the ones passed over with the reason', async () => {
  const t = setup({ plan: ['gemini:heavy', 'claude:opus:high', 'codex:heavy'] });
  t.full('claude');
  const r = await t.cmd(false, 'Plan the move to gRPC');
  assert.equal(r.code, 0);
  assert.equal(r.text, [
    'Plan the move to gRPC',
    '  kind   plan: from its words, it asks for a plan',
    '  uses   codex gpt-6.2-astra on codex, cost high   (codex:heavy, on your list for plan)',
    '  passed over gemini:heavy: no gemini account is signed in here',
    '  passed over claude:opus:high: account claude is at the limit until 14:00 UTC',
    'Nothing was started. Limits and sign-ins can change before the work runs.',
  ].join('\n'));
  const { steps } = JSON.parse((await t.cmd(true, 'Plan the move to gRPC')).text) as { steps: ExplainedStep[] };
  assert.deepEqual([steps[0]!.kind.source, steps[0]!.route!.model, steps[0]!.passed.length], ['rules', 'gpt-6.2-astra', 2]);
  assert.match((await t.cmd(false, 'Plan it', '--kind', 'docs')).text, /kind {3}docs: you said so\n {2}uses {3}codex gpt-6-luna:low/);
  assert.equal((await t.cmd(false)).code, 2);
});

test('--staged shows the three stages, and what would wait says until when', async () => {
  const t = setup({ plan: ['claude:heavy'], implement: ['codex:standard'] });
  const { steps } = JSON.parse((await t.cmd(true, 'add teams', '--staged')).text) as { steps: ExplainedStep[] };
  assert.deepEqual(steps.map((s) => [s.step, s.route!.provider, s.route!.model]), [['plan', 'claude', 'opus'], ['implement', 'codex', 'gpt-6.2-sol'], ['review', 'claude', 'sonnet']]);
  t.full('claude'); t.full('codex');
  assert.match((await t.cmd(false, 'Plan it')).text, /stops {2}every account is at its limit.*wait until 2026-12-23 14:00 UTC/);
});

test('--item shows the item after the open items it waits for, by their labels, and holds sensitive work back', async () => {
  const t = setup({ docs: ['claude:light'], fix: ['codex:heavy'] });
  const map = storeFor(t.dir, null);
  const doc = addItem(map, 'Something for the readers', { labels: ['documentation'] });
  const done = addItem(map, 'Old work', { labels: ['bug'], status: 'done' });
  const secret = addItem(map, 'Fix the ledger', { sensitive: true });
  const top = addItem(map, 'The export is wrong', { labels: ['bug'], dependsOn: [doc, done, secret] });
  const { steps } = JSON.parse((await t.cmd(true, '--item', top)).text) as { steps: ExplainedStep[] };
  assert.deepEqual(steps.map((s) => [s.step.split(' ')[0], s.kind.kind, s.kind.source, s.route?.provider]), [[doc, 'docs', 'work', 'claude'], [secret, 'fix', 'rules', undefined], [top, 'fix', 'work', 'codex']]);
  assert.match(steps[1]!.stopped!, /may not leave this machine/);
  assert.equal((await t.cmd(false, '--item', 'W-99')).code, 2);
});

test('explain names what a run then uses', async () => {
  for (const policy of [{ plan: ['codex:heavy'] }, { plan: ['gemini', 'claude:light'] }, {}] as Policy[]) {
    const t = setup(policy);
    const said = explainRequest('Plan the move', t.store, t.dir, NOW)[0]!.route!;
    const calls: { bin: string; args: string[] }[] = [];
    const spawner: Spawner = async (bin, args) => { calls.push({ bin, args }); return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: 'ok' }), stderr: '' }; };
    await runTask({ store: t.store, ledger: new LedgerStore(t.store.ledgerRoot(), 'box'), spawner, now: () => NOW }, { prompt: 'Plan the move', cwd: t.dir, signals: { kind: 'plan' } });
    assert.equal(calls[0]!.bin, said.provider);
    assert.ok(calls[0]!.args.includes(said.model!), `${said.model} in ${calls[0]!.args.join(' ')}`);
  }
});

test('explain starts no program and calls no model, even with the small model turned on', async () => {
  const t = setup({ plan: ['claude:opus'] });
  t.store.saveSettings({ ...t.store.settings(), askKind: true });
  const bin = mkdtempSync(join(tmpdir(), 'explain-bin-'));
  const mark = join(bin, 'started');
  for (const name of ['claude', 'codex', 'gemini', 'opencode']) writeFileSync(join(bin, name), `#!/bin/sh\ntouch "${mark}"\nexit 1\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try { for (const request of ['Plan the move', 'the header, blue']) assert.equal((await t.cmd(false, request)).code, 0); } finally { process.env.PATH = path; }
  await assert.rejects(async () => { const { statSync } = await import('node:fs'); statSync(mark); }, 'no agent was started');
});
