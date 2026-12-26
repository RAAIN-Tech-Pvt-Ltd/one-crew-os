import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { readChange, review } from '../src/core/agentops/review.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { runAgentVerb } from '../src/core/agents/cli.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'onecrew-review-'));
  const git = (...a: string[]): void => { execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, stdio: 'pipe' }); };
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.js'), 'export const a = 1;\n');
  // A project inside makes this folder the workspace, so the search does not walk up through the temp folder.
  mkdirSync(join(dir, 'app'));
  writeFileSync(join(dir, 'app', 'package.json'), '{"name":"app","scripts":{"dev":"node a.js"}}');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  return dir;
}

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'onecrew-review-ops-'));
  const store = new AgentOpsStore(join(home, 'agentops'));
  const calls: { cmd: string; args: string[]; input: string }[] = [];
  const answer: Record<string, { code: number; stdout: string; stderr: string }> = {};
  const spawner: Spawner = async (cmd, args, o) => {
    calls.push({ cmd, args, input: o.input });
    return answer[cmd] ?? { code: 0, stdout: `${cmd} finds: a.js line 2`, stderr: '' };
  };
  const deps = { store, ledger: new LedgerStore(store.ledgerRoot(), 'testbox'), env: { ONECREW_HOME: home }, spawner, has: async () => true };
  return { home, deps, calls, answer };
}

test('another agent reviews the uncommitted work in its read-only mode, with the diff as data', async () => {
  const dir = repo();
  writeFileSync(join(dir, 'a.js'), 'export const a = 2;\n');
  writeFileSync(join(dir, 'new.js'), 'export const added = true;\n');
  writeFileSync(join(dir, '.env'), 'NOT_READ=1\n');
  writeFileSync(join(dir, '.env.example'), 'PLACEHOLDER=\n');
  const { deps, calls } = setup();
  const r = await review(deps, { cwd: dir, author: 'claude', focus: 'the export' });
  assert.equal(r.status, 'reviewed');
  assert.ok(r.status === 'reviewed' && r.reviewer === 'gemini' && !r.sameAsAuthor && !r.changedTree);
  assert.deepEqual(calls[0]?.args.slice(-2), ['--approval-mode', 'plan']);
  assert.match(calls[0]?.input ?? '', /<changes>[\s\S]*export const a = 2;[\s\S]*new file new\.js[\s\S]*<\/changes>/);
  assert.match(calls[0]?.input ?? '', /new file \.env: not read/);
  assert.ok(!calls[0]?.input.includes('NOT_READ'));
  assert.match(calls[0]?.input ?? '', /PLACEHOLDER=/, 'a template is reviewed like any file');
  assert.match(calls[0]?.input ?? '', /Look especially at: the export/);
});

test('an agent that is at its limit or not installed is passed over, and the author is the last resort', async () => {
  const dir = repo();
  writeFileSync(join(dir, 'a.js'), 'export const a = 3;\n');
  const { deps, answer, calls } = setup();
  answer.gemini = { code: 1, stdout: '', stderr: 'You have hit the weekly limit' };
  const r = await review({ ...deps, has: async (c) => c !== 'codex' }, { cwd: dir, author: 'claude' });
  assert.ok(r.status === 'reviewed' && r.reviewer === 'claude' && r.sameAsAuthor);
  assert.deepEqual(r.status === 'reviewed' ? r.tried : [], ['gemini: weekly-limit', 'codex: not installed']);
  assert.deepEqual(calls.at(-1)?.args.slice(-2), ['--permission-mode', 'plan']);
});

test('a secret in the changes is never sent, and a reviewer that edits files is reported', async () => {
  const dir = repo();
  const { deps, calls, home } = setup();
  writeFileSync(join(dir, 'k.js'), `const k = "AKIA${'ABCDEFGHIJKLMNOP'}";\n`);
  const leak = await review(deps, { cwd: dir, author: 'claude' });
  assert.ok(leak.status === 'failed' && /looks like a secret/.test(leak.reason));
  assert.equal(calls.length, 0);
  writeFileSync(join(dir, 'k.js'), 'const k = 1;\n');
  const out: string[] = [];
  const meddling: Spawner = async () => { writeFileSync(join(dir, 'a.js'), 'changed by the reviewer\n'); return { code: 0, stdout: 'fine', stderr: '' }; };
  const code = await runAgentVerb(['agent', 'review', '--by', 'codex'], false, dir, { out: (t) => out.push(t), env: { ONECREW_HOME: home }, reviewer: { spawner: meddling, has: async () => true } });
  assert.equal(code, 1);
  assert.match(out.join('\n'), /files changed while the reviewer ran/);
});

test('with nothing uncommitted the branch is reviewed against main, and a bad base is refused', async () => {
  const dir = repo();
  assert.equal(await readChange(dir), null);
  execFileSync('git', ['switch', '-q', '-c', 'feature'], { cwd: dir });
  writeFileSync(join(dir, 'a.js'), 'export const a = 4;\n');
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-am', 'second'], { cwd: dir });
  const change = await readChange(dir);
  assert.equal(change?.against, 'main');
  assert.match(change?.text ?? '', /export const a = 4;/);
  await assert.rejects(readChange(dir, 'nope'), /no commit/);
  await assert.rejects(readChange(dir, '--output=x'), /is not a ref/);
});
