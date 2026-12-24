import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { chooseAccount, findAccounts, providerOf } from '../src/core/agentops/accounts.ts';
import { addAccount, connectedAccounts, foundSignIns, noAccountYet } from '../src/core/agentpane/connect.ts';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import type { Account } from '../src/core/capacity/accounts.ts';
import { pickAccount } from '../src/core/capacity/planner.ts';

const H = 3_600_000;
const NOW = Date.UTC(2026, 10, 27, 12);
const installed = (...names: string[]) => async (c: string): Promise<boolean> => names.includes(c);

const acct = (id: string, over: Partial<Account> = {}): Account => ({ id, provider: 'claude', label: id, auth: 'cli-login', configDir: `/cfg/${id}`, priority: 5, enabled: true, ...over });

function userHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'crew-home-'));
  const folder = (name: string, file?: string): void => {
    mkdirSync(join(home, name), { recursive: true });
    if (file) writeFileSync(join(home, name, file), '{}');
  };
  folder('.claude', '.claude.json');
  folder('.claude-work', '.claude.json');
  folder('.claude-mem'); // a tool's own folder: no sign-in file, so not an account
  folder('.codex-side', 'auth.json');
  return home;
}

test('only installed commands are found, with their own sign-in and other sign-in folders', async () => {
  const home = userHome();
  const found = await findAccounts({ env: {}, existing: [], folders: true, home, has: installed('claude', 'codex') });
  assert.deepEqual(found.map((a) => [a.id, a.auth]), [['claude', 'cli-default'], ['claude-work', 'cli-login'], ['codex', 'cli-default'], ['codex-side', 'cli-login']]);
  assert.equal(found[0]?.configDir, undefined, 'the own sign-in sets no folder');
  assert.deepEqual(await findAccounts({ env: {}, existing: found, folders: true, home, has: installed('claude', 'codex') }), [], 'nothing is added twice');
  const mine = await findAccounts({ env: {}, existing: [acct('main', { configDir: join(home, '.claude') })], folders: false, home, has: installed('claude') });
  assert.deepEqual(mine, [], 'a registered folder that is the own sign-in is not added again');
});

test('a second Gemini sign-in folder is discovered from the files Gemini CLI writes', async () => {
  const home = mkdtempSync(join(tmpdir(), 'crew-home-'));
  const folder = (name: string, file: string): void => { mkdirSync(join(home, name, dirname(file)), { recursive: true }); writeFileSync(join(home, name, file), '{}'); };
  // Gemini CLI reads GEMINI_CLI_HOME as a home and keeps its sign-in under `.gemini/` in it.
  folder('.gemini-work', join('.gemini', 'oauth_creds.json'));
  folder('.gemini-side', join('.gemini', 'google_accounts.json'));
  folder('.gemini-empty', join('.gemini', 'settings.json')); // written without a sign-in: not an account
  const found = await findAccounts({ env: {}, existing: [], folders: true, home, has: installed('gemini') });
  assert.deepEqual(found.map((a) => [a.id, a.auth]), [['gemini', 'cli-default'], ['gemini-side', 'cli-login'], ['gemini-work', 'cli-login']]);
});

test('a sign-in found on the computer is offered and never used until it is chosen, and removing it leaves its files alone', async () => {
  const store = new AgentOpsStore(mkdtempSync(join(tmpdir(), 'crew-ops-')));
  const home = mkdtempSync(join(tmpdir(), 'crew-home-'));
  const file = join(home, '.claude', '.credentials.json');
  mkdirSync(join(home, '.claude'));
  writeFileSync(file, '{}');
  const where = { store, home, env: {}, has: installed('claude', 'codex') };
  assert.deepEqual(connectedAccounts(store), [], 'nothing is used by itself');
  assert.deepEqual(await foundSignIns(where), ['claude'], 'only what is installed and signed in is offered');
  assert.match(await noAccountYet(where), /Signed in on this computer: Claude\. To use one: onecrew account add claude --here/);

  const added = addAccount('claude', undefined, store, true);
  assert.deepEqual([added.id, added.auth, added.configDir], ['claude', 'cli-default', undefined]);
  assert.deepEqual(connectedAccounts(store), [{ id: 'claude', provider: 'claude', own: true }]);
  assert.equal(addAccount('claude', undefined, store, true).id, 'claude', 'choosing it again adds nothing');
  assert.equal(store.accounts().length, 1);
  assert.deepEqual(await foundSignIns(where), [], 'a chosen one is not offered again');

  const out: string[] = [];
  const io = { out: (t: string) => out.push(t), err: (t: string) => out.push(t), store, now: () => NOW, has: installed('claude'), userHome: home };
  assert.equal(await runAgentOps(['account', 'default', 'claude'], false, io), 0);
  assert.equal(store.settings().defaultAccount, 'claude');
  assert.equal(await runAgentOps(['account', 'remove', 'claude'], false, io), 0);
  assert.deepEqual(connectedAccounts(store), []);
  assert.equal(store.settings().defaultAccount, undefined);
  assert.ok(existsSync(file), "the program's own sign-in is untouched");
  assert.equal(await runAgentOps(['dispatch', 'do it'], false, io).catch((e: Error) => { out.push(e.message); return 2; }), 2, 'work does not start on an account nobody chose');
  assert.match(out.at(-1)!, /no coding agent account is chosen yet/);
  assert.equal(await runAgentOps(['account', 'add', 'claude', '--here'], false, io), 0);
  assert.equal(store.accounts()[0]?.auth, 'cli-default');
});

test('the account with room runs the tool; a key is used only when no sign-in has room', () => {
  const store = new AgentOpsStore(mkdtempSync(join(tmpdir(), 'crew-ops-')));
  store.saveAccounts([acct('a', { priority: 1 }), acct('b'), acct('k', { auth: 'api-key', configDir: undefined, secretRef: 'MY_KEY', priority: 0 })]);
  const record = (id: string, used: number, hours: number): void => { store.recordCapacity(id, { rate_limits: { five_hour: { used_percentage: used, resets_at: Math.round((NOW + hours * H) / 1000) } } }, NOW); };
  const env = { MY_KEY: 'v', PATH: '/bin' };
  record('a', 100, 3);
  const second = chooseAccount(store, 'claude', 'auto', env, NOW);
  assert.ok(second.ok && second.account?.id === 'b' && second.env.CLAUDE_CONFIG_DIR === '/cfg/b', 'the key is not first, whatever its priority');
  assert.match(second.ok ? (second.note ?? '') : '', /Account: b/);
  record('b', 100, 2);
  const keyed = chooseAccount(store, 'claude', 'auto', env, NOW);
  assert.ok(keyed.ok && keyed.account?.id === 'k' && keyed.env.ANTHROPIC_API_KEY === 'v');
  assert.match(keyed.ok ? (keyed.note ?? '') : '', /billed per use/);
  const spent = chooseAccount(store, 'claude', 'auto', { PATH: '/bin' }, NOW);
  assert.ok(!spent.ok, 'without the key, everything is at its limit; no exhausted account is handed back as ok');
  if (!spent.ok) assert.match(spent.problem, /Every claude account is at its limit\. The first one resets at/);
  store.saveAccounts([...store.accounts(), acct('x', { provider: 'codex' })]);
  const other = chooseAccount(store, 'claude', 'auto', { PATH: '/bin' }, NOW);
  assert.ok(!other.ok);
  if (!other.ok) assert.match(other.problem, /codex has room: onecrew agent start codex/);
});

test('a named account must exist and fit the tool; none and unknown tools leave the shell as it is', () => {
  const store = new AgentOpsStore(mkdtempSync(join(tmpdir(), 'crew-ops-')));
  store.saveAccounts([acct('a'), acct('x', { provider: 'codex' })]);
  const env = { PATH: '/bin' };
  assert.deepEqual(chooseAccount(store, 'claude', 'none', env), { ok: true, env });
  assert.deepEqual(chooseAccount(store, 'aider', 'auto', env), { ok: true, env });
  assert.match((chooseAccount(store, 'claude', 'x', env) as { problem: string }).problem, /codex account/);
  assert.match((chooseAccount(store, 'claude', 'nope', env) as { problem: string }).problem, /not registered/);
  assert.equal(providerOf('codex-acp'), 'codex');
  const one = chooseAccount(store, 'codex-acp', 'auto', env);
  assert.ok(one.ok && one.env.CODEX_HOME === '/cfg/x');
});

test('a reason is given when only a key can run', () => {
  const pick = pickAccount([{ account: acct('k', { auth: 'api-key', configDir: undefined, secretRef: 'K' }) }], NOW);
  assert.match(pick.action === 'run' ? pick.reason : '', /billed per use/);
});

test('discover, add without a folder, and the same-provider note', async () => {
  const store = new AgentOpsStore(join(mkdtempSync(join(tmpdir(), 'crew-ops-')), 'ops'));
  const out: string[] = [];
  const io = { out: (t: string) => out.push(t), err: (t: string) => out.push(t), store, now: () => NOW, has: installed('claude'), userHome: userHome() };
  assert.equal(await runAgentOps(['account', 'discover'], false, io), 0);
  assert.deepEqual(store.accounts().map((a) => a.id), ['claude', 'claude-work']);
  assert.match(out.join('\n'), /current terms/);
  assert.equal(await runAgentOps(['account', 'add', 'spare', '--provider', 'claude'], false, io), 0);
  assert.equal(store.accounts().find((a) => a.id === 'spare')?.configDir, join(store.home, 'logins', 'spare'));
  const saved = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR; // never touch the real settings of whoever runs the tests
  try {
    assert.equal(await runAgentOps(['capacity', 'install-statusline', 'claude'], false, io), 0);
    assert.match(readFileSync(join(io.userHome, '.claude', 'settings.json'), 'utf8'), /onecrew capacity record claude/);
  } finally {
    if (saved !== undefined) process.env.CLAUDE_CONFIG_DIR = saved;
  }
});
