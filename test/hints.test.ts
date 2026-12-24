import assert from 'node:assert/strict';
import { test } from 'node:test';
import { homeRows } from '../src/ui/home.ts';
import { hintsFor } from '../src/ui/hints.ts';

const run = (tail: string[], over: object = {}) => ({ name: 'repo', kind: 'service' as const, project: 'repo', state: 'exited' as const, exitCode: 1, tail, ...over });

test('a run that failed says what to type, from what it said', () => {
  const port = run(['Error: listen EADDRINUSE: address already in use 127.0.0.1:4173']);
  assert.deepEqual(hintsFor(port as never).map((h) => h.command), ['free', 'start']);
  assert.deepEqual(hintsFor(port as never, 'repo').map((h) => h.command), ['free repo', 'start repo']);
  assert.equal(hintsFor(run(["Error: Cannot find module 'x'"]) as never)[0]!.command, '!npm install');
  assert.deepEqual(hintsFor(run(['boom']) as never).map((h) => h.command), ['logs', 'rebuild']);
  assert.deepEqual(hintsFor(run([], { exitCode: 0 }) as never), [], 'a run that succeeded needs nothing');
  assert.deepEqual(hintsFor(run([], { state: 'running', exitCode: null }) as never), []);
});

test('Home offers the failed project\'s fix', () => {
  const entry = { ...run(['Error: listen EADDRINUSE: address already in use 127.0.0.1:4173']), startedAt: 1, pid: 1 };
  const rows = homeRows({ git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], projects: [{ name: 'repo', gitChanged: 0 }], entries: [entry] } as never);
  assert.deepEqual(rows.filter((r) => /fix repo/.test(r.text)).map((r) => r.text.trim()), ['fix repo:  free repo, then start repo']);
  assert.ok(rows.some((r) => /^ {2}start +run all default projects/.test(r.text)), 'the often used commands say what they do');
});
