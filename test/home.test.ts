import './own-home.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failureReason } from '../src/core/daemon/reason.ts';
import { execute } from '../src/ui/commands.ts';
import { runDash } from '../src/ui/dash.ts';
import { newScope } from '../src/ui/scope.ts';
import { captureStdout } from './helpers.ts';

// The agents signed in on the machine running the tests would add tabs of their own.
process.env.ONECREW_AGENTS = 'none';

const project = (name: string) => ({ name, dirName: name, dir: `/w/${name}`, kind: 'scripts', reload: false, gitChanged: 0 });
const failed = { name: 'repo', kind: 'service', project: 'repo', state: 'exited', pid: 1, startedAt: 1, exitCode: 1, answers: [], tail: ['Node.js v24'], note: 'port 4173 is already in use by another program' };
const status = { root: '/w', git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], projects: [project('repo'), project('web'), project('java')], entries: [failed], defaultProjects: ['repo'], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };

test('Home sums up the workspace, tabs follow commands, and start on a tab starts that project', async () => {
  const started: string[] = [];
  const client = { call: async (m: string, p?: { project?: string }) => { if (m === 'start') started.push(p!.project!); return m === 'status' ? status : []; }, onEvent: () => () => undefined };
  const scope = newScope();
  const io = {
    run: async (line: string, out: (t: string) => void) => { await execute(line, { client: client as never, out, interactive: true, json: false, ask: null, scope }); },
    onFocus: (p: string | null) => { scope.active = p; },
    active: () => scope.active,
  };
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 200));
  const type = async (line: string) => { written.length = 0; for (const c of line) process.stdin.emit('keypress', c, { name: c }); process.stdin.emit('keypress', '\r', { name: 'return' }); await wait(); };
  try {
    const done = runDash(client as never, io);
    await wait();
    const first = written.join('');
    assert.match(first, /OneCrew OS/);
    assert.match(first, /repo: w/);
    assert.match(first, /projects: 3|projects 3/);
    assert.match(first, /1 failed/);
    assert.match(first, /port 4173 is already in use/);
    assert.match(first, /\[ ?Inbox ?\]/);
    assert.ok(!/\[ java/.test(first), 'a stopped project has no tab');
    await type('use web');
    assert.match(written.join(''), /\[ ?Projects[\s\S]*\┌─ web /);
    await type('start');
    assert.deepEqual(started, ['web']);
    await type('tab repo');
    assert.match(written.join(''), /\┌─ repo /);
    await type('start');
    assert.deepEqual(started, ['web', 'repo']);
    await type('home');
    assert.match(written.join(''), /\[ ?Inbox ?\]/);
    assert.equal(scope.active, null);
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); }
});

test('a taken port is named as the reason, and nothing else is guessed', () => {
  assert.match(failureReason(['x', 'Error: listen EADDRINUSE: address already in use 127.0.0.1:4173'])!, /port 4173 is already in use/);
  assert.equal(failureReason(['Error: boom', 'Node.js v24.15.0']), undefined);
});

import { homeRows, trySuggestions } from '../src/ui/home.ts';

const proj = (name: string) => ({ name, dirName: name, dir: `/w/${name}`, kind: 'scripts', reload: false, gitChanged: 0 });
const entry = (name: string, state: string, exitCode?: number) => ({ name, kind: 'project', state, exitCode, tail: [], startedAt: 0 });
const st = (projects: string[], entries: unknown[], total = 0) => ({ root: '/w', git: { branch: 'main', ahead: 0, behind: 0, total }, repos: [], projects: projects.map(proj), entries }) as never;

test('what to try changes with the state: empty, failed, stopped and running', () => {
  assert.deepEqual(trySuggestions(st([], [])).map((x) => x[0]), ['setup']);
  assert.deepEqual(trySuggestions(st(['api'], [entry('api', 'exited', 1)]), [{ provider: 'claude' }]).map((x) => x[0]), ['logs api']);
  assert.deepEqual(trySuggestions(st(['api'], []), [{ provider: 'claude' }]).map((x) => x[0]), ['start']);
  assert.deepEqual(trySuggestions(st(['api'], [entry('api', 'running')], 2), [{ provider: 'claude' }]).map((x) => x[0]), ['status', 'git status']);
  assert.deepEqual(trySuggestions(st(['api'], [])).map((x) => x[0]), ['start', 'setup'], 'no agent connected');
});

test('Home draws an empty and a configured workspace, with one list of what to try', () => {
  const empty = homeRows(st([], []), []).map((r) => r.text).join('\n');
  assert.match(empty, /Try next\n {2}COMMAND +WHAT IT DOES[^\n]*\n {2}setup +choose your projects[\s\S]*quit/);
  assert.doesNotMatch(empty, /Often used/);
  const busy = homeRows(st(['api'], [entry('api', 'running')]), [{ id: 'c', provider: 'claude' }]).map((r) => r.text).join('\n');
  assert.match(busy, /Try next\n {2}COMMAND[^\n]*\n {2}status[\s\S]*quit/);
});
