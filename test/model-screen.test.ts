// The model screen lists every phase with its effective choice and the reason; local models show only when a server answers.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import type { ModelEntry } from '../src/core/routing/router.ts';
import { detectLocal, renderScreen, screenRows } from '../src/core/routing/screen.ts';

const catalog: ModelEntry[] = [
  { provider: 'claude', model: 'haiku', tier: 'light', relativeCost: 1, contextTokens: 200000 },
  { provider: 'claude', model: 'sonnet', tier: 'standard', relativeCost: 3, contextTokens: 200000 },
  { provider: 'claude', model: 'opus', tier: 'heavy', relativeCost: 10, contextTokens: 200000 },
];
const small: ModelEntry = { provider: 'claude', model: 'tiny', tier: 'standard', relativeCost: 0.5, contextTokens: 32000 };

const folder = (): string => mkdtempSync(join(tmpdir(), 'crew-screen-'));

test('every kind is listed with its automatic model and the reason', () => {
  const home = folder();
  const text = renderScreen(screenRows(home, home, catalog, ['claude']), null);
  for (const line of [
    'plan - analyze, design and plan   (automatic: plan starts at heavy)',
    'test - write tests   (automatic: test starts at standard)',
    'trivial - a small chore   (automatic: trivial starts at light)',
    'session - the screen opened by agent start   (automatic: each agent\'s own default)',
  ]) assert.ok(text.includes(`${line}\n`), line);
  assert.match(text, /^plan .*\n    claude   opus:high          cost high$/m);
  assert.match(text, /^implement .*\n    claude   sonnet:medium      cost medium$/m);
  assert.match(text, /^docs .*\n    claude   haiku:low          cost low$/m);
});

test('a list shows in its order, as yours or the project’s, with what each route means and its cost', () => {
  const home = folder();
  mkdirSync(join(home, '.onecrew'), { recursive: true });
  writeFileSync(join(home, '.onecrew', 'standards.json'), JSON.stringify({ models: { review: ['claude:opus:high', 'any:light@work'] } }));
  const project = screenRows(home, home, catalog, ['claude']).find((r) => r.key === 'review')!;
  assert.deepEqual([project.source, project.routes.map((r) => [r.route, r.model, r.effort, r.account, r.cost])], ['project', [['claude:opus:high', 'opus', 'high', null, 'high'], ['any:light@work', 'haiku', null, 'work', 'low']]]);
  assert.match(renderScreen([project], null), /  1 claude   opus:high          cost high\n  2 claude   haiku              cost low     account work\n/);
});

test('a model smaller than the work usually needs gets a warning', () => {
  const home = folder();
  const big = screenRows(home, home, catalog.filter((m) => m.model === 'haiku'), ['claude']);
  assert.ok(big.every((r) => r.routes.every((x) => x.warning === undefined)), 'a 200,000 token model fits every kind');
  const tiny = screenRows(home, home, [small], ['claude']);
  const of = (key: string) => tiny.find((r) => r.key === key)!.routes[0]!.warning;
  assert.match(of('implement') ?? '', /holds 32,000 tokens, below the ~60,000 this work usually reads/);
  assert.equal(of('docs'), undefined, 'docs needs 30,000');
  assert.match(renderScreen(tiny, null), /warning: holds 32,000 tokens, below the ~120,000 this work usually reads/);
});

test('a local model is listed only when its server answers', async () => {
  const up = (async () => new Response(JSON.stringify({ models: [{ name: 'llama3:8b' }, { name: 'qwen2.5-coder:7b' }] }))) as typeof fetch;
  const down = (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch;
  const empty = (async () => new Response(JSON.stringify({ models: [] }))) as typeof fetch;
  assert.deepEqual(await detectLocal(up), { server: 'ollama', models: ['llama3:8b', 'qwen2.5-coder:7b'] });
  assert.equal(await detectLocal(down), null);
  assert.equal(await detectLocal(empty), null);
  const home = folder();
  const rows = screenRows(home, home, catalog, ['claude']);
  assert.match(renderScreen(rows, { server: 'ollama', models: ['llama3:8b'] }), /local models \(ollama is running\): llama3:8b/);
  assert.doesNotMatch(renderScreen(rows, null), /llama3/);
});

test('onecrew models prints the screen and --json carries the same rows', async () => {
  const dir = folder();
  const out: string[] = [];
  const io = { out: (t: string) => out.push(t), err: (t: string) => out.push(t), store: new AgentOpsStore(join(dir, 'ops')), now: () => 1, localModels: async () => null };
  assert.equal(await runAgentOps(['models', '--cwd', dir], false, io), 0);
  assert.match(out.join('\n'), /plan - analyze, design and plan   \(automatic: [^\n]+\)\n\s+claude\s+\S+\s+cost/);
  out.length = 0;
  assert.equal(await runAgentOps(['models', '--cwd', dir], true, io), 0);
  const j = JSON.parse(out.join('')) as { rows: { key: string; routes: { provider: string }[]; why: string }[]; local: unknown };
  assert.equal(j.local, null);
  assert.equal(j.rows.length, 12, 'every kind and the session screen');
  assert.ok(j.rows.filter((r) => r.key !== 'session').every((r) => r.routes.length === 3));
  assert.ok(j.rows.every((r) => r.why.length > 0), 'every row has a reason');
});
