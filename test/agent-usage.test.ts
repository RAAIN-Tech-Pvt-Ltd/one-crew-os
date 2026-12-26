import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readLine } from '../src/core/agentpane/adapters.ts';
import { codexUsage } from '../src/core/agentpane/codex-usage.ts';
import type { Runner } from '../src/core/agentpane/inside.ts';
import { usageBars } from '../src/core/agentpane/usage-bars.ts';
import { limits, overviewRows } from '../src/core/agentpane/overview.ts';
import { accountStrip, AgentPane, OVERVIEW, slashMenu } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { ledgerOf } from '../src/core/agentpane/overview.ts';

// Lines as Claude Code 2.1.337 wrote them, shortened.
const LIMITS = '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","unifiedWindows":{"five_hour":{"utilization":0.56,"resetsAt":1796477400},"seven_day":{"utilization":0.49,"resetsAt":1796965200}}}}';
const RESULT = '{"type":"result","total_cost_usd":0.0024,"usage":{"input_tokens":2,"cache_creation_input_tokens":11468,"cache_read_input_tokens":15204,"output_tokens":4},"permission_denials":[]}';

test('what a turn used and how much of each window is left are read from the program\'s reply', () => {
  assert.deepEqual(readLine('claude', LIMITS), [{ kind: 'limits', windows: { five_hour: { used_percentage: 56, resets_at: 1796477400 }, seven_day: { used_percentage: 49, resets_at: 1796965200 } } }]);
  assert.deepEqual(readLine('claude', RESULT)[0], { kind: 'usage', input: 2, output: 4, cacheRead: 15204, cacheWrite: 11468, costUsd: 0.0024 });
  assert.equal(readLine('claude', '{"type":"result","total_cost_usd":0,"usage":{"input_tokens":0,"output_tokens":0}}').some((e) => e.kind === 'usage'), false);
});

test('the overview lists every account with what was tracked and what its provider last said', async () => {
  const store = new AgentOpsStore(mkdtempSync(join(tmpdir(), 'crew-ops-')));
  const root = mkdtempSync(join(tmpdir(), 'crew-ws-'));
  const now = 1796470000_000;
  store.recordCapacity('claude', { rate_limits: { five_hour: { used_percentage: 56, resets_at: 1796477400 } } }, now);
  await ledgerOf(store).append([{ id: 'a', ts: now - 1000, provider: 'claude', model: 'haiku', account: 'claude', project: 'shop', inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.25, costKind: 'estimated', source: 'run' }]);
  store.audit({ action: 'agent turn', account: 'claude', outcome: 'done' }, now);
  assert.equal(limits(store, 'claude', now).session, '56% 2h');
  const text = (await overviewRows(root, [{ id: 'claude', provider: 'claude' }], [], now, store, new PaneStore(root, store.home))).map((r) => r.text).join('\n');
  assert.match(text, /claude\s+claude\s+56% 2h\s+\?\s+1\.5k \$0\.25/);
  assert.match(text, /By model \(30 days\)\s+haiku/);
  assert.match(text, /action=agent turn account=claude outcome=done/);
});

test('a command with a value lists what can be chosen, and chosen values are set', async () => {
  assert.deepEqual(slashMenu('claude', '/thinking ').map((c) => c.name), ['/thinking low', '/thinking medium', '/thinking high', '/thinking default']);
  assert.ok(slashMenu('claude', '/model s').some((c) => c.name === '/model sonnet'));
  assert.ok(slashMenu('claude', '/permissions edits ').length === 2);
  assert.equal(accountStrip([], OVERVIEW, 80).hits[0]!.id, OVERVIEW);
  const root = mkdtempSync(join(tmpdir(), 'crew-ws-'));
  const pane = new AgentPane(root, new PaneStore(root, mkdtempSync(join(tmpdir(), 'crew-home-'))));
  const client = { root, call: async () => ({ entries: [] }) } as never;
  await pane.handle('/permissions edits on', 'claude', 'claude', client);
  assert.equal(pane.current('claude', 'claude').edits, true);
  assert.equal(await pane.handle('usage report', 'claude', 'claude', client), null);
  // Gemini has no command for its limits outside its own screen, and the tab says so.
  const answer = await pane.handle('/usage', 'gemini', 'gemini', client, () => assert.fail('no window'));
  assert.match(answer!, /only in its own screen\. Tracked here/);
});

test('the model list of an OpenCode account shows where a free model is hosted, and which ones the filter holds back', () => {
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-home-'));
  try {
    const ops = new AgentOpsStore();
    ops.saveAccounts([{ id: 'open', provider: 'opencode', enabled: true, models: ['zen/big', 'zen/small-free', 'far/other-free'] } as never]);
    ops.saveSettings({ ...ops.settings(), freeModels: { filter: 'eu-us', trusted: [{ provider: 'zen', model: 'small-free', hosting: 'eu', source: 'https://example.com/hosting', reviewed: '2026-12-01' }] } });
    const shown = Object.fromEntries(slashMenu('opencode', '/model ').map((c) => [c.name.slice(7), c.about]));
    assert.match(shown['zen/small-free']!, /^free, .*eu/i);
    assert.doesNotMatch(shown['zen/small-free']!, /not on your trusted list/);
    assert.match(shown['far/other-free']!, /free, origin unknown; not on your trusted list/);
    assert.equal(shown['zen/big'], "your account's model");
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
});

test('/usage runs the program\'s own command, never a request to a model', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-ws-'));
  const pane = new AgentPane(root, new PaneStore(root, mkdtempSync(join(tmpdir(), 'crew-home-'))));
  const client = { root, call: async () => assert.fail('no agent turn') } as never;
  const asked: string[] = [];
  const run: Runner = (provider, args) => { asked.push(`${provider} ${args.join(' ')}`); return { send: () => undefined, stop: () => undefined, done: Promise.resolve(0) }; };
  for (const provider of ['claude', 'codex', 'opencode'] as const) await pane.handle('/usage', provider, provider, client, () => assert.fail('no window'), run);
  assert.deepEqual(asked, ['claude -p /usage --no-session-persistence', 'codex app-server', 'opencode stats']);
});

test('codex limits are asked of its app server and said as lines', () => {
  const written: { id?: number; method?: string }[] = [];
  const said: string[] = [];
  const take = codexUsage((m) => written.push(m), (lines) => said.push(...lines));
  assert.equal(take('{"id":1,"result":{}}'), undefined);
  assert.deepEqual(written.map((m) => m.method), ['initialize', 'initialized', 'account/rateLimits/read']);
  assert.equal(take('{"method":"remoteControl/status/changed","params":{}}'), undefined);
  assert.equal(take('{"id":2,"result":{"rateLimits":{"planType":"plus","primary":{"usedPercent":12,"windowDurationMins":300},"secondary":{"usedPercent":40,"windowDurationMins":10080}}}}'), 0);
  assert.deepEqual(said, ['Plan: plus', '5h limit: 12% used', 'Weekly limit: 40% used']);
  assert.equal(take('{"id":2,"error":{"message":"sign in first"}}'), 1);
});

test('a limit is drawn as a bar with its reset, and the wait for it is said', async () => {
  assert.deepEqual(usageBars(['Current session: 25% used · resets Dec 7, 7:05pm', 'Last 24h · 3 sessions']), ['', 'Current session', `${'█'.repeat(10)}${'░'.repeat(30)}  25% used`, 'Resets Dec 7, 7:05pm', 'Last 24h · 3 sessions']);
  const root = mkdtempSync(join(tmpdir(), 'crew-ws-'));
  const pane = new AgentPane(root, new PaneStore(root, mkdtempSync(join(tmpdir(), 'crew-home-'))));
  const run: Runner = (_p, _a, _c, _e, said) => { said(['Current week: 92% used']); return { send: () => undefined, stop: () => undefined, done: new Promise(() => undefined) }; };
  assert.match((await pane.handle('/usage', 'claude', 'claude', { root, call: async () => ({ entries: [] }) } as never, () => assert.fail('no window'), run))!, /asking claude/);
  const id = pane.current('claude', 'claude').id;
  assert.ok(pane.busy(id, []));
  assert.match(pane.rows('claude', 'claude', 120, 30, [], 0).map((r) => r.left).join('\n'), /92% used[\s\S]*waiting for claude usage/);
});
