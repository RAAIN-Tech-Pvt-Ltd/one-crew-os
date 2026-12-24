import './own-home.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayWidth } from '../src/ui/ansi.ts';
import { cell } from '../src/ui/format.ts';
import { openView, shiftView, showView } from '../src/ui/logview.ts';
import { CONTINUES, expandLine, setWrapping, wrapFrom, wrapLine, wrapTail, wrapping } from '../src/ui/wrap.ts';
import { runDash } from '../src/ui/dash.ts';
import { captureStdout } from './helpers.ts';

process.env.ONECREW_AGENTS = 'none';

const five = 'x'.repeat(250) + 'END' + 'y'.repeat(247);

test('a 500 character line shows in full when wrapped, in rows that fit, marked as continuing', () => {
  assert.equal(five.length, 500);
  const rows = wrapLine(five, 60);
  assert.ok(rows.length > 1);
  assert.ok(rows.every((r) => displayWidth(r) <= 60), 'no row is wider than the panel');
  assert.ok(rows.slice(1).every((r) => r.startsWith(CONTINUES)) && !rows[0]!.startsWith(CONTINUES));
  assert.equal(rows.map((r, i) => (i ? r.slice(CONTINUES.length) : r)).join(''), five, 'nothing is lost');
  assert.deepEqual(wrapLine('short', 60), ['short']);
});

test('wide characters and colour codes do not break the width', () => {
  const cjk = '日本語のログ行'.repeat(20);
  const rows = wrapLine(cjk, 31);
  assert.ok(rows.every((r) => displayWidth(r) <= 31));
  assert.equal(rows.map((r, i) => (i ? r.slice(CONTINUES.length) : r)).join(''), cjk);
  const colored = `\u001b[31m${'e'.repeat(100)}\u001b[0m\tend`;
  const out = wrapLine(colored, 40);
  assert.ok(out.every((r) => !r.includes('\u001b') && !r.includes('\t') && displayWidth(r) <= 40));
  assert.equal(out.map((r, i) => (i ? r.slice(CONTINUES.length) : r)).join(''), 'e'.repeat(100) + '  end');
  assert.equal(wrapLine('日本', 1).join('').replace(/↪ /g, ''), '日本', 'a panel narrower than a character still advances');
  assert.equal(displayWidth(cell('日本語日本語', 8)), 8, 'a cut keeps the column width');
  assert.equal(displayWidth(cell('日本語', 8)), 8);
});

test('the newest rows and the rows from a line on come out wrapped', () => {
  assert.deepEqual(wrapTail(['a', five], 100, 2), wrapLine(five, 100).slice(-2));
  const from = wrapFrom(['one', five, 'three'], 1, 100, 3);
  assert.equal(from.rows.length, 3);
  assert.equal(from.lines, 1, 'the view says how many lines it covers');
  const view = showView(openView('web', ['one', five], 5), 8, 80);
  assert.match(view.status, /web: lines 1-2 of 2/);
  assert.ok(view.lines.every((r) => displayWidth(r) <= 80));
});

test('the expanded line shows the whole line and where it is, as plain rows', () => {
  const rows = expandLine(['first', five, 'last'], 1, 40);
  assert.equal(rows[0], 'line 2 of 3, 500 characters');
  assert.equal(rows.slice(2).join(''), five);
  assert.ok(rows.slice(2).every((r) => displayWidth(r) <= 40 && !r.startsWith(CONTINUES)));
});

test('in the deck the wrap command switches between continuing a long line and cutting it, and expand shows it whole', async () => {
  setWrapping(true);
  const entry = { name: 'web', kind: 'service', project: 'web', state: 'running', pid: 1, childPid: 2, startedAt: 1, exitCode: null, owned: true, verified: true, muted: false, answers: [], tail: ['start', five] };
  const status = { root: '/w', git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], projects: [{ name: 'web', dirName: 'web', dir: '/w/web', kind: 'scripts', reload: false, gitChanged: 0 }], entries: [entry], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };
  const client = { call: async (m: string) => (m === 'logs' ? ['start', five] : m === 'status' ? status : []), onEvent: () => () => undefined };
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 150));
  const type = async (text: string) => { for (const c of text) process.stdin.emit('keypress', c, { name: c }); written.length = 0; process.stdin.emit('keypress', '\r', { name: 'return' }); await wait(); };
  const screen = () => written.join('');
  try {
    const done = runDash(client as never, { run: async () => undefined });
    await wait();
    for (const c of 'tab web') process.stdin.emit('keypress', c, { name: c });
    process.stdin.emit('keypress', '\r', { name: 'return' });
    await new Promise((r) => setTimeout(r, 300));
    await wait();
    await type('wrap on');
    assert.match(screen(), /wrap on/);
    assert.match(screen(), /END/, 'the middle of the 500 character line is on screen');
    assert.ok(screen().includes(CONTINUES));
    await type('wrap off');
    assert.match(screen(), /wrap off/);
    assert.ok(!screen().includes('END'), 'cut with an ellipsis');
    await type('expand');
    assert.match(screen(), /web \(expanded\)/);
    assert.match(screen(), /line 2 of 2, 500 characters/);
    assert.equal(wrapping(), false);
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await wait();
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await wait();
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally { setWrapping(true); release(); process.stdin.pause(); }
});

test('with wrap off the view moves sideways, and an expanded line says when it arrived', () => {
  const view = { name: 'x', lines: ['abcdefghij'.repeat(5)], top: 0, newer: 0 };
  const moved = shiftView(view, 20);
  assert.equal(showView(moved, 5).lines[0], 'abcdefghij'.repeat(3));
  assert.match(showView(moved, 5).status, /from column 21/);
  assert.equal(shiftView(moved, -100).x, 0);
  assert.match(expandLine(view.lines, 0, 80, new Date(2026, 0, 1, 9, 5, 7).getTime())[0]!, /arrived 09:05:07$/);
  assert.match(expandLine(view.lines, 0, 80, null)[0]!, /not recorded$/);
});
