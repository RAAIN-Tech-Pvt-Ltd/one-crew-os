import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import { buildArgs, parseClaudeResult, scrubbedEnv } from '../src/core/agentops/providers.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { runDue, runTask, warmupTick } from '../src/core/agentops/runner.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';

const H = 3_600_000;
const NOW = Date.UTC(2026, 10, 27, 12);

function setup(clockRef = { t: NOW }) {
  const home = mkdtempSync(join(tmpdir(), 'crew-ops-'));
  const store = new AgentOpsStore(join(home, 'ops'));
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (t: string) => out.push(t), err: (t: string) => err.push(t), store, now: () => clockRef.t, machine: 'testbox', localModels: async () => null };
  return { home, store, io, out, err, clock: clockRef, ledger: new LedgerStore(store.ledgerRoot(), 'testbox') };
}

const claudeOk = (session: string, cost = 0.5): string =>
  JSON.stringify({ type: 'result', is_error: false, result: 'done', session_id: session, total_cost_usd: cost, usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 10, cache_creation_input_tokens: 5 } });

async function addAccounts(io: ReturnType<typeof setup>['io'], ...ids: string[]): Promise<void> {
  for (const id of ids) assert.equal(await runAgentOps(['account', 'add', id, '--provider', 'claude', '--login', `/cfg/${id}`], false, io), 0);
}

test('accounts are added, listed, disabled and removed without storing any credential', async () => {
  const { io, out, err, store, home } = setup();
  await addAccounts(io, 'a', 'b');
  assert.equal(await runAgentOps(['account', 'add', 'a', '--provider', 'claude', '--login', '/x'], false, io), 2, 'duplicate id');
  assert.equal(await runAgentOps(['account', 'add', 'k', '--provider', 'claude', '--key-env', 'sk-abcdefghijklmnopqrstuvwxyz'], false, io), 2, 'a key pasted as a name is refused');
  assert.equal(await runAgentOps(['account', 'add', 'g', '--provider', 'other', '--login', '/g'], false, io), 2, 'no known config dir variable');
  assert.equal(await runAgentOps(['account', 'add', 'o', '--provider', 'opencode', '--login', '/o'], false, io), 0, 'opencode is as supported as its config dir variable');
  assert.ok(store.accounts().some((a) => a.id === 'o' && a.provider === 'opencode'));
  assert.equal(await runAgentOps(['account', 'list'], false, io), 0);
  // The local model server is named in the list with no account and no key, and its state is stated plainly.
  assert.match(out.join('\n'), /Local models\s*\n\s*ollama\s+not running\s+\(no account, no key; start it: ollama serve/);
  const up = { ...io, localModels: async () => ({ server: 'ollama', models: ['llama3:8b'] }) };
  out.length = 0;
  assert.equal(await runAgentOps(['account', 'list'], false, up), 0);
  assert.match(out.join('\n'), /Local models\s*\n\s*ollama\s+running: llama3:8b/);
  assert.equal(await runAgentOps(['account', 'disable', 'b'], false, io), 0);
  assert.equal(store.accounts().find((a) => a.id === 'b')?.enabled, false);
  assert.equal(await runAgentOps(['account', 'list'], false, io), 0);
  assert.ok(out.some((l) => l.startsWith('  a ')));
  assert.equal(await runAgentOps(['account', 'remove', 'b'], false, io), 0);
  assert.equal(store.accounts().length, 2, 'a, o remain after b is removed');
  assert.ok(err.some((l) => /secret|config/.test(l)));
  assert.ok(!readFileSync(join(home, 'ops', 'accounts.json'), 'utf8').includes('sk-abc'));
});

test('the status line payload records windows and the capacity view and picker read them', async () => {
  const { io, out, clock } = setup();
  await addAccounts(io, 'a', 'b');
  const payload = (used: number, resets: number) => JSON.stringify({ rate_limits: { five_hour: { used_percentage: used, resets_at: Math.round((NOW + resets * H) / 1000) } } });
  assert.equal(await runAgentOps(['capacity', 'record', 'a'], false, { ...io, stdin: () => payload(100, 3) }), 0);
  assert.equal(await runAgentOps(['capacity', 'record', 'b'], false, { ...io, stdin: () => payload(20, 2) }), 0);
  out.length = 0;
  assert.equal(await runAgentOps(['capacity', 'show'], true, io), 0);
  const view = JSON.parse(out.join('')) as { accounts: { account: string; session: string }[]; next: { action: string; accountId: string } };
  assert.deepEqual(view.accounts.map((a) => a.session), ['exhausted', 'open']);
  assert.equal(view.next.accountId, 'b');
  clock.t = NOW + 4 * H;
  out.length = 0;
  await runAgentOps(['capacity', 'show'], true, io);
  const later = JSON.parse(out.join('')) as { accounts: { session: string }[] };
  assert.equal(later.accounts[0]?.session, 'unstarted', 'a window past its reset reads as not started');
});

test('installing the status line keeps a backup and never replaces a custom one without --force', async () => {
  const { io, home } = setup();
  const cfg = join(home, 'cfg');
  await runAgentOps(['account', 'add', 'a', '--provider', 'claude', '--login', cfg], false, io);
  assert.equal(await runAgentOps(['capacity', 'install-statusline', 'a'], false, io), 0);
  const settings = JSON.parse(readFileSync(join(cfg, 'settings.json'), 'utf8')) as { statusLine: { command: string } };
  assert.equal(settings.statusLine.command, 'onecrew capacity record a');
  writeFileSync(join(cfg, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'mine' }, theme: 'dark' }));
  assert.equal(await runAgentOps(['capacity', 'install-statusline', 'a'], false, io), 2);
  assert.equal(await runAgentOps(['capacity', 'install-statusline', 'a', '--force'], false, io), 0);
  const after = JSON.parse(readFileSync(join(cfg, 'settings.json'), 'utf8')) as { theme: string };
  assert.equal(after.theme, 'dark', 'other settings are kept');
  assert.ok(existsSync(join(cfg, 'settings.json.onecrew-backup')));
});

test('route explains the model and honors an override', async () => {
  const { io, out } = setup();
  assert.equal(await runAgentOps(['route', '--kind', 'plan'], false, io), 0);
  assert.match(out[0] ?? '', /opus/);
  out.length = 0;
  await runAgentOps(['route', '--kind', 'plan', '--model', 'haiku'], true, io);
  assert.equal((JSON.parse(out.join('')) as { overridden: string }).overridden, 'run-flag');
});

test('provider commands carry the account environment and the prompt goes on stdin', () => {
  const cmd = buildArgs({ account: { id: 'a', provider: 'claude', label: 'a', auth: 'cli-login', configDir: '/c', priority: 1, enabled: true }, prompt: 'p', cwd: '/', model: 'sonnet', resume: 's1' });
  assert.deepEqual(cmd, { cmd: 'claude', args: ['-p', '--output-format', 'json', '--model', 'sonnet', '--resume', 's1'] });
  assert.equal(parseClaudeResult(claudeOk('s9', 1.25)).usage?.costUsd, 1.25);
  assert.equal(parseClaudeResult('plain text').text, 'plain text');
  assert.ok(!('ONECREW_LICENSE_TOKEN' in scrubbedEnv({ ONECREW_LICENSE_TOKEN: 'x', PATH: '/bin' })));
});

test('a limit on one account continues the same work on the next, with the packet, and records usage', async () => {
  const { io, store, ledger } = setup();
  await addAccounts(io, 'a', 'b');
  store.saveAccounts(store.accounts().map((a, i) => ({ ...a, priority: i })));
  const calls: { env: Record<string, string>; input: string; args: string[] }[] = [];
  const spawner: Spawner = async (_cmd, args, o) => {
    calls.push({ env: o.env, input: o.input, args });
    return calls.length === 1
      ? { code: 1, stdout: '', stderr: 'Claude usage limit reached. Your limit will reset at 11pm' }
      : { code: 0, stdout: claudeOk('sess-b'), stderr: '' };
  };
  const facts = async () => ({ branch: 'feat/x', worktree: '/w', changedFiles: ['src/a.ts'] });
  const outcome = await runTask({ store, ledger, spawner, now: io.now, facts }, { prompt: 'Add the parser.', cwd: '/w', itemId: 'T-1', project: 'demo', signals: { kind: 'implement', fileCount: 5 } });
  assert.equal(outcome.status, 'done');
  assert.equal(outcome.status === 'done' && outcome.account, 'b');
  assert.equal(calls[0]?.env.CLAUDE_CONFIG_DIR, resolve('/cfg/a'));
  assert.equal(calls[1]?.env.CLAUDE_CONFIG_DIR, resolve('/cfg/b'));
  assert.match(calls[1]?.input ?? '', /Continuation: T-1/);
  assert.match(calls[1]?.input ?? '', /Add the parser\./);
  assert.match(calls[1]?.input ?? '', /src\/a\.ts/);
  const { records } = await ledger.readAll();
  assert.equal(records.length, 1);
  assert.deepEqual([records[0]?.account, records[0]?.task, records[0]?.project, records[0]?.costKind, records[0]?.source], ['b', 'T-1', 'demo', 'estimated', 'run']);
});

test('when every account is at its limit the work is queued for the reset and runs once when due', async () => {
  const { io, store, ledger, clock } = setup();
  await addAccounts(io, 'a');
  const payload = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 100, resets_at: Math.round((NOW + 2 * H) / 1000) } } });
  store.recordCapacity('a', JSON.parse(payload), NOW);
  let spawns = 0;
  const spawner: Spawner = async () => { spawns++; return { code: 0, stdout: claudeOk('s1'), stderr: '' }; };
  const outcome = await runTask({ store, ledger, spawner, now: io.now }, { prompt: 'Refactor.', cwd: '/w' });
  assert.equal(outcome.status, 'queued');
  assert.equal(spawns, 0, 'nothing runs while the window is exhausted');
  assert.equal(store.queue()[0]?.at, NOW + 2 * H);

  assert.deepEqual((await runDue({ store, ledger, spawner, now: io.now })).ran, [], 'not due yet');
  assert.equal(spawns, 0);
  clock.t = NOW + 2 * H + 1000;
  const ran = await runDue({ store, ledger, spawner, now: io.now });
  assert.equal(ran.ran.length, 1);
  assert.equal(spawns, 1);
  assert.equal(store.queue()[0]?.state, 'done');
  assert.deepEqual((await runDue({ store, ledger, spawner, now: io.now })).ran, [], 'a job never runs twice');
  assert.equal(spawns, 1);
});

test('an unknown failure stops for a person and an unregistered forced account fails clearly', async () => {
  const { io, store, ledger } = setup();
  await addAccounts(io, 'a');
  const spawner: Spawner = async () => ({ code: 3, stdout: '', stderr: 'segmentation weirdness' });
  const stopped = await runTask({ store, ledger, spawner, now: io.now, facts: async () => ({ branch: 'm', worktree: '/', changedFiles: [] }) }, { prompt: 'x', cwd: '/' });
  assert.equal(stopped.status, 'failed');
  const missing = await runTask({ store, ledger, spawner, now: io.now }, { prompt: 'x', cwd: '/', account: 'nope' });
  assert.match(missing.status === 'failed' ? missing.reason : '', /not registered/);
});

test('continuations are capped', async () => {
  const { io, store, ledger } = setup();
  await addAccounts(io, 'a', 'b', 'c');
  store.saveSettings({ ...store.settings(), maxHops: 1 });
  const spawner: Spawner = async () => ({ code: 1, stdout: '', stderr: 'usage limit reached' });
  const out = await runTask({ store, ledger, spawner, now: io.now, facts: async () => ({ branch: 'm', worktree: '/', changedFiles: [] }) }, { prompt: 'x', cwd: '/' });
  assert.equal(out.status, 'failed');
  assert.match(out.status === 'failed' ? out.reason : '', /after 1 continuation/);
});

test('warm-up never starts a process by itself: the queue only runs what a person queued', async () => {
  const { io, store, ledger } = setup();
  await addAccounts(io, 'a');
  store.saveSettings({ ...store.settings(), warmup: { ...store.settings().warmup, enabled: true, termsAcknowledged: true } });
  let spawns = 0;
  const spawner: Spawner = async () => { spawns++; return { code: 0, stdout: claudeOk('s'), stderr: '' }; };
  await runDue({ store, ledger, spawner, now: () => NOW + 100 * H });
  assert.equal(spawns, 0);
});

test('usage imports a transcript, reports by task and exports a dashboard; storage syncs through a folder', async () => {
  const { io, home, out } = setup();
  const transcript = join(home, 't.jsonl');
  writeFileSync(transcript, JSON.stringify({ type: 'assistant', timestamp: '2026-11-27T10:00:00Z', sessionId: 's', requestId: 'r', message: { id: 'm', model: 'claude-sonnet', usage: { input_tokens: 10, output_tokens: 5 } } }) + '\n');
  assert.equal(await runAgentOps(['usage', 'import', 'claude', transcript, '--task', 'T-9', '--project', 'demo'], false, io), 0);
  assert.equal(await runAgentOps(['usage', 'import', 'claude', transcript, '--task', 'T-9'], false, io), 0);
  assert.match(out.join('\n'), /already present/);
  out.length = 0;
  assert.equal(await runAgentOps(['usage', 'report', '--by', 'task,model'], false, io), 0);
  assert.match(out.join('\n'), /T-9/);
  out.length = 0;
  await runAgentOps(['usage', 'report', '--by', 'task', '--bucket', 'day'], true, io);
  assert.equal((JSON.parse(out.join('')) as { rows: unknown[] }).rows.length, 1);
  const html = join(home, 'report', 'u.html');
  assert.equal(await runAgentOps(['usage', 'report', '--html', html], false, io), 0);
  assert.ok(!readFileSync(html, 'utf8').includes('<script'));
  assert.equal(await runAgentOps(['usage', 'report', '--by', 'colour'], false, io), 2);

  const drive = join(home, 'drive');
  assert.equal(await runAgentOps(['usage', 'storage', 'add', 'gdrive', 'folder', drive], false, io), 0);
  assert.equal(await runAgentOps(['usage', 'sync', 'push'], false, io), 0);
  assert.ok(existsSync(join(drive, 'usage', '2026-11')));
});

test('warm-up needs the flag, the terms and an opted-in account; it starts a window once and audits it', async () => {
  const { io, store, ledger, clock } = setup();
  await addAccounts(io, 'a', 'b');
  let spawns = 0;
  const spawner: Spawner = async () => { spawns++; return { code: 0, stdout: claudeOk('w'), stderr: '' }; };
  const deps = { store, ledger, spawner, now: io.now };
  const monday10 = new Date(2026, 10, 30, 10, 0, 0); // a Monday, local time
  clock.t = monday10.getTime();

  assert.equal((await warmupTick(deps, monday10)).started.length, 0, 'off by default');
  assert.equal(await runAgentOps(['capacity', 'warmup', 'enable', 'a'], false, io), 2, 'refused without the terms flag');
  assert.equal(spawns, 0);
  assert.equal(await runAgentOps(['capacity', 'warmup', 'enable', 'a', '--i-have-read-the-provider-terms'], false, io), 0);

  const first = await warmupTick(deps, monday10);
  assert.deepEqual(first.started, ['a']);
  assert.equal(spawns, 1, 'account b was never opted in');
  assert.equal((await warmupTick(deps, monday10)).started.length, 0, 'once per window');
  assert.equal(spawns, 1);
  assert.ok(store.auditEntries().some((e) => e.action === 'warmup' && e.account === 'a'));

  const sunday = new Date(2026, 10, 29, 10, 0, 0);
  clock.t = sunday.getTime() + 24 * 3_600_000;
  assert.match((await warmupTick(deps, sunday)).skipped['*'] ?? '', /outside/);
  const night = new Date(2026, 11, 1, 23, 0, 0);
  assert.match((await warmupTick(deps, night)).skipped['*'] ?? '', /outside/);
  assert.equal(await runAgentOps(['capacity', 'warmup', 'disable'], false, io), 0);
  clock.t = new Date(2026, 11, 2, 10, 0, 0).getTime();
  assert.equal((await warmupTick(deps, new Date(clock.t))).started.length, 0);
  assert.equal(spawns, 1);
});

test('a failed warm-up is audited, does not count as a warmed window, and is tried again', async () => {
  const { io, store, ledger, clock } = setup();
  await addAccounts(io, 'a');
  let fail = true;
  const spawner: Spawner = async () => (fail ? { code: 1, stdout: '', stderr: 'no' } : { code: 0, stdout: claudeOk('w'), stderr: '' });
  const deps = { store, ledger, spawner, now: io.now };
  const monday10 = new Date(2026, 10, 30, 10, 0, 0);
  clock.t = monday10.getTime();
  assert.equal(await runAgentOps(['capacity', 'warmup', 'enable', 'a', '--i-have-read-the-provider-terms'], false, io), 0);
  assert.deepEqual((await warmupTick(deps, monday10)).started, []);
  assert.ok(store.auditEntries().some((e) => e.action === 'warmup-failed' && e.account === 'a'));
  assert.ok(!store.auditEntries().some((e) => e.action === 'warmup' && e.account === 'a'), 'a failure is not a warmed-up window');
  fail = false;
  clock.t = monday10.getTime() + 10 * 60 * 1000;
  assert.deepEqual((await warmupTick(deps, new Date(clock.t))).started, ['a'], 'ten minutes later it tries again');
  assert.ok(store.auditEntries().some((e) => e.action === 'warmup' && e.account === 'a'));
});

test('an open window is never warmed up again', async () => {
  const { io, store, ledger, clock } = setup();
  await addAccounts(io, 'a');
  const monday10 = new Date(2026, 10, 30, 10, 0, 0);
  clock.t = monday10.getTime();
  await runAgentOps(['capacity', 'warmup', 'enable', 'a', '--i-have-read-the-provider-terms'], false, io);
  store.recordCapacity('a', { rate_limits: { five_hour: { used_percentage: 10, resets_at: Math.round((clock.t + 2 * H) / 1000) } } }, clock.t);
  let spawns = 0;
  const spawner: Spawner = async () => { spawns++; return { code: 0, stdout: claudeOk('w'), stderr: '' }; };
  const r = await warmupTick({ store, ledger, spawner, now: io.now }, monday10);
  assert.equal(spawns, 0);
  assert.match(r.skipped.a ?? '', /already open/);
});

test('a spent budget stops a dispatch before anything starts, and models.json replaces the catalog', async () => {
  const { io, store, ledger } = setup();
  await addAccounts(io, 'a');
  assert.equal(await runAgentOps(['usage', 'budget', '--day', '1', '--task', 'none'], false, io), 0);
  await ledger.append([{ id: 'x', ts: NOW, provider: 'claude', model: 'sonnet', account: 'a', task: 'T', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 1.5, costKind: 'estimated', source: 'run' }]);
  let spawns = 0;
  const spawner: Spawner = async () => { spawns++; return { code: 0, stdout: claudeOk('s'), stderr: '' }; };
  const out = await runTask({ store, ledger, spawner, now: io.now }, { prompt: 'x', cwd: '/' });
  assert.equal(out.status, 'failed');
  assert.match(out.status === 'failed' ? out.reason : '', /daily budget/);
  assert.equal(spawns, 0);
  assert.equal(await runAgentOps(['usage', 'budget', '--day', 'none'], false, io), 0);
  assert.equal((await runTask({ store, ledger, spawner, now: io.now }, { prompt: 'x', cwd: '/' })).status, 'done');

  writeFileSync(join(store.home, 'models.json'), JSON.stringify([{ provider: 'claude', model: 'only-model', tier: 'standard', relativeCost: 1, contextTokens: 100000 }]));
  assert.equal(store.catalog()[0]?.model, 'only-model');
  assert.equal(await runAgentOps(['usage', 'budget', '--day', '-3'], false, io), 2);
});

test('a packet is built from git facts and written to a file for another machine or a cloud session', async () => {
  const { io, home, out } = setup();
  const file = join(home, 'p', 'packet.md');
  assert.equal(await runAgentOps(['packet', 'Finish the parser', '--task', 'T-5', '--cwd', process.cwd(), '--out', file], false, io), 0);
  const text = readFileSync(file, 'utf8');
  assert.match(text, /Continuation: T-5/);
  assert.match(text, /Finish the parser/);
  assert.match(text, /UNTRUSTED|measured/);
  assert.ok(out.some((l) => /push the branch/.test(l)));
  assert.equal(await runAgentOps(['packet'], false, io), 2);
});

test('a failing quality gate escalates the model, feeds the failure back, and stops after two escalations', async () => {
  const { io, store, ledger } = setup();
  await addAccounts(io, 'a');
  const prompts: string[] = [];
  const models: string[] = [];
  const spawner: Spawner = async (_c, args, o) => { prompts.push(o.input); models.push(args[args.indexOf('--model') + 1] ?? ''); return { code: 0, stdout: claudeOk('s'), stderr: '' }; };
  let gateRuns = 0;
  const gate = async () => { gateRuns++; return gateRuns < 3 ? { code: 1, output: 'FAIL: 2 tests' } : { code: 0, output: 'ok' }; };
  const done = await runTask({ store, ledger, spawner, gate, now: io.now }, { prompt: 'Fix it.', cwd: '/', verify: 'npm test', signals: { kind: 'fix', fileCount: 4 } });
  assert.equal(done.status, 'done');
  assert.deepEqual(models, ['sonnet', 'opus', 'opus'], 'standard first, escalated after a failed gate');
  assert.match(prompts[1] ?? '', /exited 1/);
  assert.match(prompts[1] ?? '', /do not weaken the check/);

  const never = await runTask({ store, ledger, spawner, gate: async () => ({ code: 2, output: 'no' }), now: io.now }, { prompt: 'x', cwd: '/', verify: 'npm test' });
  assert.equal(never.status, 'failed');
  assert.match(never.status === 'failed' ? never.reason : '', /after 2 escalation/);
});

test('a session is only called resumable when its transcript is on disk', async () => {
  const { canResumeSession } = await import('../src/core/agentops/runner.ts');
  const dir = mkdtempSync(join(tmpdir(), 'crew-cfg-'));
  const acct = { id: 'a', provider: 'claude' as const, label: 'a', auth: 'cli-login' as const, configDir: dir, priority: 1, enabled: true };
  assert.equal(canResumeSession(acct, 'abc'), false);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(dir, 'projects', '-w'), { recursive: true });
  writeFileSync(join(dir, 'projects', '-w', 'abc.jsonl'), '{}\n');
  assert.equal(canResumeSession(acct, 'abc'), true);
  assert.equal(canResumeSession({ ...acct, provider: 'codex' }, 'abc'), false, 'other providers are never claimed');
});

test('telemetry events from Claude Code become usage records and the receiver stays on loopback', async () => {
  const { recordsFromOtlpLogs, startOtelReceiver } = await import('../src/core/agentops/otel.ts');
  const payload = { resourceLogs: [{ resource: { attributes: [] }, scopeLogs: [{ logRecords: [
    { timeUnixNano: String(NOW * 1e6), attributes: [
      { key: 'event.name', value: { stringValue: 'claude_code.api_request' } }, { key: 'model', value: { stringValue: 'claude-sonnet' } },
      { key: 'session.id', value: { stringValue: 's1' } }, { key: 'request_id', value: { stringValue: 'r1' } },
      { key: 'input_tokens', value: { intValue: '120' } }, { key: 'output_tokens', value: { intValue: 30 } }, { key: 'cost_usd', value: { doubleValue: 0.02 } } ] },
    { attributes: [{ key: 'event.name', value: { stringValue: 'claude_code.user_prompt' } }] },
  ] }] }] };
  const records = recordsFromOtlpLogs(payload, { project: 'demo' });
  assert.equal(records.length, 1);
  assert.deepEqual([records[0]?.inputTokens, records[0]?.outputTokens, records[0]?.costKind, records[0]?.project], [120, 30, 'estimated', 'demo']);

  const got: number[] = [];
  const server = await startOtelReceiver(0, async (r) => { got.push(r.length); });
  const addr = server.address() as { address: string; port: number };
  assert.equal(addr.address, '127.0.0.1');
  const res = await fetch(`http://127.0.0.1:${addr.port}/v1/logs`, { method: 'POST', body: JSON.stringify(payload) });
  assert.equal(res.status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${addr.port}/v1/logs`, { method: 'POST', body: 'not json' })).status, 400);
  assert.equal((await fetch(`http://127.0.0.1:${addr.port}/v1/logs`)).status, 405);
  assert.equal((await fetch(`http://127.0.0.1:${addr.port}/v1/logs`, { method: 'POST', headers: { origin: 'https://evil.test' }, body: JSON.stringify(payload) })).status, 403, 'a web page cannot report use');
  server.close();
  assert.deepEqual(got, [1]);
});

test('the provider drift check reports missing options and a missing binary, never a pass', async () => {
  const { checkProvider } = await import('../src/core/agentops/drift.ts');
  const helpOk: Spawner = async (_c, a) => (a[0] === '--version' ? { code: 0, stdout: '2.0.0\n', stderr: '' } : { code: 0, stdout: 'Usage: claude [options]\n  -p, --print\n  --output-format <f>\n  --resume [id]\n  --model <m>\n', stderr: '' });
  const ok = await checkProvider('claude', helpOk);
  assert.equal(ok.status, 'ok');
  assert.equal(ok.version, '2.0.0');
  const drifted = await checkProvider('claude', async () => ({ code: 0, stdout: 'Usage: claude\n  -p, --print\n', stderr: '' }));
  assert.equal(drifted.status, 'missing-options');
  assert.ok(drifted.missing.includes('--resume'));
  assert.equal((await checkProvider('claude', async () => ({ code: 127, stdout: '', stderr: 'spawn claude ENOENT' }))).status, 'not-installed');
  assert.equal((await checkProvider('other')).status, 'unchecked');
});

test('the dash summary, the cloud steps and the scheduler hint', async () => {
  const { io, store, out } = setup();
  const { agentSummary } = await import('../src/core/agentops/summary.ts');
  const { cloudSteps } = await import('../src/core/agentops/cloud.ts');
  assert.equal(agentSummary(store, NOW), undefined);
  await addAccounts(io, 'a');
  store.recordCapacity('a', { rate_limits: { five_hour: { used_percentage: 40, resets_at: Math.round((NOW + 2 * H) / 1000) } } }, NOW);
  assert.match(agentSummary(store, NOW) ?? '', /agents: a 40% 2h0m \| next a/);
  assert.equal(cloudSteps('claude', 'feat/x', 'h.md').supported, 'manual-steps');
  assert.equal(cloudSteps('other', 'feat/x', 'h.md').supported, 'unsupported');
  assert.ok(cloudSteps('claude', 'feat/x', 'h.md').steps[0]?.includes('you run this'));
  assert.equal(await runAgentOps(['queue', 'install-hint'], false, io), 0);
  assert.match(out.join('\n'), /crew queue tick/);
});

for (const provider of ['claude', 'codex', 'gemini'] as const) {
  test(`live drift check for ${provider} (runs only where the CLI is installed)`, async (t) => {
    const { checkProvider } = await import('../src/core/agentops/drift.ts');
    const r = await checkProvider(provider);
    if (r.status === 'not-installed') { t.skip(`${provider} is not installed here, so nothing was verified`); return; }
    if (r.status === 'unchecked') { t.skip(`${provider} did not answer --help here, so nothing was verified: ${r.message ?? ''}`); return; }
    assert.equal(r.status, 'ok', `missing: ${r.missing.join(' ')}`);
  });
}

test('a key account runs with its key, and is skipped where the key is not set', async () => {
  const { io, store, ledger } = setup();
  assert.equal(await runAgentOps(['account', 'add', 'k', '--provider', 'claude', '--key-env', 'ONECREW_TEST_KEY'], false, io), 0);
  const envs: Record<string, string>[] = [];
  const spawner: Spawner = async (_cmd, _args, o) => { envs.push(o.env); return { code: 0, stdout: claudeOk('s1'), stderr: '' }; };
  delete process.env.ONECREW_TEST_KEY;
  const without = await runTask({ store, ledger, spawner, now: io.now }, { prompt: 'p', cwd: '/w' });
  assert.equal(without.status, 'failed');
  assert.match(without.decisions.join('\n'), /ONECREW_TEST_KEY, which is not set/);
  assert.equal(envs.length, 0, 'nothing is started without the key');
  process.env.ONECREW_TEST_KEY = 'value-for-this-test';
  try {
    assert.equal((await runTask({ store, ledger, spawner, now: io.now }, { prompt: 'p', cwd: '/w' })).status, 'done');
    assert.equal(envs[0]?.ANTHROPIC_API_KEY, 'value-for-this-test');
  } finally {
    delete process.env.ONECREW_TEST_KEY;
  }
});

test('a dispatch held to one provider never moves to another, even after a limit', async () => {
  const { io, store, ledger } = setup();
  await addAccounts(io, 'a');
  assert.equal(await runAgentOps(['account', 'add', 'x', '--provider', 'codex', '--login', '/cfg/x'], false, io), 0);
  const commands: string[] = [];
  const spawner: Spawner = async (cmd) => { commands.push(cmd); return { code: 1, stdout: '', stderr: 'usage limit reached. Your limit will reset at 11pm' }; };
  const outcome = await runTask({ store, ledger, spawner, now: io.now, facts: async () => ({ branch: 'b', worktree: '/w', changedFiles: [] }) }, { prompt: 'p', cwd: '/w', provider: 'codex' });
  assert.equal(outcome.status, 'queued');
  assert.deepEqual(commands, ['codex']);
  assert.equal(store.queue()[0]?.provider, 'codex');
});
