// The bar shows every screen in four groups: Inbox; Roles and Quality; Projects, Agents, the work map and Git; Settings
// and Help. The ones with parts open on Overview, with sub-tabs
// that open by click and by typing their command; slow parts wait to be asked.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureStdout } from './helpers.ts';
import { reportRows, QUALITY_SECTIONS } from '../src/ui/reportview.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-tab-layout-'));
process.env.ONECREW_AGENTS = 'none';
const { runDash } = await import('../src/ui/dash.ts');

const status = { root: '/w', git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], projects: [], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };

test('a long answer wraps at a space instead of being cut, and a failed row is marked', () => {
  const rows = reportRows(QUALITY_SECTIONS, new Map([['audit', { lines: ['FAIL  ' + 'x'.repeat(100), 'nothing is stored and nothing is used for training at all'], running: false, at: 0 }]]), 40, 0);
  assert.ok(rows.every((r) => r.text.length <= 40));
  assert.equal(rows.map((r) => r.text).join('').match(/x/g)!.length, 100);
  assert.ok(rows.some((r) => r.color === 'red'));
  assert.ok(rows.map((r) => r.text).join(' ').replace(/ +/g, ' ').includes('nothing is stored and nothing is used for training at all'));
});

test('the bar has every screen, and the work map, Git, Roles and Quality open on Overview with their parts beside it', async () => {
  const ran: string[] = [];
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 300));
  const type = async (line: string) => { written.length = 0; for (const c of line) process.stdin.emit('keypress', c, { name: c }); process.stdin.emit('keypress', '\r', { name: 'return' }); await wait(); };
  const screen = () => written.join('').replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '\n');
  try {
    const done = runDash({ root: '/w', call: async (m: string) => (m === 'status' ? status : []), onEvent: () => () => undefined } as never, { run: async (line, out) => { ran.push(line); out(`answer to ${line}`); } });
    await wait();
    assert.match(screen(), /\[ Inbox \][\s\S]*Roles[\s\S]*Quality[\s\S]*Projects[\s\S]*Agents[\s\S]*Work map[\s\S]*Git[\s\S]*Settings[\s\S]*Help/);
    assert.doesNotMatch(screen(), /Audit │|Reports|History │/);
    await type('tab work');
    assert.match(screen(), /\[ Work map \][\s\S]*Overview[\s\S]*Handoff[\s\S]*All items[\s\S]*Jobs[\s\S]*Runs[\s\S]*Usage/);
    assert.ok(['schedule list', 'schedule history 20', 'usage report --by task,account --only-task schedule:*'].every((c) => ran.includes(c)), 'the automation parts are the product commands, read when the tab opens');
    ran.length = 0;
    await type('tab roles');
    assert.match(screen(), /\[ Roles \][\s\S]*Quality[\s\S]*Overview[\s\S]*Roles[\s\S]*History/);
    assert.deepEqual(ran, ['role list', 'inbox --all'], 'the Roles parts are the product commands');
    ran.length = 0;
    await type('tab quality');
    assert.match(screen(), /\[ Quality \][\s\S]*Overview[\s\S]*Tests[\s\S]*Test runs[\s\S]*Checks[\s\S]*Audit[\s\S]*Governance[\s\S]*Findings/);
    assert.deepEqual(ran, ['verification', 'tests list', 'tests history', 'governance', 'watch'], 'the slow parts wait to be asked');
    await type('audit');
    assert.match(screen(), /answer to audit/);
    ran.length = 0;
    await type('tab git');
    assert.match(screen(), /\[ Git \][\s\S]*Changes[\s\S]*History[\s\S]*Branches[\s\S]*Pull requests/);
    assert.deepEqual(ran, [], 'the Git sub-tabs are drawn from the repository, so nothing is run to open them');
    // A click on the History chip opens it.
    const raw = written.join('');
    const line = [...raw.matchAll(/\u001b\[(\d+);1H(.*?)(?=\u001b\[\d+;1H|$)/gs)].find((m) => m[2]!.replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '').includes('Pull requests'))!;
    const plain = line[2]!.replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '');
    written.length = 0;
    process.stdin.emit('data', Buffer.from(`\u001b[<0;${plain.indexOf('History') + 2};${line[1]}M\u001b[<0;${plain.indexOf('History') + 2};${line[1]}m`));
    await wait();
    assert.match(screen(), /No commits yet|Reading the repository|not a git repository/);
    await type('tab work');
    assert.match(screen(), /\[ Work map \][\s\S]*Overview[\s\S]*Handoff[\s\S]*All items/);
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); }
});

test('the Context sub-tab fits a narrow screen and every session row carries it on', async () => {
  const { contextRows } = await import('../src/ui/contextview.ts');
  const { PaneStore } = await import('../src/core/agentpane/sessions.ts');
  const root = mkdtempSync(join(tmpdir(), 'crew-context-view-'));
  const store = new PaneStore(root, mkdtempSync(join(tmpdir(), 'crew-context-home-')));
  const s = store.create('codex', 'work');
  store.say(s.id, ['you> fix the login page', 'the form is fixed']);
  store.note('ship on Friday');
  const rows = contextRows(store, 60, [], 'claude');
  assert.ok(rows.every((r) => r.text.length <= 60), rows.find((r) => r.text.length > 60)?.text);
  assert.ok(rows.some((r) => r.command === `continue ${s.id}` && r.text.includes('codex · work')));
  assert.match(rows.map((r) => r.text).join('\n'), /Notes for every agent[\s\S]*ship on Friday/);
});

test('a sub-tab is drawn like a top tab, and scrolling a long one stops at its last line and says where it is', async () => {
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 300));
  const key = async (name: string, times = 1) => { for (let i = 0; i < times; i++) process.stdin.emit('keypress', undefined, { name }); await wait(); };
  const type = async (line: string) => { for (const c of line) process.stdin.emit('keypress', c, { name: c }); process.stdin.emit('keypress', '\r', { name: 'return' }); await wait(); };
  const screen = () => written.join('').replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '\n');
  // A redraw sends only the rows that changed, so where the view is comes from the latest position it drew.
  const where = () => { const m = [...screen().matchAll(/(\d+)–(\d+) of (\d+) ·/g)].at(-1)!; return { from: Number(m[1]), to: Number(m[2]), of: Number(m[3]) }; };
  try {
    const log = Array.from({ length: 120 }, (_, i) => `commit ${String(i + 1).padStart(3, '0')} a change`);
    const clean = { branch: 'main', detached: false, head: 'abc', upstream: null, ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], conflicted: [], operation: null, stashes: 0, clean: true };
    const commits = log.map((subject, i) => ({ hash: `h${i}`, date: '2026-12-04', author: 'a', subject }));
    const done = runDash({ root: '/w', call: async (m: string) => (m === 'status' ? status : m === 'git.status' ? clean : m === 'git.log' ? commits : []), onEvent: () => () => undefined } as never, { run: async (line, out) => { out(`answer to ${line}`); } });
    await wait();
    await type('tab git');
    assert.match(screen(), /\[ Git 0 \]|\[ Git \]/);
    assert.match(screen(), /\[ Overview \]/, 'the open sub-tab is bracketed like the open top tab');
    await type('git log 30');
    assert.match(screen(), /\[ History \]/);
    assert.match(screen(), /1–\d+ of \d+ · ↑↓ PgUp PgDn/, 'a long sub-tab says which rows are on show');
    const page = where().to - where().from + 1;
    await key('pagedown', 40);
    assert.match(screen(), /commit 120 a change/, 'the last line is reached');
    assert.equal(where().to, where().of, 'and the position says it is the end');
    await key('pageup');
    assert.equal(where().to, where().of - page, 'one page up leaves the end at once: nothing was scrolled past it');
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); }
});
