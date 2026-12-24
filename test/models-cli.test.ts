/** `onecrew models`: the order for each kind, where it comes from, presets for every agent, and the refusals. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import type { ScreenRow } from '../src/core/routing/screen.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'models-cli-'));
  mkdirSync(join(dir, '.onecrew'));
  writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'p' }));
  const store = new AgentOpsStore(join(dir, 'ops'));
  store.saveAccounts((['claude', 'codex'] as const).map((provider, i) => ({ id: provider, provider, label: provider, auth: 'cli-default', priority: i + 1, enabled: true })));
  const out: string[] = [];
  const io = { out: (t: string) => out.push(t), err: (t: string) => out.push(t), store, now: () => Date.now(), localModels: async () => null };
  const cmd = async (...a: string[]) => { out.length = 0; return runAgentOps([...a, '--cwd', dir], false, io); };
  const list = async (): Promise<Record<string, ScreenRow>> => {
    out.length = 0;
    assert.equal(await runAgentOps(['models', 'list', '--cwd', dir], true, io), 0);
    return Object.fromEntries((JSON.parse(out.join('\n')) as { rows: ScreenRow[] }).rows.map((r) => [r.key, r]));
  };
  return { dir, store, out, cmd, list };
}

test('models list --json shows the resolved list of each kind and where it came from', async () => {
  const t = setup();
  assert.equal(await t.cmd('models', 'prefer', 'plan', 'claude:opus:high,codex:heavy'), 0);
  assert.equal(await t.cmd('models', 'prefer', 'review', 'codex:heavy', '--shared'), 0);
  const rows = await t.list();
  assert.deepEqual([rows.plan!.source, rows.plan!.routes.map((r) => [r.provider, r.model, r.effort])], ['yours', [['claude', 'opus', 'high'], ['codex', 'gpt-6.2-astra', null]]]);
  assert.deepEqual([rows.review!.source, rows.review!.routes.map((r) => r.model)], ['project', ['gpt-6.2-astra']]);
  assert.deepEqual([rows.docs!.source, rows.docs!.routes.map((r) => r.provider)], ['automatic', ['claude', 'codex']], 'an automatic row shows every signed-in agent');
  assert.deepEqual(JSON.parse(readFileSync(join(t.dir, '.onecrew', 'standards.json'), 'utf8')).models, { review: ['codex:heavy'] });
  await t.cmd('models', 'prefer', 'refactor', 'claude:haiku');
  assert.equal((await t.list()).refactor!.routes[0]!.model, 'haiku');
  await t.cmd('models', 'reset', 'plan');
  assert.equal((await t.list()).plan!.source, 'automatic');
});

test('a preset covers every signed-in agent, or the ones named in their order', async () => {
  const t = setup();
  await t.cmd('models', 'preset', 'balanced');
  assert.deepEqual((await t.list()).plan!.routes.map((r) => `${r.provider}:${r.model}:${r.effort}`), ['claude:opus:high', 'codex:gpt-6.2-astra:high']);
  await t.cmd('models', 'preset', 'saver', 'codex', 'claude');
  const rows = await t.list();
  assert.deepEqual(rows.plan!.routes.map((r) => r.model), ['gpt-6.2-sol', 'sonnet']);
  assert.deepEqual(rows.session!.routes.map((r) => r.model), ['sonnet']);
});

test('prefer shows what is set, and refuses what is not a kind, a route or an agent', async () => {
  const t = setup();
  await t.cmd('models', 'prefer', 'implement', 'claude:sonnet | @codex');
  await t.cmd('models', 'prefer', 'test');
  assert.match(t.out.join('\n'), /^test: claude:sonnet \| @codex   \(yours, set for implement\)$/);
  await t.cmd('models', 'prefer', 'agent:explorer', 'claude:haiku');
  assert.equal((await t.list())['agent:explorer']!.routes[0]!.model, 'haiku');
  for (const bad of [['cooking', 'claude'], ['plan', 'grok:fast'], ['plan', 'claude:opus; rm -rf /'], ['plan', 'claude@a@b@']]) assert.equal(await t.cmd('models', 'prefer', ...bad), 2, bad.join(' '));
  assert.equal(await t.cmd('models', 'preset', 'fancy'), 2);
  assert.equal(await t.cmd('models', 'preset', 'saver', 'grok'), 2);
});
