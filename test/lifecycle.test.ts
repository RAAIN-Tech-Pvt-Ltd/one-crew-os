import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { runTurn } from '../src/core/agentpane/turn.ts';
import { RunStore } from '../src/core/runs/store.ts';
import { control } from '../src/core/runs/lifecycle.ts';
import { isAlive } from '../src/core/runs/tree.ts';

const posix = process.platform !== 'win32';
const wait = async (ok: () => boolean, ms = 8000) => { for (let t = 0; t < ms && !ok(); t += 50) await new Promise((r) => setTimeout(r, 50)); assert.ok(ok(), 'timed out'); };

/** A stand-in agent that starts a grandchild, records both pids and keeps running. */
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'life-'));
  const root = join(home, 'ws');
  mkdirSync(root);
  const pids = join(home, 'pids.json');
  const fake = join(home, 'fake.cjs');
  writeFileSync(fake, `const {spawn}=require('child_process');const g=spawn(process.execPath,['-e','setTimeout(()=>{},120000)'],{stdio:'ignore'});require('fs').writeFileSync(${JSON.stringify(pids)},JSON.stringify({child:process.pid,grand:g.pid}));process.stdin.resume();setTimeout(()=>{},120000)`);
  const command = join(home, process.platform === 'win32' ? 'fake.cmd' : 'fake.sh');
  writeFileSync(command, process.platform === 'win32' ? `@node "${fake}"\r\n` : `#!/bin/sh\nexec node "${fake}"\n`, { mode: 0o755 });
  const panes = new PaneStore(root, home);
  const s = panes.create('claude', '');
  panes.put(s.id, 'work');
  const env = { ...process.env, ONECREW_AGENT_CLAUDE_COMMAND: command, ONECREW_HOME: home };
  const runs = new RunStore(root, home);
  const turn = runTurn(root, s.id, () => undefined, env, panes);
  const read = (): { child: number; grand: number } => JSON.parse(readFileSync(pids, 'utf8'));
  // The fake agent writes its pid file in one go, but a busy machine can show it empty for a moment: up means readable.
  const written = (): boolean => { try { read(); return true; } catch { return false; } };
  return { home, root, panes, s, env, runs, turn, pids: read, up: () => existsSync(pids) && written() && !!runs.list()[0]?.childPid };
}

test('pause and resume stop and continue the whole tree; stop ends it all and leaves no orphan', { skip: !posix }, async () => {
  const f = fixture();
  try {
    await wait(f.up);
    const run = f.runs.list()[0]!;
    const { grand } = f.pids();
    const state = (pid: number) => readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ')[0];
    assert.equal((await control({ store: f.runs, who: 'tester' }, 'pause', run)).result, 'done');
    await wait(() => state(grand) === 'T');
    assert.equal(f.runs.get(run.id)!.paused, true);
    assert.equal((await control({ store: f.runs }, 'pause', run)).result, 'refused');
    assert.equal((await control({ store: f.runs }, 'resume', run)).result, 'done');
    await wait(() => state(grand) !== 'T');
    assert.equal((await control({ store: f.runs }, 'stop', run)).result, 'done');
    assert.equal(await f.turn, 1);
    await wait(() => !isAlive(grand) && !isAlive(f.pids().child));
    assert.equal(f.runs.get(run.id)!.state, 'CANCELLED');
    assert.equal((await control({ store: f.runs }, 'stop', run)).result, 'refused');
    const log = f.runs.auditLog(run.id);
    assert.deepEqual(log.map((a) => [a.action, a.result]), [['pause', 'done'], ['pause', 'refused'], ['resume', 'done'], ['stop', 'done'], ['stop', 'refused']]);
    assert.equal(log[0]!.who, 'tester');
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test('interfere with text is unsupported and leaves the agent running; without text it interrupts', { skip: !posix }, async () => {
  const f = fixture();
  try {
    await wait(f.up);
    const run = f.runs.list()[0]!;
    const o = await control({ store: f.runs }, 'interfere', run, 'stop doing that');
    assert.equal(o.result, 'unsupported');
    assert.ok(isAlive(f.pids().child), 'still running');
    assert.equal(f.runs.get(run.id)!.state, 'UNDERSTANDING');
    assert.equal((await control({ store: f.runs }, 'interfere', run)).result, 'done');
    await f.turn;
    await wait(() => !isAlive(f.pids().child));
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test('redirect ends the run and sends the new instruction to the same session; modify marks it as a change', { skip: !posix }, async () => {
  const f = fixture();
  try {
    await wait(f.up);
    const run = f.runs.list()[0]!;
    const sent: [string, string][] = [];
    const o = await control({ store: f.runs, start: async (s, r) => { sent.push([s, r]); } }, 'redirect', run, 'use tabs');
    assert.equal(o.result, 'done');
    assert.deepEqual(sent, [[f.s.id, 'use tabs']]);
    assert.equal(f.runs.get(run.id)!.state, 'CANCELLED');
    assert.equal((await control({ store: f.runs }, 'redirect', run, 'x')).result, 'refused', 'a finished run is not redirected');
    await f.turn;
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test('without a way to start a request, redirect says unsupported and changes nothing', { skip: !posix }, async () => {
  const f = fixture();
  try {
    await wait(f.up);
    const run = f.runs.list()[0]!;
    assert.equal((await control({ store: f.runs }, 'redirect', run, 'x')).result, 'unsupported');
    assert.ok(isAlive(f.pids().child));
    await control({ store: f.runs }, 'stop', run);
    await f.turn;
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});
