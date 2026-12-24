import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { aggregate, bucketLabel, filterRecords } from '../src/core/ledger/aggregate.ts';
import { parseClaudeTranscript, priceRecords } from '../src/core/ledger/claude-transcript.ts';
import type { UsageRecord } from '../src/core/ledger/record.ts';
import { costCell, dashboardHtml, escapeHtml, textTable } from '../src/core/ledger/report.ts';
import { LedgerStore, sync } from '../src/core/ledger/store.ts';
import { classify, DEFAULT_CATALOG, selectModel } from '../src/core/routing/router.ts';
import type { ModelEntry } from '../src/core/routing/router.ts';

const rec = (id: string, over: Partial<UsageRecord> = {}): UsageRecord => ({
  id, ts: Date.UTC(2026, 10, 27, 10), provider: 'claude', model: 'sonnet', inputTokens: 100, outputTokens: 50,
  cacheReadTokens: 10, cacheWriteTokens: 5, costKind: 'unknown', source: 'transcript', ...over,
});

test('a trivial change goes to the light tier and a plan to the heavy tier', () => {
  assert.equal(classify({ kind: 'trivial' }).tier, 'light');
  assert.equal(classify({ kind: 'plan' }).tier, 'heavy');
  assert.equal(selectModel({ kind: 'trivial' }, DEFAULT_CATALOG, { providers: ['claude'] })?.model, 'haiku');
  assert.equal(selectModel({ kind: 'plan' }, DEFAULT_CATALOG, { providers: ['claude'] })?.model, 'opus');
});

test('risk, size and ambiguity raise the tier, and every step is explained', () => {
  const d = classify({ kind: 'implement', highRisk: true, fileCount: 20 });
  assert.equal(d.tier, 'heavy');
  assert.equal(d.effort, 'high');
  assert.ok(d.reasons.some((r) => /high-risk/.test(r)) && d.reasons.some((r) => /20 files/.test(r)));
  assert.equal(classify({ kind: 'implement', fileCount: 1, contextTokens: 5_000 }).tier, 'light');
});

test('failed quality gates escalate, never the model asking for more', () => {
  const first = classify({ kind: 'fix', fileCount: 4 });
  const second = classify({ kind: 'fix', fileCount: 4, failedAttempts: 2 });
  assert.equal(first.tier, 'standard');
  assert.equal(second.tier, 'heavy');
});

test('a nearly used window steps down to finish, but never for risky work', () => {
  assert.equal(classify({ kind: 'implement', fileCount: 5, windowUsedPercent: 90 }).tier, 'light');
  assert.equal(classify({ kind: 'implement', fileCount: 5, windowUsedPercent: 90, highRisk: true }).tier, 'heavy');
});

test('a nearly used window does not step ambiguous work down; both step-downs agree and name the rule', () => {
  // Ambiguity earned the tier; a nearly spent window may not silently take it back.
  const ambiguous = classify({ kind: 'implement', ambiguous: true, windowUsedPercent: 90 });
  assert.equal(ambiguous.tier, 'heavy');
  assert.ok(ambiguous.reasons.some((r) => /ambiguous goal/.test(r)));
  assert.ok(!ambiguous.reasons.some((r) => /session window/.test(r)));
  // When it does step down, the reason names the session window; the work is not small, so only the window moves it.
  const stepped = classify({ kind: 'implement', fileCount: 5, windowUsedPercent: 90 });
  assert.equal(stepped.tier, 'light');
  assert.ok(stepped.reasons.some((r) => /session window 90% used: one tier down/.test(r)));
});

test('an override wins, is recorded, and an unavailable override falls back with a stated reason', () => {
  const forced = selectModel({ kind: 'trivial' }, DEFAULT_CATALOG, { providers: ['claude'] }, { model: 'claude/opus', source: 'run-flag' });
  assert.equal(forced?.model, 'opus');
  assert.equal(forced?.overridden, 'run-flag');
  const missing = selectModel({ kind: 'trivial' }, DEFAULT_CATALOG, { providers: ['claude'] }, { model: 'gpt-x', source: 'profile' });
  assert.equal(missing?.model, 'haiku');
  assert.match(missing?.reasons[0] ?? '', /not available/);
  // A model whose own name contains a slash is named whole: the prefix is a provider only when it is one of them.
  const slashed: ModelEntry[] = [{ provider: 'other', model: 'openrouter/qwen3', tier: 'heavy', relativeCost: 2, contextTokens: 100_000 }];
  const whole = selectModel({ kind: 'trivial' }, slashed, { providers: ['other'] }, { model: 'openrouter/qwen3', source: 'profile' });
  assert.equal(whole?.model, 'openrouter/qwen3');
  const prefixed = selectModel({ kind: 'trivial' }, slashed, { providers: ['other'] }, { model: 'other/openrouter/qwen3', source: 'profile' });
  assert.equal(prefixed?.model, 'openrouter/qwen3');
});

test('with no model at the wanted tier the next tier up is used, and with none at all there is no answer', () => {
  const only: ModelEntry[] = [{ provider: 'claude', model: 'big', tier: 'heavy', relativeCost: 9, contextTokens: 200_000 }];
  assert.equal(selectModel({ kind: 'trivial' }, only, { providers: ['claude'] })?.model, 'big');
  assert.equal(selectModel({ kind: 'trivial' }, only, { providers: ['codex'] }), undefined);
  assert.equal(selectModel({ kind: 'trivial', contextTokens: 900_000 }, only, { providers: ['claude'] }), undefined);
});

test('the cheapest eligible model wins and the rest are listed', () => {
  const cat: ModelEntry[] = [
    { provider: 'claude', model: 'b', tier: 'standard', relativeCost: 4, contextTokens: 1e6 },
    { provider: 'codex', model: 'a', tier: 'standard', relativeCost: 2, contextTokens: 1e6 },
    { provider: 'codex', model: 'c', tier: 'standard', relativeCost: 3, contextTokens: 1e6, avoid: ['review'] },
  ];
  const d = selectModel({ kind: 'review', fileCount: 5 }, cat, { providers: ['claude', 'codex'] });
  assert.equal(d?.model, 'a');
  assert.deepEqual(d?.alternatives, ['claude/b']);
});

const transcript = [
  JSON.stringify({ type: 'user', timestamp: '2026-11-27T10:00:00Z' }),
  JSON.stringify({ type: 'assistant', timestamp: '2026-11-27T10:00:05Z', sessionId: 's1', requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet', usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 } } }),
  JSON.stringify({ type: 'assistant', timestamp: '2026-11-27T10:00:05Z', sessionId: 's1', requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet', usage: { input_tokens: 10, output_tokens: 20 } } }),
  'not json',
  JSON.stringify({ type: 'assistant', timestamp: 'bad', message: { model: 'x', usage: {} } }),
].join('\n');

test('transcripts yield one record per request, count what they skip and never invent a cost', () => {
  const { records, skipped } = parseClaudeTranscript(transcript, { project: 'p' });
  assert.equal(records.length, 1);
  assert.equal(skipped, 3);
  assert.deepEqual([records[0]?.inputTokens, records[0]?.outputTokens, records[0]?.cacheReadTokens, records[0]?.cacheWriteTokens], [10, 20, 30, 40]);
  assert.equal(records[0]?.costKind, 'unknown');
  assert.equal(records[0]?.project, 'p');
});

test('pricing marks cost estimated and leaves reported cost alone', () => {
  const priced = priceRecords([rec('a', { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }), rec('b', { costKind: 'reported', costUsd: 9 })], { sonnet: { input: 3, output: 15 } });
  assert.equal(priced[0]?.costUsd, 3);
  assert.equal(priced[0]?.costKind, 'estimated');
  assert.equal(priced[1]?.costUsd, 9);
});

test('aggregation groups by any dimensions and never adds reported to estimated cost', () => {
  const rows = aggregate(
    [rec('1', { costKind: 'reported', costUsd: 2 }), rec('2', { costKind: 'estimated', costUsd: 3 }), rec('3'), rec('4', { model: 'opus', task: 'T1' })],
    ['model'],
  );
  const sonnet = rows.find((r) => r.key[0] === 'sonnet')!;
  assert.deepEqual([sonnet.costReported, sonnet.costEstimated, sonnet.costUnknownRecords, sonnet.records], [2, 3, 1, 3]);
  assert.equal(aggregate([rec('4', { task: 'T1' }), rec('5')], ['task']).length, 2);
  assert.equal(costCell(sonnet), '$2.00 reported + $3.00 est. + 1 unpriced');
});

test('buckets are UTC and weeks start on Monday', () => {
  const ts = Date.UTC(2026, 10, 27, 23, 59);
  assert.equal(bucketLabel(ts, 'day'), '2026-11-27');
  assert.equal(bucketLabel(ts, 'month'), '2026-11');
  assert.equal(bucketLabel(ts, 'week'), '2026-11-23');
  assert.equal(bucketLabel(ts, 'hour'), '2026-11-27T23:00Z');
  assert.equal(filterRecords([rec('1'), rec('2', { model: 'opus' })], { model: 'opus' }).length, 1);
  assert.equal(filterRecords([rec('1')], { from: Date.UTC(2026, 10, 28) }).length, 0);
});

test('the dashboard escapes every label and carries no script', () => {
  const rows = aggregate([rec('1', { model: '<img src=x onerror=alert(1)>' })], ['model']);
  const html = dashboardHtml('Usage <b>', [{ title: 'By model', by: ['model'], rows, kind: 'bars' }, { title: 'Daily', by: ['day'], rows: aggregate([rec('1')], [], 'day'), kind: 'columns' }], 0);
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;img'));
  assert.ok(html.includes('Usage &lt;b&gt;'));
  assert.equal(escapeHtml(`"'&`), '&quot;&#39;&amp;');
  assert.match(textTable(rows, ['model']), /records/);
});

test('the store appends once, merges machines and survives a damaged line', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crew-ledger-'));
  const a = new LedgerStore(join(dir, 'a'), 'laptop');
  assert.equal(await a.append([rec('1'), rec('2'), rec('1')]), 2);
  assert.equal(await a.append([rec('2'), rec('3')]), 1, 'ids already stored are skipped');
  const all = await a.readAll();
  assert.equal(all.records.length, 3);

  const shared = join(dir, 'drive');
  const exec = async () => ({ code: 0, stderr: '' });
  const push = await sync(a, { kind: 'folder', path: shared }, 'push', exec);
  assert.equal(push.copied, 1);
  assert.equal((await sync(a, { kind: 'folder', path: shared }, 'push', exec)).copied, 0, 'unchanged files are not copied again');

  const b = new LedgerStore(join(dir, 'b'), 'desktop');
  await b.append([rec('9', { ts: Date.UTC(2026, 10, 27, 12) })]);
  await sync(b, { kind: 'folder', path: shared }, 'push', exec);
  await sync(a, { kind: 'folder', path: shared }, 'pull', exec);
  assert.equal((await a.readAll()).records.length, 4, 'both machines are visible, no file was overwritten');

  const day = new Date(Date.UTC(2026, 10, 27)).toISOString().slice(0, 10);
  const file = join(dir, 'a', 'usage', day.slice(0, 7), `${day}.laptop.jsonl`);
  await writeFile(file, (await readFile(file, 'utf8')) + 'garbage\n');
  assert.equal((await a.readAll()).skipped, 1);
});

test('machine ids that could escape the folder are refused', () => {
  assert.throws(() => new LedgerStore('/x', '../evil'));
  assert.throws(() => new LedgerStore('/x', 'a/b'));
});

test('rclone sync copies and never deletes, and a malformed remote is refused', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crew-ledger-'));
  const store = new LedgerStore(dir, 'm');
  const calls: string[][] = [];
  const exec = async (cmd: string, args: string[]) => { calls.push([cmd, ...args]); return { code: 0, stderr: '' }; };
  const ok = await sync(store, { kind: 'rclone', remote: 'gdrive:onecrew/usage' }, 'push', exec);
  assert.equal(ok.ok, true);
  assert.equal(calls[0]?.[0], 'rclone');
  assert.equal(calls[0]?.[1], 'copy');
  assert.ok(!calls[0]?.includes('sync') && !calls[0]?.includes('delete'));
  assert.equal((await sync(store, { kind: 'rclone', remote: '--delete-after' }, 'push', exec)).ok, false);
  const failed = await sync(store, { kind: 'rclone', remote: 'x:y' }, 'pull', async () => ({ code: 3, stderr: 'directory not found' }));
  assert.equal(failed.ok, false);
});

test('every built-in model names its source, and a light task with only a Codex account gets a Codex model', () => {
  for (const m of DEFAULT_CATALOG) assert.match(m.source ?? '', /^https:\/\//, m.model);
  const d = selectModel({ kind: 'trivial' }, DEFAULT_CATALOG, { providers: ['codex'] });
  assert.deepEqual([d?.provider, d?.model], ['codex', 'gpt-6-luna']);
});
