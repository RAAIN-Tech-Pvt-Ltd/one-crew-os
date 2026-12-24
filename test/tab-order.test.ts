// Tabs are moved by drag or `tab move`; Home and Overview stay, and the order is there the next time.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureStdout } from './helpers.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-tab-order-'));
process.env.ONECREW_AGENTS = 'none';
const { runDash } = await import('../src/ui/dash.ts');
const { arrange, moved, readOrder } = await import('../src/ui/tab-order.ts');

test('locked tabs keep their places, and a move keeps the places of tabs not on show', () => {
  const same = (x: string) => x;
  assert.deepEqual(arrange(['', 'a', 'b', 'c', '+add'], same, ['+add', 'c', ''], (id) => !id || id === '+add'), ['', 'c', 'a', 'b', '+add']);
  assert.deepEqual(moved(['a', 'c'], 'c', 'first', ['a', 'hidden', 'c']), ['c', 'hidden', 'a']);
  assert.equal(moved(['a', 'c'], 'a', 'left'), null);
  assert.equal(moved(['a', 'c'], 'gone', 'first'), null);
});

test('a drag and a command move the Work screens, the areas and Overview do not move, and reset undoes it', async () => {
  const status = {
    root: '/w', git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' },
    projects: [], entries: [],
  };
  const columns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
  const rows = Object.getOwnPropertyDescriptor(process.stdout, 'rows');
  Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 40, configurable: true });
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 300));
  const key = (c: string, k: object = { name: c }) => process.stdin.emit('keypress', c, k);
  const type = async (line: string) => { for (const c of line) key(c); key('\r', { name: 'return' }); await wait(); };
  /** The screen as it is now, row by row, from a full repaint. */
  const screen = async (): Promise<string[]> => {
    written.length = 0;
    key('', { name: 'l', ctrl: true });
    await wait();
    return written.join('').split(/\u001b\[\d+;1H/).map((r) => r.replace(/\u001b\[[\d;?]*[a-zA-Z]/g, ''));
  };
  const mouse = (button: number, x: number, y: number, up = false) => {
    key('', { sequence: '\u001b[<' });
    for (const c of `${button};${x};${y}${up ? 'm' : 'M'}`) key(c);
  };
  const find = async (a: string, b: string) => {
    const all = await screen();
    const y = all.findIndex((r) => r.includes(a) && r.includes(b));
    assert.ok(y >= 0, `a row holds ${a} and ${b}`);
    return { row: all[y]!, y: y + 1, x: (label: string) => all[y]!.indexOf(label) + 1 };
  };
  const drag = async (row: Awaited<ReturnType<typeof find>>, from: string, to: string) => {
    mouse(0, row.x(from), row.y);
    mouse(32, row.x(to), row.y);
    mouse(0, row.x(to), row.y, true);
    await wait();
  };
  const order = (row: string, ...labels: string[]) => assert.deepEqual([...labels].sort((a, b) => row.indexOf(a) - row.indexOf(b)), labels, row);
  try {
    const done = runDash({ root: '/w', call: async (m: string) => (m === 'status' ? status : []), onEvent: () => () => undefined } as never, { run: async () => undefined });
    await wait();
    // Work's screens move; Inbox, Roles and Settings keep their places.
    await type('tab work');
    const bar = () => find('Inbox', 'Settings');
    await drag(await bar(), 'Git', 'Agents');
    order((await bar()).row, 'Inbox', 'Roles', 'Projects', 'Git', 'Agents', 'Work map', 'Settings');
    // A press opens what it is on, so Inbox opens; Work keeps its order when it comes back.
    await drag(await bar(), 'Inbox', 'Agents');
    await type('tab work');
    order((await bar()).row, 'Inbox', 'Roles', 'Projects', 'Git', 'Agents', 'Work map', 'Settings');

    await type('tab git');
    await drag(await find('Overview', 'History'), 'Branches', 'Changes');
    order((await find('Overview', 'History')).row, 'Overview', 'Branches', 'Changes', 'History');
    await type('tab move pull requests first');
    order((await find('Overview', 'History')).row, 'Overview', 'Pull requests', 'Branches');
    await type('tab move git last');
    order((await bar()).row, 'Inbox', 'Roles', 'Projects', 'Agents', 'Work map', 'Git', 'Settings');
    assert.deepEqual(readOrder().top?.at(-1), '+git', 'the order is saved');

    await type('tab move overview last');
    assert.match((await screen()).join('\n'), /overview is locked in place/);
    await type('tab move roles first');
    assert.match((await screen()).join('\n'), /roles is locked in place/);
    await type('tab reset');
    order((await bar()).row, 'Inbox', 'Roles', 'Projects', 'Agents', 'Work map', 'Git', 'Settings');
    key('', { name: 'escape' });
    key('', { name: 'escape' });
    await done;
  } finally {
    release();
    process.stdin.pause();
    for (const [name, was] of [['rows', rows], ['columns', columns]] as const) { if (was) Object.defineProperty(process.stdout, name, was); else delete (process.stdout as unknown as Record<string, unknown>)[name]; }
  }
});
