/** The order across providers (#375): the first route that can run does the work, and the run says why the others were passed over. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { runTask } from '../src/core/agentops/runner.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';
import { savePersonalPolicy, type Policy } from '../src/core/routing/policy.ts';

const NOW = Date.UTC(2026, 11, 23, 12);
const H = 3_600_000;

function setup(policy: Policy, accounts: [string, string][] = [['one', 'claude'], ['two', 'claude'], ['cx', 'codex'], ['gem', 'gemini']]) {
  const dir = mkdtempSync(join(tmpdir(), 'order-'));
  mkdirSync(join(dir, '.onecrew'));
  writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'p' }));
  const store = new AgentOpsStore(join(dir, 'ops'));
  store.saveAccounts(accounts.map(([id, provider], i) => ({ id, provider: provider as 'claude', label: id, auth: 'cli-login', configDir: join(dir, id), priority: i + 1, enabled: true })));
  savePersonalPolicy(store.home, policy);
  const calls: { bin: string; args: string[] }[] = [];
  let answer = (_bin: string, _n: number): { code: number; stdout: string; stderr: string } => ({ code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: 'ok', session_id: 's' }), stderr: '' });
  const spawner: Spawner = async (bin, args) => { calls.push({ bin, args }); return answer(bin, calls.length); };
  const full = (id: string) => store.recordCapacity(id, { rate_limits: { five_hour: { used_percentage: 100, resets_at: (NOW + 2 * H) / 1000 } } }, NOW);
  const run = (o: Partial<Parameters<typeof runTask>[1]> = {}) => runTask({ store, ledger: new LedgerStore(store.ledgerRoot(), 'box'), spawner, now: () => NOW }, { prompt: 'plan it', cwd: dir, signals: { kind: 'plan' }, ...o });
  return { dir, store, calls, full, run, answer: (f: typeof answer) => { answer = f; } };
}
const model = (args: string[]): string | undefined => args[args.findIndex((a) => a === '--model' || a === '-m') + 1];

test('claude:opus,codex:… runs on Claude while it has room, and on Codex when every Claude account is at its limit', async () => {
  const t = setup({ plan: ['claude:opus', 'codex:gpt-6.2-astra'] });
  await t.run();
  assert.deepEqual([t.calls[0]!.bin, model(t.calls[0]!.args)], ['claude', 'opus']);
  t.full('one');
  await t.run();
  assert.equal(t.calls[1]!.bin, 'claude', 'the second Claude account still has room');
  t.full('two');
  const out = await t.run();
  assert.deepEqual([t.calls[2]!.bin, model(t.calls[2]!.args)], ['codex', 'gpt-6.2-astra']);
  assert.ok(out.decisions.some((d) => /^passed over claude:opus: its accounts are at the limit until 14:00 UTC$/.test(d)), out.decisions.join('\n'));
  const line = t.store.auditEntries().at(-1)!;
  assert.equal(line.route, 'codex:gpt-6.2-astra');
  assert.match(String(line.passed), /claude:opus/);
});

test('a limit met during the work moves on to the next route of the list', async () => {
  const t = setup({ plan: ['claude:opus@one', 'gemini:heavy', 'codex:heavy'] });
  t.answer((bin) => (bin === 'claude' ? { code: 1, stdout: '', stderr: 'Claude usage limit reached. Your limit will reset at 5pm' } : { code: 0, stdout: JSON.stringify({ response: 'ok', session_id: 's' }), stderr: '' }));
  const out = await t.run();
  assert.equal(out.status, 'done');
  assert.deepEqual(t.calls.map((c) => c.bin), ['claude', 'gemini'], 'not the second Claude account, and not Codex');
});

test('when no route can run, the first account with room does the work and that is said', async () => {
  const t = setup({ plan: ['claude:opus'] });
  t.full('one'); t.full('two');
  const out = await t.run();
  assert.equal(t.calls.length, 1);
  assert.notEqual(t.calls[0]!.bin, 'claude');
  assert.ok(out.decisions.some((d) => d.startsWith('no route on your list for plan can run now')));
});

test('a provider the company forbids is never chosen, by the list, by room or by name', async () => {
  const t = setup({ plan: ['codex:heavy', 'claude:opus'] });
  writeFileSync(join(t.dir, '.onecrew', 'company-rules.json'), JSON.stringify({ forbiddenProviders: ['codex', 'gemini'] }));
  const out = await t.run();
  assert.equal(t.calls[0]!.bin, 'claude');
  assert.ok(out.decisions.some((d) => /codex left out: your company does not allow it/.test(d)));
  t.full('one'); t.full('two');
  assert.equal((await t.run()).status, 'queued', 'it waits for Claude rather than use a forbidden one');
  const named = await t.run({ account: 'cx' });
  assert.equal(named.status, 'failed');
  assert.match(named.status === 'failed' ? named.reason : '', /does not allow it/);
  assert.ok(t.calls.every((c) => c.bin === 'claude'));
});

test('a model or an account named for the run comes before the list', async () => {
  const t = setup({ plan: ['codex:heavy'] });
  await t.run({ account: 'two' });
  await t.run({ model: 'haiku', provider: 'claude' });
  assert.deepEqual(t.calls.map((c) => c.bin), ['claude', 'claude']);
  assert.equal(model(t.calls[1]!.args), 'haiku');
});

test('a conversation too large for a model passes that route over', async () => {
  const t = setup({ plan: ['claude:opus', 'codex:standard'] });
  const out = await t.run({ signals: { kind: 'plan', contextTokens: 300_000 } });
  assert.equal(t.calls[0]!.bin, 'codex');
  assert.ok(out.decisions.some((d) => /opus holds 200,000 tokens, and this conversation has 300,000/.test(d)));
});

test('work that may not leave this machine runs on a local model or not at all', async () => {
  const cloud = setup({ plan: ['claude:opus'] });
  const no = await cloud.run({ signals: { kind: 'plan', sensitive: true } });
  assert.equal(no.status, 'failed');
  assert.match(no.status === 'failed' ? no.reason : '', /may not leave this machine/);
  assert.equal(cloud.calls.length, 0);
  const local = setup({ plan: ['claude:opus', 'opencode:ollama/qwen3:8b'] }, [['one', 'claude'], ['oc', 'opencode']]);
  await local.run({ signals: { kind: 'plan', sensitive: true } });
  assert.equal(local.calls[0]!.bin, 'opencode');
  assert.ok(local.calls[0]!.args.includes('ollama/qwen3:8b'));
});
