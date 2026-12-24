// Every paid account at its limit: the work moves to a free model the trust filter allows, and says so (#82).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseOpencodeResult, type Spawner } from '../src/core/agentops/providers.ts';
import { runTask, type Deps } from '../src/core/agentops/runner.ts';
import { scratchCopy } from '../src/core/agentops/scratch.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import type { Account } from '../src/core/capacity/accounts.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';

const account = (id: string, provider: Account['provider']): Account => ({ id, provider, label: id, auth: 'cli-login', configDir: `/cfg/${id}`, priority: 1, enabled: true });

const events = (text: string): string => [
  { type: 'step_start', sessionID: 's1' },
  { type: 'text', sessionID: 's1', part: { text } },
  { type: 'step_finish', sessionID: 's1', part: { tokens: { input: 7, output: 3 }, cost: 0 } },
].map((e) => JSON.stringify(e)).join('\n');

function setup(trusted: string[], free: (model: string) => { code: number; stdout: string; stderr: string } = () => ({ code: 0, stdout: events('did it'), stderr: '' })) {
  const home = mkdtempSync(join(tmpdir(), 'crew-fall-'));
  const store = new AgentOpsStore(join(home, 'ops'));
  store.saveAccounts([account('main', 'claude'), account('open', 'opencode')]);
  store.saveSettings({ ...store.settings(), freeModels: { filter: 'eu-us', trusted: trusted.map((model) => ({ provider: 'opencode', model, hosting: 'eu' as const, source: 'https://example.test/m', reviewed: '2026-12-01' })) } });
  const calls: string[] = [];
  const spawner: Spawner = async (cmd, args) => {
    calls.push(`${cmd} ${args.join(' ')}`);
    if (cmd === 'claude') return { code: 1, stdout: '', stderr: 'Claude AI usage limit reached|4102444800' };
    if (args[0] === 'models') return { code: 0, stdout: 'opencode/one-free\nopencode/two-free\nopencode/paid-model\n', stderr: '' };
    return free(args[args.indexOf('--model') + 1]!);
  };
  const deps: Deps = { store, ledger: new LedgerStore(store.ledgerRoot(), 'box'), spawner, facts: async () => ({ branch: 'b', worktree: home, changedFiles: [] }) };
  return { deps, calls, home };
}

test('a limit on the last paid account moves the work to a trusted free model, labelled as a fallback', async () => {
  const { deps, calls, home } = setup(['opencode/two-free']);
  const out = await runTask(deps, { prompt: 'do the thing', cwd: home });
  assert.equal(out.status, 'done');
  assert.ok(out.status === 'done');
  assert.deepEqual([out.account, out.model, out.fallback, out.text], ['open', 'opencode/two-free', 'free', 'did it']);
  assert.match(out.decisions.join('\n'), /fallback: .*free model opencode\/two-free \(hosted in the EU\)/);
  assert.ok(!calls.some((c) => c.includes('one-free') || c.includes('paid-model')), 'an untrusted or paid model is never used');
});

test('with nothing trusted the work waits for the reset as before, and says why no free model was used', async () => {
  const { deps, calls, home } = setup([]);
  const out = await runTask(deps, { prompt: 'do the thing', cwd: home });
  assert.equal(out.status, 'queued');
  assert.match(out.decisions.join('\n'), /no free fallback: 2 free model\(s\) are not on your trusted list/);
  assert.ok(!calls.some((c) => c.startsWith('opencode run')));
});

test('a free model that stops hands over to the next, and the last one stopping ends the run', async () => {
  const limit = { code: 1, stdout: '', stderr: '429 rate limit exceeded' };
  const first = setup(['opencode/one-free', 'opencode/two-free'], (m) => (m === 'opencode/one-free' ? limit : { code: 0, stdout: events('second'), stderr: '' }));
  const ok = await runTask(first.deps, { prompt: 'p', cwd: first.home });
  assert.ok(ok.status === 'done' && ok.model === 'opencode/two-free');
  const none = setup(['opencode/one-free'], () => limit);
  const out = await runTask(none.deps, { prompt: 'p', cwd: none.home });
  assert.equal(out.status, 'failed');
});

test('work restricted by provider arguments is not moved to a model that cannot keep the restriction', async () => {
  const { deps, calls, home } = setup(['opencode/two-free']);
  const out = await runTask(deps, { prompt: 'p', cwd: home, argsFor: () => [] });
  assert.equal(out.status, 'not-queued');
  assert.ok(!calls.some((c) => c.startsWith('opencode')));
});

test('a free model named by hand still has to pass the filter', async () => {
  const { deps, home } = setup(['opencode/two-free']);
  const out = await runTask(deps, { prompt: 'p', cwd: home, account: 'open', model: 'opencode/one-free' });
  assert.ok(out.status === 'failed');
  assert.match(out.reason, /not on the trusted list/);
});

test('OpenCode events give the text, the tokens and an error', () => {
  assert.deepEqual(parseOpencodeResult(events('hi')), { text: 'hi', sessionId: 's1', isError: false, usage: { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } });
  assert.equal(parseOpencodeResult('{"type":"error","error":{"name":"x"}}').isError, true);
  assert.equal(parseOpencodeResult('plain words').text, 'plain words');
});

// A step that only reads may go on on a free model, in a throwaway copy of the project (#82).
function gitProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-copy-'));
  const g = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  g('init', '--quiet');
  g('config', 'user.email', 'a@example.test');
  g('config', 'user.name', 'A');
  writeFileSync(join(dir, 'kept.txt'), 'committed\n');
  writeFileSync(join(dir, '.gitignore'), 'ignored.txt\n');
  mkdirSync(join(dir, 'sub'));
  writeFileSync(join(dir, 'sub', 'deep.txt'), 'deep\n');
  g('config', 'core.autocrlf', 'false');
  g('add', '.');
  g('commit', '--quiet', '-m', 'first');
  writeFileSync(join(dir, 'kept.txt'), 'changed, not committed\n');
  writeFileSync(join(dir, 'new.txt'), 'untracked\n');
  writeFileSync(join(dir, 'ignored.txt'), 'ignored\n');
  return dir;
}

test('a step that only reads falls back in a copy, sees the uncommitted work, and cannot change the project', async () => {
  const project = gitProject();
  const { deps } = setup(['opencode/two-free']);
  let ranIn = '';
  let seen: string[] = [];
  const inner = deps.spawner!;
  deps.spawner = async (cmd, args, opts) => {
    if (cmd === 'opencode' && args[0] === 'run') {
      ranIn = opts.cwd;
      const top = join(opts.cwd, '..');
      seen = [readFileSync(join(top, 'kept.txt'), 'utf8'), readFileSync(join(top, 'new.txt'), 'utf8'), String(existsSync(join(top, 'ignored.txt'))), readFileSync(join(opts.cwd, 'deep.txt'), 'utf8')];
      writeFileSync(join(top, 'kept.txt'), 'the agent wrote this');
      rmSync(opts.cwd, { recursive: true });
    }
    return inner(cmd, args, opts);
  };
  const out = await runTask(deps, { prompt: 'review', cwd: join(project, 'sub'), argsFor: (p) => (p === 'claude' ? ['--permission-mode', 'plan'] : []), readOnly: true });
  assert.ok(out.status === 'done', JSON.stringify(out));
  assert.equal(out.fallback, 'free');
  assert.ok(ranIn && !ranIn.startsWith(project), 'the free model ran outside the project');
  assert.ok(ranIn.endsWith(join('repo', 'sub')), 'in the same folder of the copy');
  assert.deepEqual(seen, ['changed, not committed\n', 'untracked\n', 'false', 'deep\n']);
  assert.equal(readFileSync(join(project, 'kept.txt'), 'utf8'), 'changed, not committed\n');
  assert.ok(existsSync(join(project, 'sub', 'deep.txt')));
  assert.ok(!existsSync(join(ranIn, '..', '..')), 'the copy is removed when the run ends');
  assert.match(out.decisions.join('\n'), /in a throwaway copy of the project/);
});

test('a step that edits still waits for the reset, and a read-only step on a paid account runs in the project', async () => {
  const project = gitProject();
  const edits = setup(['opencode/two-free']);
  const waited = await runTask(edits.deps, { prompt: 'p', cwd: project, argsFor: () => [] });
  assert.equal(waited.status, 'not-queued');
  assert.ok(!edits.calls.some((c) => c.startsWith('opencode run')));

  const home = mkdtempSync(join(tmpdir(), 'crew-paid-'));
  const store = new AgentOpsStore(join(home, 'ops'));
  store.saveAccounts([account('main', 'claude')]);
  let where = '';
  const spawner: Spawner = async (_cmd, _args, opts) => { where = opts.cwd; return { code: 0, stdout: JSON.stringify({ result: 'ok', session_id: 's' }), stderr: '' }; };
  const out = await runTask({ store, ledger: new LedgerStore(store.ledgerRoot(), 'box'), spawner }, { prompt: 'p', cwd: project, readOnly: true, argsFor: () => ['--permission-mode', 'plan'] });
  assert.equal(out.status, 'done');
  assert.equal(where, project);
});

test('a folder outside git is copied without node_modules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-plain-'));
  writeFileSync(join(dir, 'a.txt'), 'a');
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'node_modules', 'big.js'), 'x');
  const copy = scratchCopy(dir);
  try {
    assert.equal(readFileSync(join(copy.cwd, 'a.txt'), 'utf8'), 'a');
    assert.ok(!existsSync(join(copy.cwd, 'node_modules')));
  } finally { copy.remove(); }
  assert.ok(!existsSync(copy.cwd));
});
