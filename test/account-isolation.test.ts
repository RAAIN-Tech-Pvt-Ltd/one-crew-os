// Several accounts of one provider run side by side without sharing a login, a secret or a file.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, statSync, existsSync , writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import { runTask } from '../src/core/agentops/runner.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';
import { envFor, type Account } from '../src/core/capacity/accounts.ts';

const acct = (id: string, over: Partial<Account> = {}): Account => ({ id, provider: 'claude', label: id, auth: 'cli-login', configDir: `/cfg/${id}`, priority: 1, enabled: true, ...over });

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p).map((f) => join(name, f)));
    else out.push(name);
  }
  return out.sort();
}

test('two Claude accounts give two different config homes to their child processes', () => {
  const base = { PATH: '/bin', HOME: '/home/u' };
  const a = envFor(acct('work'), base);
  const b = envFor(acct('home'), base);
  assert.equal(a.CLAUDE_CONFIG_DIR, '/cfg/work');
  assert.equal(b.CLAUDE_CONFIG_DIR, '/cfg/home');
  assert.notEqual(a.CLAUDE_CONFIG_DIR, b.CLAUDE_CONFIG_DIR);
});

test('the child environment carries no other provider secret or sign-in folder', () => {
  const noisy = { PATH: '/bin', OPENAI_API_KEY: 'o', CODEX_API_KEY: 'c', CODEX_HOME: '/codex', GEMINI_API_KEY: 'g', GOOGLE_API_KEY: 'gg', ANTHROPIC_API_KEY: 'a', ANTHROPIC_AUTH_TOKEN: 'at', CLAUDE_CONFIG_DIR: '/other' };
  assert.deepEqual(envFor(acct('w'), noisy), { PATH: '/bin', CLAUDE_CONFIG_DIR: '/cfg/w' });
  assert.deepEqual(envFor(acct('x', { provider: 'codex', configDir: '/cx' }), noisy), { PATH: '/bin', CODEX_HOME: '/cx' });
  const keyed = envFor(acct('k', { auth: 'api-key', configDir: undefined, secretRef: 'WORK_KEY' }), { ...noisy, WORK_KEY: 'work' });
  assert.equal(keyed.ANTHROPIC_API_KEY, 'work');
  for (const leaked of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_HOME', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) assert.ok(!(leaked in keyed), `${leaked} is removed`);
});

test('running as two accounts spawns children with different homes and no stray secrets', async () => {
  const home = mkdtempSync(join(tmpdir(), 'crew-iso-'));
  const store = new AgentOpsStore(join(home, 'ops'));
  const io = { out: () => undefined, err: () => undefined, store, now: () => Date.UTC(2026, 10, 27, 12), machine: 'box' };
  for (const id of ['a', 'b']) assert.equal(await runAgentOps(['account', 'add', id, '--provider', 'claude', '--login', `/cfg/${id}`], false, io), 0);
  store.saveAccounts(store.accounts().map((x, i) => ({ ...x, priority: i })));
  const saved = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'must-not-reach-the-child';
  const envs: Record<string, string>[] = [];
  const spawner: Spawner = async (_c, _a, o) => {
    envs.push(o.env);
    return envs.length === 1 ? { code: 1, stdout: '', stderr: 'Claude usage limit reached. Your limit will reset at 11pm' } : { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: 'ok', session_id: 's' }), stderr: '' };
  };
  try {
    const ledger = new LedgerStore(store.ledgerRoot(), 'box');
    await runTask({ store, ledger, spawner, now: io.now }, { prompt: 'x', cwd: home, signals: { kind: 'implement', fileCount: 1 } });
  } finally {
    if (saved === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved;
  }
  assert.equal(envs.length, 2);
  assert.deepEqual(envs.map((e) => e.CLAUDE_CONFIG_DIR), [resolve('/cfg/a'), resolve('/cfg/b')]);
  assert.ok(envs.every((e) => !('OPENAI_API_KEY' in e)), 'an unrelated provider key never reaches a child');
});

test('adding accounts writes no credential file and does not create or touch the provider folder', async () => {
  const home = mkdtempSync(join(tmpdir(), 'crew-iso-'));
  const store = new AgentOpsStore(join(home, 'ops'));
  const io = { out: () => undefined, err: () => undefined, store, now: () => 1, machine: 'box' };
  const login = join(home, 'claude-work');
  assert.equal(await runAgentOps(['account', 'add', 'work', '--provider', 'claude', '--login', login], false, io), 0);
  assert.equal(await runAgentOps(['account', 'add', 'k', '--provider', 'claude', '--key-env', 'WORK_KEY'], false, io), 0);
  const written = files(home);
  assert.deepEqual(written.map((p) => p.split(/[\\/]/).join('/')), ['ops/accounts.json'], 'one settings file, nothing else');
  assert.ok(!existsSync(login), 'the provider folder is left for the provider CLI to create at login');
  const text = readFileSync(join(home, 'ops', 'accounts.json'), 'utf8');
  assert.ok(!/token|password|sk-|BEGIN/i.test(text), 'the file holds names, not secrets');
});

test('account list names a provider that has no model in the catalog', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'crew-cat-')), 'ops');
  const said: string[] = [];
  const io = { out: (t: string) => { said.push(t); }, err: () => undefined, store: new AgentOpsStore(dir), now: () => Date.UTC(2026, 11, 6), machine: 'box' };
  assert.equal(await runAgentOps(['account', 'add', 'c', '--provider', 'codex', '--login', '/cfg/c'], false, io), 0);
  writeFileSync(join(dir, 'models.json'), JSON.stringify([{ provider: 'claude', model: 'haiku', tier: 'light', relativeCost: 1, contextTokens: 200000 }]));
  said.length = 0;
  assert.equal(await runAgentOps(['account', 'list'], false, io), 0);
  assert.match(said.join('\n'), /no model in the catalog for codex/);
});
