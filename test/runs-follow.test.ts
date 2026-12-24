import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureStdout } from './helpers.ts';
import { FOLLOW_MS, hasLiveRun, shouldFollow } from '../src/ui/runs-follow.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-runs-follow-'));
process.env.ONECREW_AGENTS = 'none';
const { runDash } = await import('../src/ui/dash.ts');

const live = ['run-1  EXECUTING            claude   s1       2m  fix the login form'];
const ended = ['run-1  COMPLETED            claude   s1       3m  fix the login form'];

test('a runs list is followed while a run has not ended, and not once every run has', () => {
  assert.equal(hasLiveRun(live), true);
  assert.equal(hasLiveRun(['run-2  BLOCKED              codex    s2       1m  waits for an answer']), true);
  assert.equal(hasLiveRun([...ended, 'run-3  CANCELLED            codex    s3       9m  x']), false);
  assert.equal(hasLiveRun(['No agent runs yet.']), false);
  assert.equal(shouldFollow({ lines: live, running: false, at: 0 }, FOLLOW_MS), true);
  assert.equal(shouldFollow({ lines: live, running: false, at: 0 }, FOLLOW_MS - 1), false, 'not read again sooner');
  assert.equal(shouldFollow({ lines: live, running: true, at: 0 }, FOLLOW_MS), false, 'not while it is being read');
  assert.equal(shouldFollow({ lines: ended, running: false, at: 0 }, FOLLOW_MS), false);
  assert.equal(shouldFollow(undefined, FOLLOW_MS), false);
});

test('the deck reads the Agent runs section again while a run goes on, and stops when it has ended', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-runs-follow-root-'));
  const status = { root, git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], projects: [], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, version: 'test' } };
  const written: string[] = [];
  const release = captureStdout(written);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const type = async (line: string) => { for (const c of line) process.stdin.emit('keypress', c, { name: c }); process.stdin.emit('keypress', '\r', { name: 'return' }); await sleep(250); };
  let reads = 0;
  let state = live;
  try {
    const done = runDash({ root, call: async () => status, onEvent: () => () => undefined } as never, {
      run: async (c: string, out: (t: string) => void) => { if (c === 'runs') { reads++; out(state.join('\n')); } },
    } as never);
    await sleep(250);
    await type('tab work');
    await type('runs');
    const first = reads;
    assert.ok(first >= 1);
    await sleep(FOLLOW_MS * 2 + 1200);
    assert.ok(reads > first, `read again while the run goes on (${reads} reads)`);
    assert.match(written.join(''), /EXECUTING/);
    state = ended;
    await sleep(FOLLOW_MS + 1200);
    const settled = reads;
    await sleep(FOLLOW_MS * 2 + 1200);
    assert.equal(reads, settled, 'no more reads once the run has ended');
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); }
});
