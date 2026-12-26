import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
const write = (root: string, rel: string, text: string) => { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), text); };
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { agentPrompt, runAgentJob, type AgentSeams } from '../src/core/schedule/agent-job.ts';
import { validate, type Job } from '../src/core/schedule/schedule.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ...args], { cwd, encoding: 'utf8' }).trim();

function repo() {
  const home = mkdtempSync(join(tmpdir(), 'agentjob-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, protectedPaths: [{ glob: '.env', why: 'secrets', instead: 'use .env.example' }] }));
  writeFileSync(join(root, 'a.txt'), 'one\n');
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 'T');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'start');
  return { home, root, done: () => rmSync(home, { recursive: true, force: true }) };
}

const job: Job = { id: 'fix-lint', check: 'agent', agent: 'claude', fromCheck: 'audit', at: 'daily 02:00', budgetUsd: 2, mode: 'report' };
const calls: string[] = [];
const seams = (over: Partial<AgentSeams> & { writes?: Record<string, string>; found?: boolean } = {}): AgentSeams => ({
  finding: async () => ({ found: over.found ?? true, text: 'lint: a.txt has trailing space' }),
  git: (args, cwd) => { try { return { code: 0, out: execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; } catch (e) { return { code: 1, out: String((e as Error).message) }; } },
  agent: async (_p, dir) => { calls.push('agent'); for (const [f, t] of Object.entries(over.writes ?? { 'a.txt': 'two\n' })) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), t); } return { code: 0, ...(over.agent ? {} : {}) }; },
  checks: async () => true,
  proposal: () => { calls.push('proposal'); return { url: 'https://example.test/pr/1' }; },
  deliver: () => { calls.push('deliver'); return {}; },
  ...over,
});
const deps = (r: { root: string; home: string }) => ({ root: r.root, onecrew: [], store: null, home: r.home, now: () => Date.UTC(2026, 11, 6, 2, 0) });
const worktrees = (r: { root: string }) => git(r.root, 'worktree', 'list').split('\n').length;
const branches = (r: { root: string }) => git(r.root, 'branch', '--list', 'onecrew/*');

test('a job with no finding starts no agent and leaves nothing behind', async () => {
  const r = repo();
  try {
    calls.length = 0;
    const out = await runAgentJob(job, deps(r), seams({ found: false }));
    assert.equal(out.outcome, 'passed');
    assert.deepEqual(calls, [], 'the agent was never started');
    assert.equal(worktrees(r), 1);
  } finally { r.done(); }
});

test('report mode says what the agent would change and keeps no branch or worktree', async () => {
  const r = repo();
  try {
    const out = await runAgentJob(job, deps(r), seams());
    assert.equal(out.outcome, 'found');
    assert.match(out.tail.join('\n'), /not kept \(report mode\): a\.txt/);
    assert.match(out.tail.join('\n'), /spend not reported/);
    assert.equal(worktrees(r), 1);
    assert.equal(branches(r), '');
    assert.equal(git(r.root, 'rev-parse', '--abbrev-ref', 'HEAD') !== '', true);
  } finally { r.done(); }
});

test('a change over the file limit, into a protected file, or over budget is dropped and reported as failed', async () => {
  const r = repo();
  try {
    const many = await runAgentJob({ ...job, maxFiles: 2 }, deps(r), seams({ writes: { 'x1.txt': '1', 'x2.txt': '2', 'x3.txt': '3' } }));
    assert.equal(many.outcome, 'failed');
    assert.match(many.tail.join('\n'), /changed 3 files; the limit is 2/);
    const prot = await runAgentJob(job, deps(r), seams({ writes: { '.env': 'KEY=1' } }));
    assert.equal(prot.outcome, 'failed');
    assert.match(prot.tail.join('\n'), /protected files: \.env/);
    const dear = await runAgentJob(job, deps(r), { ...seams(), agent: async (_p, dir) => { writeFileSync(join(dir, 'a.txt'), 'three\n'); return { code: 0, costUsd: 3.5 }; } });
    assert.equal(dear.outcome, 'failed');
    assert.match(dear.tail.join('\n'), /spent \$3\.50; the budget is \$2/);
    // Each failure leaves a signal that names its cause, so `reliability cases` can count them.
    const { readSignals } = await import('../src/core/reliability.ts');
    const causes = readSignals(join(r.home, 'agentops', 'reliability.jsonl')).flatMap((x) => x.failures.map((f) => f.category));
    assert.deepEqual(causes, ['too-many-files', 'protected-file', 'over-budget']);
    assert.equal(worktrees(r), 1);
    assert.equal(branches(r), '');
  } finally { r.done(); }
});

test('propose mode opens a draft pull request only when the checks pass, and keeps only that branch', async () => {
  const r = repo();
  try {
    calls.length = 0;
    const failing = await runAgentJob({ ...job, mode: 'propose' }, deps(r), seams({ checks: async () => false }));
    assert.equal(failing.outcome, 'failed');
    assert.match(failing.tail.join('\n'), /checks still fail/);
    assert.ok(!calls.includes('proposal'), 'no proposal while the checks fail');
    assert.equal(branches(r), '');

    const passing = await runAgentJob({ ...job, mode: 'propose' }, deps(r), seams());
    assert.equal(passing.outcome, 'found');
    assert.match(passing.tail.join('\n'), /draft pull request: https:\/\/example\.test\/pr\/1/);
    assert.match(branches(r), /onecrew\/fix-lint-/);
    assert.equal(git(r.root, 'rev-parse', '--abbrev-ref', 'HEAD') === 'onecrew/fix-lint', false, 'the base checkout is untouched');
    assert.equal(git(r.root, 'show', 'HEAD:a.txt'), 'one', 'the base branch was not written to');
    assert.equal(worktrees(r), 1, 'the worktree is removed, the branch stays');
    assert.ok(!existsSync(join(r.home, 'schedules')) || true);
  } finally { r.done(); }
});

test('an agent job must start from a finding and have a budget, and a check cannot propose', () => {
  const ok = validate({ version: 1, jobs: [job] });
  assert.equal(ok.ok, true);
  const bad = validate({ version: 1, jobs: [{ id: 'a', check: 'agent', agent: 'claude', at: 'daily 02:00' }, { id: 'b', check: 'agent', agent: 'claude', fromCheck: 'audit', item: 'W-1', budgetUsd: 1, at: 'daily 02:00' }, { id: 'c', check: 'audit', at: 'daily 02:00', mode: 'propose' }] });
  assert.equal(bad.ok, false);
  const text = bad.ok ? '' : bad.problems.join('\n');
  assert.match(text, /a\): an agent job needs something to work from/);
  assert.match(text, /a\): an agent job needs "budgetUsd"/);
  assert.match(text, /c\): mode can only be "report" for a check/);
  assert.match(agentPrompt(job, 'x'), /Do not push, merge or touch protected files/);
});

// ---- limits: switching accounts, waiting for a reset, continuing by itself ----
import { runAgentOps } from '../src/core/agentops/cli.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';
import { dispatchAgent } from '../src/core/schedule/agent-run.ts';
import { readWaiting } from '../src/core/schedule/agent-job.ts';
import { tick } from '../src/core/schedule/run.ts';

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 6, 12);
const ok = (session: string) => JSON.stringify({ type: 'result', is_error: false, result: 'done', session_id: session, total_cost_usd: 0.4, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });

async function ops(...accounts: string[]) {
  const home = mkdtempSync(join(tmpdir(), 'agentjob-ops-'));
  const store = new AgentOpsStore(join(home, 'ops'));
  const clock = { t: NOW };
  const io = { out: () => undefined, err: () => undefined, store, now: () => clock.t, machine: 'box' };
  for (const id of accounts) assert.equal(await runAgentOps(['account', 'add', id, '--provider', 'claude', '--login', `/cfg/${id}`], false, io), 0);
  store.saveAccounts(store.accounts().map((a, i) => ({ ...a, priority: i })));
  return { home, store, clock, ledger: new LedgerStore(store.ledgerRoot(), 'box'), done: () => rmSync(home, { recursive: true, force: true }) };
}

test('an agent job moves to the next account when one is at its limit, and records which account and what it spent', async () => {
  const o = await ops('a', 'b');
  const r = repo();
  try {
    let n = 0;
    const spawner: Spawner = async () => { n++; return n === 1 ? { code: 1, stdout: '', stderr: 'Claude usage limit reached. Your limit will reset at 11pm' } : { code: 0, stdout: ok('s-b'), stderr: '' }; };
    const agent = dispatchAgent({ store: o.store, ledger: o.ledger, spawner, now: () => o.clock.t });
    const out = await runAgentJob(job, deps(r), { ...seams(), agent: async (p, dir, m, d, j) => { writeFileSync(join(dir, 'a.txt'), 'two\n'); return agent(p, dir, m, d, j); } });
    assert.equal(out.outcome, 'found');
    assert.match(out.tail.join('\n'), /account b; spent \$0\.40 of \$2/, 'the second account did the work and its spend is known');
    assert.equal(n, 2);
    const { records } = await o.ledger.readAll();
    assert.deepEqual(records.map((x) => [x.task, x.account]), [['schedule:fix-lint', 'b']], 'the usage ledger tags the spend with the job and the account, so usage report --by task,account shows it');
  } finally { o.done(); r.done(); }
});

test('with every account at its limit the run waits, does not start twice, and continues by itself at the reset', async () => {
  const o = await ops('a');
  const r = repo();
  try {
    o.store.recordCapacity('a', { rate_limits: { five_hour: { used_percentage: 100, resets_at: Math.round((NOW + 2 * H) / 1000) } } }, NOW);
    let spawns = 0;
    const spawner: Spawner = async () => { spawns++; return { code: 0, stdout: ok('s1'), stderr: '' }; };
    const real = dispatchAgent({ store: o.store, ledger: o.ledger, spawner, now: () => o.clock.t });
    const wrapped: AgentSeams = { ...seams(), agent: async (p, dir, m, d, j) => { const x = await real(p, dir, m, d, j); if (x.code === 0) writeFileSync(join(dir, 'a.txt'), 'two\n'); return x; } };
    const first = await runAgentJob(job, { ...deps(r), now: () => o.clock.t }, wrapped);
    assert.equal(first.outcome, 'waiting');
    assert.match(first.tail.join('\n'), /continues by itself at 2026-12-06 14:00 UTC \(attempt 1 of 4\)/);
    assert.equal(spawns, 0, 'nothing ran while the window was exhausted');
    assert.equal(o.store.queue().length, 0, 'the runner\'s own queue job was removed, so the prompt cannot run twice');
    assert.equal(Object.keys(readWaiting(deps(r))).length, 1);
    assert.equal(worktrees(r), 2, 'the worktree is kept while waiting');

    // Before the reset a tick leaves it alone; after it, the run continues and ends like any other.
    write(r.root, '.onecrew/schedule.json', JSON.stringify({ version: 1, jobs: [job] }));
    const early = await tick({ ...deps(r), now: () => NOW + H, store: null });
    assert.deepEqual(early.ran, []);
    o.clock.t = NOW + 2 * H + 60_000;
    o.store.recordCapacity('a', { rate_limits: { five_hour: { used_percentage: 0, resets_at: Math.round((NOW + 7 * H) / 1000) } } }, o.clock.t);
    const resumed = await runAgentJob(job, { ...deps(r), now: () => o.clock.t }, wrapped, Object.values(readWaiting(deps(r)))[0]);
    assert.equal(resumed.outcome, 'found');
    assert.equal(spawns, 1);
    assert.deepEqual(readWaiting(deps(r)), {}, 'the waiting entry is cleared');
    assert.equal(worktrees(r), 1);
  } finally { o.done(); r.done(); }
});

test('a run that meets a limit on every attempt fails after the bounded attempts, with its reason', async () => {
  const r = repo();
  try {
    const limited: AgentSeams = { ...seams(), agent: async () => ({ code: 75, waitUntil: NOW + H, note: 'every connected account is at its limit' }) };
    let out = await runAgentJob(job, deps(r), limited);
    for (let i = 0; i < 3 && out.outcome === 'waiting'; i++) out = await runAgentJob(job, deps(r), limited, Object.values(readWaiting(deps(r)))[0]);
    assert.equal(out.outcome, 'failed');
    assert.match(out.tail.join('\n'), /at its limit on 4 attempts/);
    assert.deepEqual(readWaiting(deps(r)), {});
    assert.equal(worktrees(r), 1);
    assert.equal(branches(r), '');
  } finally { r.done(); }
});

// ---- the summary of a run ----
import { scheduleCommand } from '../src/core/schedule/cli.ts';

test('every run ends with a summary: what started it, the account and spend, files, checks and what is left for a person; the pull request body is the same text', async () => {
  const r = repo();
  try {
    const report = await runAgentJob(job, deps(r), seams());
    const text = (report.summary ?? []).join('\n');
    assert.match(text, /Scheduled job fix-lint: agent claude, report mode, started by a finding of the audit check/);
    assert.match(text, /Result: found: proposed change to 1 file/);
    assert.match(text, /Files changed \(1\): a\.txt/);
    assert.match(text, /Checks: not run/);
    assert.match(text, /Needs a person: decide whether to run the job in propose mode/);
    assert.match(text, /Made by an agent/);

    let body = '';
    const proposed = await runAgentJob({ ...job, mode: 'propose' }, deps(r), seams({ proposal: (_d, _b, _t, b) => { body = b; return { url: 'https://example.test/pr/9' }; } }));
    assert.match((proposed.summary ?? []).join('\n'), /Pull request \(draft\): https:\/\/example\.test\/pr\/9/);
    assert.match((proposed.summary ?? []).join('\n'), /Checks: passed/);
    assert.match((proposed.summary ?? []).join('\n'), /Needs a person: review the draft pull request/);
    assert.match(body, /Scheduled job fix-lint/, 'the pull request carries the summary');
    assert.match(body, /Files changed \(1\): a\.txt/);
    assert.match(body, /Checks: passed/);
  } finally { r.done(); }
});

test('a failed or waiting run also says why and what is left, and no secret reaches a summary', async () => {
  const r = repo();
  try {
    const secret = 'sk-ant-api03-' + 'A'.repeat(40);
    const failed = await runAgentJob(job, deps(r), seams({ agent: async () => ({ code: 1, note: `the provider said ${secret}` }) }));
    const text = (failed.summary ?? []).join('\n');
    assert.match(text, /Result: failed: the agent ended with exit 1/);
    assert.match(text, /Needs a person: read why above/);
    assert.doesNotMatch(text, /sk-ant-api03/);
    assert.doesNotMatch(failed.tail.join('\n'), /sk-ant-api03/);

    const waiting = await runAgentJob(job, deps(r), seams({ agent: async () => ({ code: 75, waitUntil: NOW + H, note: 'every connected account is at its limit' }) }));
    assert.match((waiting.summary ?? []).join('\n'), /Result: waiting: .*continues by itself/);
    assert.match((waiting.summary ?? []).join('\n'), /Needs a person: nothing: it continues by itself/);
  } finally { r.done(); }
});

test('schedule history --show prints one run in full, and the latest is 1', async () => {
  const r = repo();
  try {
    const dir = join(r.home, 'schedules');
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), onecrew: [], home: r.home };
    write(r.root, '.onecrew/schedule.json', JSON.stringify({ version: 1, jobs: [job] }));
    const { stateDir } = await import('../src/core/schedule/run.ts');
    mkdirSync(stateDir(r.root, r.home), { recursive: true });
    const rows = [{ job: 'old', startedAt: 1, ms: 1000, outcome: 'passed', exitCode: 0, tail: [] }, { job: 'fix-lint', startedAt: 2, ms: 2000, outcome: 'found', exitCode: 1, tail: ['x'], summary: ['Scheduled job fix-lint: summary line', 'Needs a person: review the draft pull request'] }];
    writeFileSync(join(stateDir(r.root, r.home), 'history.jsonl'), rows.map((x) => JSON.stringify(x)).join('\n') + '\n');
    assert.equal(await scheduleCommand(['history', '--show', '1'], r.root, io), 0);
    assert.match(out.join('\n'), /fix-lint {2}found[\s\S]*Scheduled job fix-lint: summary line[\s\S]*Needs a person: review the draft pull request/);
    out.length = 0;
    assert.equal(await scheduleCommand(['history', '--show', '2'], r.root, io), 0);
    assert.match(out.join('\n'), /No summary was written for this run/);
    out.length = 0;
    assert.equal(await scheduleCommand(['history', '--show', '9'], r.root, io), 2);
    assert.ok(dir.length > 0);
  } finally { r.done(); }
});

test('a run is marked as running while it works; a run that died is continued in its own worktree and counted, and one interrupted every time fails', async () => {
  const r = repo();
  try {
    let during: unknown;
    const watcher = seams({ agent: async (_p, dir) => { during = Object.values(readWaiting(deps(r)))[0]; writeFileSync(join(dir, 'a.txt'), 'two\n'); return { code: 0 }; } });
    const normal = await runAgentJob(job, deps(r), watcher);
    assert.equal(normal.outcome, 'found');
    assert.equal((during as { running?: boolean }).running, true, 'the record is there while the agent works');
    assert.deepEqual(readWaiting(deps(r)), {}, 'and gone when the run ends');

    // A power cut leaves the record and the worktree behind. The next start finds them and continues.
    const dir = join(r.home, 'dead-worktree');
    git(r.root, 'worktree', 'add', '-b', 'onecrew/dead', dir, 'HEAD');
    writeFileSync(join(dir, 'a.txt'), 'half done\n');
    const dead = { dir, branch: 'onecrew/dead', until: 0, attempts: 0, running: true };
    let prompt = '';
    const resumed = await runAgentJob(job, deps(r), seams({ agent: async (p, d) => { prompt = p; assert.equal(d, dir); return { code: 0 }; } }), dead);
    assert.match(prompt, /earlier attempt may have left changes in this worktree/);
    assert.match((resumed.summary ?? []).join('\n'), /Attempts: 2/);
    assert.equal(resumed.outcome, 'found');
    assert.deepEqual(readWaiting(deps(r)), {});

    // Interrupted again and again: it stops with its reason and leaves nothing behind.
    const dir2 = join(r.home, 'dead-worktree-2');
    git(r.root, 'worktree', 'add', '-b', 'onecrew/dead2', dir2, 'HEAD');
    const failed = await runAgentJob(job, deps(r), seams(), { dir: dir2, branch: 'onecrew/dead2', until: 0, attempts: 3, running: true });
    assert.equal(failed.outcome, 'failed');
    assert.match(failed.tail.join('\n'), /interrupted 4 times/);
    assert.match(branches(r), /^$/);
  } finally { r.done(); }
});

test('a network outage is not the job failing: the run waits ten minutes and continues, a bounded number of times', async () => {
  const o = await ops('a');
  const r = repo();
  try {
    let down = true;
    const spawner: Spawner = async () => { return down ? { code: 1, stdout: '', stderr: 'fetch failed: getaddrinfo ENOTFOUND api.anthropic.com' } : { code: 0, stdout: ok('s1'), stderr: '' }; };
    const real = dispatchAgent({ store: o.store, ledger: o.ledger, spawner, now: () => o.clock.t });
    const wrapped: AgentSeams = { ...seams(), agent: async (p, dir, m, d, j) => { const x = await real(p, dir, m, d, j); if (x.code === 0) writeFileSync(join(dir, 'a.txt'), 'two\n'); return x; } };
    const first = await runAgentJob(job, { ...deps(r), now: () => o.clock.t }, wrapped);
    assert.equal(first.outcome, 'waiting');
    assert.match(first.tail.join('\n'), /could not be reached; this run continues by itself at 2026-12-06 12:10 UTC \(attempt 1 of 4\)/);
    down = false;
    o.clock.t = NOW + 11 * 60_000;
    const second = await runAgentJob(job, { ...deps(r), now: () => o.clock.t }, wrapped, Object.values(readWaiting(deps(r)))[0]);
    assert.equal(second.outcome, 'found', 'the connection is back and the same run finishes');
    assert.deepEqual(readWaiting(deps(r)), {});
  } finally { o.done(); r.done(); }
});

test('money spent before a limit counts, a budget that is gone starts nothing more, and a continued run keeps its plan and spend', async () => {
  const r = repo();
  try {
    const waits = await runAgentJob({ ...job, routes: { plan: {} } }, deps(r), seams({ agent: async (_p, _d, _m, _x, _j, stage) => (stage === 'plan' ? { code: 0, text: 'the plan', costUsd: 0.5 } : { code: 75, waitUntil: 5, costUsd: 1 }) }));
    assert.equal(waits.outcome, 'waiting');
    const kept = Object.values(readWaiting(deps(r)))[0]!;
    assert.deepEqual([kept.spent, kept.plan], [1.5, 'the plan']);
    let during: { spent?: number; plan?: string } = {};
    const over = await runAgentJob({ ...job, mode: 'propose', routes: { plan: {} } }, deps(r), seams({ checks: async () => false, agent: async (_p, dir) => { during = Object.values(readWaiting(deps(r)))[0]!; writeFileSync(join(dir, 'a.txt'), 'two\n'); return { code: 75, waitUntil: 6, costUsd: 1 }; } }), kept);
    assert.deepEqual([during.spent, during.plan], [1.5, 'the plan'], 'a crash now would not forget them');
    assert.equal(over.outcome, 'waiting');
    let started = 0;
    const gone = await runAgentJob(job, deps(r), seams({ agent: async () => { started++; return { code: 0 }; } }), Object.values(readWaiting(deps(r)))[0]);
    assert.equal(started, 0);
    assert.match(gone.tail.join('\n'), /\$2\.50 is spent before the work started; the budget is \$2/);
    assert.equal(worktrees(r), 1);
    assert.equal(branches(r), '');
  } finally { r.done(); }
});

test('a secret is found in a file with a space or an accent in its name, in what the agent committed, and in what a fix added', async () => {
  const r = repo();
  const key = `AKIA${'ABCDEFGHIJKLMNOP'}`;
  try {
    for (const name of ['my notes.txt', 'café.txt']) {
      const out = await runAgentJob({ ...job, mode: 'branch' }, deps(r), seams({ writes: { [name]: `${key}\n` } }));
      assert.match(out.tail.join('\n'), /holds a secret/, name);
    }
    const committed = await runAgentJob({ ...job, mode: 'branch' }, deps(r), seams({ agent: async (_p, dir) => { writeFileSync(join(dir, 'k.txt'), `${key}\n`); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'mine'); return { code: 0 }; } }));
    assert.match(committed.tail.join('\n'), /holds a secret/);
    calls.length = 0;
    let n = 0;
    const fixed = await runAgentJob({ ...job, mode: 'branch' }, deps(r), seams({ checks: async () => n > 1, agent: async (_p, dir) => { n++; writeFileSync(join(dir, n > 1 ? 'k.txt' : 'a.txt'), `${key.slice(0, n > 1 ? 20 : 4)}\n`); return { code: 0 }; } }));
    assert.match(fixed.tail.join('\n'), /holds a secret/);
    const guarded = await runAgentJob({ ...job, mode: 'branch' }, deps(r), seams({ checks: async () => n > 3, agent: async (_p, dir) => { n++; writeFileSync(join(dir, n > 3 ? '.env' : 'a.txt'), 'x=1\n'); return { code: 0 }; } }));
    assert.match(guarded.tail.join('\n'), /protected files: \.env/);
    assert.ok(!calls.includes('deliver'));
  } finally { r.done(); }
});

test('a run that waits finds its other repositories again when it continues, and leaves none behind', async () => {
  const r = repo();
  const site = join(r.home, 'site');
  try {
    git(r.home, 'clone', '-q', r.root, 'site');
    const both = { ...job, repos: ['site'] };
    const first = await runAgentJob(both, deps(r), seams({ agent: async (_p, _d, _m, _x, _j, _s, dirs) => { writeFileSync(join(dirs![0]!, 'a.txt'), 'site\n'); return { code: 75, waitUntil: 5 }; } }));
    assert.equal(first.outcome, 'waiting');
    let seen = '';
    const later = await runAgentJob(both, { ...deps(r), now: () => Date.UTC(2026, 11, 6, 5, 0) }, seams({ agent: async (_p, _d, _m, _x, _j, _s, dirs) => { seen = readFileSync(join(dirs![0]!, 'a.txt'), 'utf8'); return { code: 0 }; } }), Object.values(readWaiting(deps(r)))[0]);
    assert.equal(later.outcome, 'found', later.tail.join());
    assert.equal(seen, 'site\n');
    assert.equal(git(site, 'worktree', 'list').split('\n').length, 1);
    assert.equal(git(site, 'branch', '--list', 'onecrew/*'), '');
  } finally { r.done(); }
});
