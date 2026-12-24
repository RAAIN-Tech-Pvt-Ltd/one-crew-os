/** The Models page (#380) reads and changes what `onecrew models` and `onecrew usage` read and change. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import type { ScreenRow } from '../src/core/routing/screen.ts';
import { modelsPageApi } from '../src/web/models-page.ts';
import { WebHost } from '../src/web/server.ts';

const NOW = Date.UTC(2026, 11, 23, 12);
type Page = { rows: ScreenRow[]; mode: string; askSmallModel: boolean; freeModels: { filter: string }; phases: { phase: string; retryCap?: number; maxTier?: string }[]; providers: string[] };

async function setup(models?: object) {
  const root = mkdtempSync(join(tmpdir(), 'web-models-'));
  mkdirSync(join(root, '.onecrew'));
  const shared = join(root, '.onecrew', 'standards.json');
  writeFileSync(shared, JSON.stringify({ version: 1, project: 'p', ...(models ? { models } : {}) }));
  const store = new AgentOpsStore(join(root, 'ops'));
  store.saveAccounts((['claude', 'codex'] as const).map((provider, i) => ({ id: provider, provider, label: provider, auth: 'cli-login', configDir: join(root, provider), priority: i + 1, enabled: true })));
  const localModels = async () => null;
  const host = new WebHost(modelsPageApi({ root, store: () => store, now: () => NOW, localModels }));
  const started = await host.start();
  const at = `http://127.0.0.1:${started.port}`;
  const login = await fetch(`${at}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual', headers: { connection: 'close' } });
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const raw = (path: string) => fetch(at + path, { headers: { cookie, connection: 'close' } });
  const read = async <T>(path: string): Promise<T> => (await raw(path)).json() as Promise<T>;
  const { csrf } = await read<{ csrf: string }>('/api/session');
  let n = 0;
  const post = async (name: string, body: object) => {
    const r = await fetch(`${at}/api/action/${name}`, { method: 'POST', headers: { cookie, connection: 'close', 'content-type': 'application/json', 'x-onecrew-csrf': csrf, origin: at, 'idempotency-key': `models-page-${++n}` }, body: JSON.stringify(body) });
    return { status: r.status, ...((await r.json()) as { error?: string; result?: { said: string } }) };
  };
  const terminal = async (...args: string[]) => {
    const out: string[] = [];
    assert.equal(await runAgentOps(args[0] === 'models' ? [...args, '--cwd', root] : args, true, { out: (t) => out.push(t), err: (t) => out.push(t), store, now: () => NOW, localModels }), 0);
    return JSON.parse(out.join('\n')) as { rows: ScreenRow[] };
  };
  const plan = (rows: readonly ScreenRow[]) => { const r = rows.find((x) => x.key === 'plan')!; return [r.source, ...r.routes.map((x) => x.route)]; };
  return { root, shared, store, raw, read, post, terminal, plan, stop: () => host.stop() };
}

test('a change on the Models page changes what models list prints', async (t) => {
  const s = await setup({ plan: ['codex:heavy'] });
  t.after(s.stop);
  let page = await s.read<Page>('/api/models');
  assert.deepEqual([s.plan(page.rows), page.rows.find((r) => r.key === 'docs')!.source], [['project', 'codex:heavy'], 'automatic']);
  assert.deepEqual((await s.terminal('models', 'list')).rows, page.rows);

  assert.equal((await s.post('models-prefer', { kind: 'plan', routes: 'claude:opus:high, codex:heavy' })).status, 200);
  assert.deepEqual(s.plan((await s.terminal('models', 'list')).rows), ['yours', 'claude:opus:high', 'codex:heavy']);
  page = await s.read<Page>('/api/models');
  assert.deepEqual(s.plan(page.rows), ['yours', 'claude:opus:high', 'codex:heavy']);

  assert.equal((await s.post('models-reset', { kind: 'plan' })).status, 200);
  assert.deepEqual(s.plan((await s.terminal('models', 'list')).rows), ['project', 'codex:heavy']);
});

test('a preset, clearing every list and the shared list each need a confirm', async (t) => {
  const s = await setup();
  t.after(s.stop);
  assert.equal((await s.post('models-preset', { preset: 'saver', providers: ['codex'] })).status, 409);
  assert.equal((await s.post('models-preset', { preset: 'saver', providers: ['codex'], confirm: true })).status, 200);
  assert.deepEqual(s.plan((await s.terminal('models', 'list')).rows), ['yours', 'codex:standard:high']);
  assert.match((await s.post('models-reset', {})).error!, /confirm/);
  const before = readFileSync(s.shared, 'utf8');
  assert.match((await s.post('models-prefer', { kind: 'plan', routes: 'gemini', shared: true })).error!, /shared list/);
  assert.equal(readFileSync(s.shared, 'utf8'), before);
  assert.equal((await s.post('models-prefer', { kind: 'plan', routes: 'gemini', shared: true, confirm: true })).status, 200);
  assert.deepEqual((JSON.parse(readFileSync(s.shared, 'utf8')) as { models: object }).models, { plan: ['gemini'] });
  assert.equal((await s.post('models-reset', { confirm: true })).status, 200);
  assert.deepEqual(s.plan((await s.terminal('models', 'list')).rows), ['project', 'gemini']);
});

test('a mistake gets the terminal\'s answer, and a value cannot pass as an option', async (t) => {
  const s = await setup();
  t.after(s.stop);
  assert.match((await s.post('models-prefer', { kind: 'cooking', routes: 'claude' })).error!, /a kind of work is one of plan/);
  assert.match((await s.post('models-prefer', { kind: 'plan', routes: '--shared' })).error!, /cannot start with a dash/);
  assert.match((await s.post('models-mode', { mode: 'sometimes' })).error!, /ask\|auto\|pinned/);
  assert.match(await (await s.raw('/api/models-explain')).text(), /the request is required/);
});

test('the session mode, the small model, the free-model filter and phase limits change here too', async (t) => {
  const s = await setup();
  t.after(s.stop);
  for (const [name, body] of [['models-mode', { mode: 'auto' }], ['models-kinds', { on: true }], ['free-models-filter', { filter: 'all' }], ['phase-budget', { phase: 'review', retries: '2', maxTier: 'standard' }]] as const) assert.equal((await s.post(name, body)).status, 200, name);
  const page = await s.read<Page>('/api/models');
  assert.deepEqual([page.mode, page.askSmallModel, page.freeModels.filter], ['auto', true, 'all']);
  assert.deepEqual(s.store.settings().phaseBudgets, { review: { retryCap: 2, maxTier: 'standard' } });
  assert.deepEqual(page.phases.map((p) => [p.phase, p.retryCap]).find(([p]) => p === 'review'), ['review', 2]);
  assert.equal((await s.post('phase-budget', { phase: 'review', retries: '', maxTier: '' })).status, 200);
  assert.deepEqual(s.store.settings().phaseBudgets?.review ?? {}, {});
});

test('the Explain box answers what models explain prints', async (t) => {
  const s = await setup({ plan: ['gemini', 'codex:heavy'] });
  t.after(s.stop);
  assert.deepEqual(await s.read('/api/models-explain?request=Plan%20the%20move'), await s.terminal('models', 'explain', 'Plan the move'));
});
