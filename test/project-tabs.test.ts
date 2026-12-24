// Each started project has a tab, in the order they were started, kept after it stops; the tab gives its output the screen.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureStdout } from './helpers.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-project-tabs-'));
process.env.ONECREW_AGENTS = 'none';
const { runDash } = await import('../src/ui/dash.ts');

const entry = (name: string, state: 'running' | 'exited', startedAt: number) => ({
  name, kind: 'service', project: name, state, pid: 1, startedAt, exitCode: state === 'exited' ? 0 : null, note: null, muted: false, answers: [],
  tail: Array.from({ length: 100 }, (_, i) => `${name} line ${i + 1}`),
});
const project = (name: string) => ({ name, kind: 'scripts', dir: `/w/${name}`, gitChanged: 0, reload: false });

test('two started projects have tabs that stay after one stops, a tab fills 40 rows, and the overview lists them all', async () => {
  const status = {
    root: '/w', git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' },
    projects: [project('api'), project('web'), project('idle')],
    // web was started first, and has stopped.
    entries: [entry('api', 'running', Date.now()), entry('web', 'exited', Date.now() - 60_000)],
  };
  const rows = Object.getOwnPropertyDescriptor(process.stdout, 'rows');
  const columns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
  Object.defineProperty(process.stdout, 'rows', { value: 40, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true });
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 300));
  const type = async (line: string) => { written.length = 0; for (const c of line) process.stdin.emit('keypress', c, { name: c }); process.stdin.emit('keypress', '\r', { name: 'return' }); await wait(); };
  const screen = () => written.join('').replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '\n');
  try {
    const done = runDash({ root: '/w', call: async (m: string) => (m === 'status' ? status : m === 'describe' ? { tasks: [], hasChoices: false, hasLinks: false } : []), onEvent: () => () => undefined } as never, { run: async () => undefined });
    await wait();
    assert.match(screen(), /Projects ● 1/, 'the running one is counted on the Projects tab');
    status.entries[1]!.exitCode = 1;
    written.length = 0;
    await new Promise((r) => setTimeout(r, 1500));
    assert.match(screen(), /Projects ● 1 ✗ 1/, 'a failed project does not hide the running one');
    status.entries[1]!.exitCode = 0;
    await type('tab projects');
    for (const name of ['api', 'web', 'idle']) assert.match(screen(), new RegExp(name), `the overview lists ${name}`);
    await type('tab api');
    assert.match(screen(), /● web[^\n]*● api|○ web[^\n]*● api/, 'both tabs, the one started first on the left');
    assert.ok(!/[●○] idle/.test(screen()), 'a project never started has no tab');
    const shown = new Set([...screen().matchAll(/api line (\d+)/g)].map((m) => m[1])).size;
    assert.ok(shown >= 20, `the output has most of the 40 rows, not ${shown}`);
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally {
    release();
    process.stdin.pause();
    for (const [key, was] of [['rows', rows], ['columns', columns]] as const) { if (was) Object.defineProperty(process.stdout, key, was); else delete (process.stdout as unknown as Record<string, unknown>)[key]; }
  }
});
