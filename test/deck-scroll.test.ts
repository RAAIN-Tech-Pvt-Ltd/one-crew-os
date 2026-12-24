import './own-home.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runDash } from '../src/ui/dash.ts';
import { completePath } from '../src/ui/paths.ts';
import { captureStdout } from './helpers.ts';

// The agents signed in on the machine running the tests would add tabs of their own.
process.env.ONECREW_AGENTS = 'none';
// VS Code's terminal makes the deck ignore a Ctrl+C just after opening, which is when this test presses it.
delete process.env.TERM_PROGRAM;

const log = Array.from({ length: 5000 }, (_, i) => (i === 99 ? 'the needle' : `line ${i + 1}`));
const job = { name: 'web:sh', kind: 'job', project: 'web', state: 'running', pid: 1, childPid: 2, startedAt: 1, exitCode: null, owned: true, verified: true, muted: false, answers: [], tail: ['from the shell'] };
const status = { root: '/w', git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], projects: [{ name: 'web', dirName: 'web', dir: '/w/web', kind: 'scripts', reload: false, gitChanged: 0 }], entries: [job], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };

test('in the deck a tab scrolls, counts new lines, searches, follows again, shows its command and stops it', async () => {
  const stopped: unknown[] = [];
  let push: (e: unknown) => void = () => undefined;
  const client = { call: async (m: string, p?: unknown) => { if (m === 'logs') return log; if (m === 'stop') stopped.push(p); return m === 'status' ? status : []; }, onEvent: (f: (e: unknown) => void) => { push = f; return () => undefined; } };
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 150));
  const key = async (str: string | undefined, k: object) => { written.length = 0; process.stdin.emit('keypress', str, k); await wait(); };
  const screen = () => written.join('');
  try {
    const done = runDash(client as never, { run: async () => undefined });
    await wait();
    for (const c of 'tab web') process.stdin.emit('keypress', c, { name: c });
    process.stdin.emit('keypress', '\r', { name: 'return' });
    await new Promise((r) => setTimeout(r, 300));
    assert.match(screen(), /from the shell/);
    await key(undefined, { name: 'pageup' });
    assert.match(screen(), /web: lines \d+-\d+ of 5000/);
    assert.doesNotMatch(screen(), /\[2J/, 'scrolling stays in the panel');
    assert.match(screen(), /│ web: lines/, 'inside the panel border');
    written.length = 0;
    push({ event: 'log', name: 'web', lines: ['a', 'b'], muted: false });
    await wait();
    assert.match(screen(), /2 new line\(s\) below/);
    for (const c of 'find needle') process.stdin.emit('keypress', c, { name: c });
    await key('\r', { name: 'return' });
    assert.match(screen(), /web: lines 100-/);
    await key(undefined, { name: 'f3' });
    assert.match(screen(), /no older line holds 'needle'/);
    await key(undefined, { name: 'end' });
    assert.ok(!/of 5000/.test(screen()));
    await key(undefined, { ctrl: true, name: 'c' });
    assert.deepEqual(stopped, [{ names: ['web:sh'] }]);
    await key(undefined, { name: 'escape' });
    await key(undefined, { name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); }
});

test('a path after ! completes inside the project folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-path-'));
  mkdirSync(join(dir, 'scripts'));
  writeFileSync(join(dir, 'scripts', 'build.mjs'), '');
  assert.equal(completePath('!node scr', dir).line, '!node scripts/');
  assert.equal(completePath('!node scripts/bu', dir).line, '!node scripts/build.mjs');
  assert.deepEqual(completePath('!node nope/x', dir).hits, []);
});
