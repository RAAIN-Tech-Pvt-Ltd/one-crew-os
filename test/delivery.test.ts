import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { realSeams, runAgentJob, type AgentSeams } from '../src/core/schedule/agent-job.ts';
import { scheduleCommand } from '../src/core/schedule/cli.ts';
import { validate, type Job } from '../src/core/schedule/schedule.ts';

const git = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

/** A repository with a real remote, so a push goes somewhere. */
function repo() {
  const home = mkdtempSync(join(tmpdir(), 'deliver-'));
  const remote = join(home, 'remote.git');
  const root = join(home, 'repo');
  git(home, 'init', '-q', '--bare', remote);
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, protectedPaths: [{ glob: '.env', why: 'secrets', instead: 'use .env.example' }] }));
  writeFileSync(join(root, 'a.txt'), 'one\n');
  git(root, 'init', '-q', '-b', 'dev'); git(root, 'config', 'user.email', 't@e.test'); git(root, 'config', 'user.name', 'T');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'start'); git(root, 'push', '-q', 'origin', 'dev');
  return { home, remote, root, done: () => rmSync(home, { recursive: true, force: true }) };
}
const job: Job = { id: 'tidy', check: 'agent', agent: 'claude', prompt: 'tidy a.txt', at: 'daily 02:00', budgetUsd: 2, mode: 'push', target: 'dev' };
const deps = (r: { root: string; home: string }) => ({ root: r.root, onecrew: [], store: null, home: r.home, now: () => Date.UTC(2026, 11, 6, 2, 0) });
const seams = (over: Partial<AgentSeams> & { write?: string; checkOk?: boolean } = {}): AgentSeams => ({
  ...realSeams,
  finding: async () => ({ found: true, text: '', task: 'tidy a.txt' }),
  agent: async (_p, dir) => { writeFileSync(join(dir, 'a.txt'), over.write ?? 'two\n'); return { code: 0, costUsd: 0.2, account: 'a' }; },
  checks: async () => over.checkOk ?? true,
  proposal: () => ({ url: 'https://example.test/pr/1' }),
  ...over,
});
const remoteLog = (r: { remote: string }, branch: string): string => git(r.remote, 'log', '--format=%s%n%b', branch);

test('push mode sends the change straight to the target branch with a change record, and keeps nothing local', async () => {
  const r = repo();
  try {
    const out = await runAgentJob(job, deps(r), seams());
    assert.equal(out.outcome, 'found');
    assert.match(out.tail.join('\n'), /pushed to dev/);
    assert.equal(git(r.remote, 'show', 'dev:a.txt'), 'two');
    assert.match(remoteLog(r, 'dev'), /Scheduled tidy: its own instruction/);
    const records = git(r.remote, 'ls-tree', '--name-only', 'dev', '.changes/').split('\n');
    assert.equal(records.length, 1);
    const text = git(r.remote, 'show', `dev:${records[0]}`);
    assert.match(text, /# 2026-12-06: Scheduled job tidy/);
    assert.match(text, /The job worked from its own instruction/);
    assert.match(text, /\| `a\.txt` \| changed by the job \|/);
    assert.match(text, /Checks: passed/);
    assert.match((out.summary ?? []).join('\n'), /Delivered: pushed to dev/);
    assert.match((out.summary ?? []).join('\n'), /Change record: \.changes\//);
    assert.equal(git(r.root, 'worktree', 'list').split('\n').length, 1);
    assert.equal(git(r.root, 'branch', '--list', 'onecrew/*'), '');
  } finally { r.done(); }
});

test('push mode can target any branch, creating it, and branch mode pushes the job branch without a pull request', async () => {
  const r = repo();
  try {
    await runAgentJob({ ...job, target: 'release/next' }, deps(r), seams());
    assert.equal(git(r.remote, 'show', 'release/next:a.txt'), 'two');
    const b = await runAgentJob({ ...job, id: 'side', mode: 'branch' }, deps(r), seams());
    assert.match(b.tail.join('\n'), /pushed as branch onecrew\/side-/);
    assert.match(git(r.remote, 'branch', '--list', 'onecrew/side-*'), /onecrew\/side-/);
    assert.match(git(r.root, 'branch', '--list', 'onecrew/*'), /onecrew\/side-/, 'the job branch is kept, as for a pull request');
  } finally { r.done(); }
});

test('when the target moved, the change is put on top of it once; a conflict is reported and nothing is forced', async () => {
  const r = repo();
  try {
    // Someone else pushes to dev while the job works.
    const other = join(r.home, 'other');
    git(r.home, 'clone', '-q', '-b', 'dev', r.remote, other);
    git(other, 'config', 'user.email', 'o@e.test'); git(other, 'config', 'user.name', 'O');
    const moved = seams({ agent: async (_p, dir) => { writeFileSync(join(other, 'b.txt'), 'new\n'); git(other, 'add', '-A'); git(other, 'commit', '-q', '-m', 'someone else'); git(other, 'push', '-q', 'origin', 'dev'); writeFileSync(join(dir, 'a.txt'), 'two\n'); return { code: 0 }; } });
    const ok = await runAgentJob(job, deps(r), moved);
    assert.equal(ok.outcome, 'found');
    assert.equal(git(r.remote, 'show', 'dev:b.txt'), 'new', 'their commit is still there');
    assert.equal(git(r.remote, 'show', 'dev:a.txt'), 'two');

    const clash = seams({ agent: async (_p, dir) => { git(other, 'pull', '-q', '--rebase', 'origin', 'dev'); writeFileSync(join(other, 'a.txt'), 'theirs\n'); git(other, 'add', '-A'); git(other, 'commit', '-q', '-m', 'conflicting'); git(other, 'push', '-q', 'origin', 'dev'); writeFileSync(join(dir, 'a.txt'), 'mine\n'); return { code: 0 }; } });
    const bad = await runAgentJob(job, deps(r), clash);
    assert.equal(bad.outcome, 'failed');
    assert.match(bad.tail.join('\n'), /could not put the change on top of dev/);
    assert.equal(git(r.remote, 'show', 'dev:a.txt'), 'theirs', 'the other side is untouched');
  } finally { r.done(); }
});

test('failing checks stop a delivery; unchecked skips the checks and the hooks and says so everywhere', async () => {
  const r = repo();
  try {
    const hook = join(r.root, '.git', 'hooks', 'pre-push');
    writeFileSync(hook, '#!/bin/sh\necho "blocked by hook" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const blocked = await runAgentJob(job, deps(r), seams({ checkOk: false }));
    assert.equal(blocked.outcome, 'failed');
    assert.match(blocked.tail.join('\n'), /repository checks still fail/);
    assert.equal(git(r.remote, 'show', 'dev:a.txt'), 'one', 'nothing was delivered');

    const hooked = await runAgentJob(job, deps(r), seams());
    assert.equal(hooked.outcome, 'failed', 'a git hook still stops a checked job');
    assert.match(hooked.tail.join('\n'), /could not push to dev/);

    const out = await runAgentJob({ ...job, unchecked: true }, deps(r), seams({ checkOk: false }));
    assert.equal(out.outcome, 'found');
    assert.equal(git(r.remote, 'show', 'dev:a.txt'), 'two');
    const summary = (out.summary ?? []).join('\n');
    assert.match(summary, /Checks: SKIPPED by the job's own setting \(unchecked\)/);
    const record = git(r.remote, 'show', `dev:${git(r.remote, 'ls-tree', '--name-only', 'dev', '.changes/')}`);
    assert.match(record, /The job skipped the repository checks and the commit and push hooks/);
  } finally { r.done(); }
});

test('what no setting skips: a secret in the change, a protected file, the file limit', async () => {
  const r = repo();
  try {
    const key = 'sk-ant-api03-' + 'B'.repeat(40);
    const secret = await runAgentJob({ ...job, unchecked: true }, deps(r), seams({ write: `token = ${key}\n` }));
    assert.equal(secret.outcome, 'failed');
    assert.match(secret.tail.join('\n'), /looks like it holds a secret/);
    assert.doesNotMatch(secret.tail.join('\n') + (secret.summary ?? []).join('\n'), /sk-ant-api03-B/, 'the secret is not repeated');
    assert.equal(git(r.remote, 'show', 'dev:a.txt'), 'one');

    const protectedWrite = await runAgentJob({ ...job, unchecked: true }, deps(r), seams({ agent: async (_p, dir) => { writeFileSync(join(dir, '.env'), 'X=1\n'); return { code: 0 }; } }));
    assert.match(protectedWrite.tail.join('\n'), /protected files: \.env/);
    const many = await runAgentJob({ ...job, unchecked: true, maxFiles: 1 }, deps(r), seams({ agent: async (_p, dir) => { writeFileSync(join(dir, 'x'), '1'); writeFileSync(join(dir, 'y'), '2'); return { code: 0 }; } }));
    assert.match(many.tail.join('\n'), /the limit is 1/);
  } finally { r.done(); }
});

test('validation and flags: push needs a target, a target needs push, and add takes the delivery flags', async () => {
  const ok = (j: Partial<Job>) => validate({ version: 1, jobs: [{ ...job, ...j }] });
  assert.equal(ok({}).ok, true);
  assert.equal(ok({ target: undefined }).ok, false);
  assert.equal(ok({ target: 'a b' }).ok, false);
  assert.equal(ok({ target: '../x' }).ok, false);
  assert.equal(ok({ mode: 'propose' }).ok, false, 'a target belongs to push only');
  assert.equal(ok({ mode: 'branch', target: undefined }).ok, true);
  const r = repo();
  try {
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), onecrew: [], home: r.home };
    assert.equal(await scheduleCommand(['add', 'p', '--agent', 'claude', '--prompt', 'x', '--budget', '2', '--at', 'daily 02:00', '--mode', 'push', '--target', 'main', '--unchecked'], r.root, io), 0);
    const saved = JSON.parse(readFileSync(join(r.root, '.onecrew', 'schedule.json'), 'utf8')) as { jobs: Job[] };
    assert.deepEqual([saved.jobs[0]!.mode, saved.jobs[0]!.target, saved.jobs[0]!.unchecked], ['push', 'main', true]);
    out.length = 0;
    assert.equal(await scheduleCommand(['add', 'q', '--agent', 'claude', '--prompt', 'x', '--budget', '2', '--at', 'daily 02:00', '--mode', 'push'], r.root, io), 2);
    assert.match(out.join(' '), /mode push needs "target"/);
    assert.ok(readdirSync(r.root).length > 0);
  } finally { r.done(); }
});
