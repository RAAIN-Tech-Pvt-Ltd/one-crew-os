// The tabs inside a tab are a list down the left that scrolls: the open one stays in view, and what is out of sight is
// counted.
import './own-home.ts';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runDash } from '../src/ui/dash.ts';
import { sideNav } from '../src/ui/side-nav.ts';
import { captureStdout } from './helpers.ts';

const items = Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, label: `project ${i}` }));

test('a list longer than the screen keeps its height, counts what is out of sight and follows the open item', () => {
  const start = sideNav(items, 'p0', 10, 18, 0);
  assert.equal(start.cells.length, 10);
  assert.ok(start.cells.every((c) => c.t.length === 18));
  assert.match(start.cells[0]!.t, /^▌ project 0 /);
  assert.match(start.cells[9]!.t, /↓ 31 more/);
  assert.equal(start.cells[9]!.id, undefined, 'the count opens nothing');
  const far = sideNav(items, 'p30', 10, 18, 0, true);
  assert.ok(far.cells.some((c) => c.id === 'p30'), 'the open item is brought into view');
  assert.match(far.cells[0]!.t, /↑ \d+ more/);
  assert.equal(sideNav(items, 'p0', 10, 18, 5).cells.some((c) => c.id === 'p0'), false, 'the wheel can move away from it');
  assert.ok(sideNav(items, 'p39', 10, 18, 999).cells.some((c) => c.id === 'p39'), 'it stops at the end');
  assert.equal(sideNav(items.slice(0, 2), '', 5, 18, 3).cells.length, 5, 'a short list fills the column');
});

test('in the Code place the wheel over the list scrolls it, a click opens a project and Alt+Down the next one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'side-nav-'));
  const calls: (string | undefined)[] = [];
  const status = { root, git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], projects: items.map(({ id }) => ({ name: id, dir: join(root, id), kind: 'node', gitChanged: 0, reload: false })), entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {} };
  const answer = async (method: string, params?: { project?: string }) => {
    if (method === 'status') return status;
    if (method === 'git.status') { calls.push(params?.project); return { branch: 'main', detached: false, head: 'a', upstream: null, ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], conflicted: [], operation: null, stashes: 0, clean: true }; }
    return [];
  };
  const written: string[] = [], screen: string[] = [];
  const release = captureStdout(written);
  const read = async () => {
    await new Promise((r) => setTimeout(r, 250));
    for (const m of written.splice(0).join('').matchAll(/\u001b\[(\d+);1H(.*?)(?=\u001b\[\d+;\d+H|\u001b\[\?|$)/gs)) screen[Number(m[1])] = m[2]!.replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '');
  };
  const row = (word: string) => screen.findIndex((r) => r?.includes(word));
  try {
    const done = runDash({ root, call: answer, onEvent: () => () => undefined } as never, { run: async () => undefined });
    try {
      await read();
      for (const c of 'tab git') process.stdin.emit('keypress', c, { name: c });
      process.stdin.emit('keypress', '\r', { name: 'return' });
      await read();
      assert.match(screen[row('Workspace')] ?? '', /^▌ Workspace +│ /);
      assert.equal(row('  p25 '), -1, 'far down the list, out of sight');
      const y = row('Workspace') + 3;
      for (let i = 0; i < 6; i++) process.stdin.emit('data', Buffer.from(`\u001b[<65;4;${y}M`));
      await read();
      const at = row('  p20 ');
      assert.ok(at > 0, screen.join('\n'));
      process.stdin.emit('data', Buffer.from(`\u001b[<0;4;${at}M\u001b[<0;4;${at}m`));
      await read();
      assert.equal(calls.at(-1), 'p20');
      assert.ok(row('▌ p20 ') > 0);
      process.stdin.emit('keypress', undefined, { name: 'down', meta: true });
      await read();
      assert.equal(calls.at(-1), 'p21');
    } finally {
      for (let i = 0; i < 4; i++) { process.stdin.emit('keypress', undefined, { name: 'escape' }); await read(); }
      await done;
    }
  } finally { release(); process.stdin.pause(); }
});
