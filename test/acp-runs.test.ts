// An ACP task is recorded as a run, so the run list and the controls reach it like any other agent session.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runTask } from '../src/core/acp/run.ts';
import { control } from '../src/core/runs/lifecycle.ts';
import { RunStore } from '../src/core/runs/store.ts';

const AGENT = join(process.cwd(), 'test', 'fixtures', 'acp-agent.mjs');
const store = () => new RunStore(mkdtempSync(join(tmpdir(), 'crew-acp-runs-')), mkdtempSync(join(tmpdir(), 'crew-acp-home-')));
const task = (mode: string, s: RunStore) => runTask({
  file: process.execPath, args: [AGENT, mode], cwd: process.cwd(), env: process.env, prompt: 'add a button',
  out: () => undefined, input: null, record: { store: s, session: 'acp:job1', provider: 'standin', account: 'none' },
});

test('an ACP task appears in the run list and ends as a finished run; a crash ends as failed', async () => {
  const s = store();
  assert.equal((await task('ok', s)).outcome, 'done');
  const [done] = s.list();
  assert.equal(done?.session, 'acp:job1');
  assert.equal(done?.state, 'COMPLETED');
  const t = store();
  assert.equal((await task('crash', t)).outcome, 'failed');
  assert.equal(t.list()[0]?.state, 'FAILED');
});

test('stop reaches a running ACP task; redirect says an ACP task has no session to carry it', async () => {
  const s = store();
  const running = task('hang', s);
  let run = s.list()[0];
  for (let i = 0; i < 50 && !run?.childPid; i++) { await new Promise((r) => setTimeout(r, 100)); run = s.list()[0]; }
  assert.ok(run?.childPid, 'the agent process is recorded, so the controls can reach it');
  const redirect = await control({ store: s, start: async () => undefined }, 'redirect', run!, 'do something else');
  assert.equal(redirect.result, 'unsupported');
  const stopped = await control({ store: s }, 'stop', run!);
  assert.equal(stopped.result, 'done');
  assert.equal(s.get(run!.id)?.state, 'CANCELLED');
  assert.notEqual((await running).outcome, 'done', 'a stopped task is never reported as done');
});
