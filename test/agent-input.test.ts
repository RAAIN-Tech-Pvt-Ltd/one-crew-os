// Typing to an agent as in any editor, what is typed while it answers, and how its work is read.
import './own-home.ts';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { editLines, readLine, showEvent } from '../src/core/agentpane/adapters.ts';
import { conversation } from '../src/core/agentpane/conversation.ts';
import { sessionCells } from '../src/core/agentpane/list.ts';
import { code, showTranscript } from '../src/core/agentpane/markdown.ts';
import { AgentPane, inputLines } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { foldSteps } from '../src/core/agentpane/steps.ts';
import { runTurns } from '../src/core/agentpane/turn.ts';
import { runDash } from '../src/ui/dash.ts';
import { displayWidth } from '../src/ui/ansi.ts';
import { LineEditor } from '../src/ui/editor.ts';
import { captureStdout } from './helpers.ts';

process.env.ONECREW_AGENTS = 'none';
const temp = () => mkdtempSync(join(tmpdir(), 'crew-agent-input-'));

test('the cursor moves in what is typed, by letter, word and line', () => {
  const e = new LineEditor();
  e.type('fix the total');
  e.wordLeft(); e.type('cart ');
  assert.equal(e.buffer, 'fix the cart total');
  e.home(); e.type('please '); e.end(); e.type(' now');
  assert.equal(e.buffer, 'please fix the cart total now');
  e.dropWord();
  assert.equal(e.buffer, 'please fix the cart total ');
  e.left(); e.backspace();
  assert.equal(e.buffer, 'please fix the cart tota ');
  e.home(); e.del();
  assert.equal(e.buffer, 'lease fix the cart tota ');
  e.buffer = 'a😀b'; e.left(); e.left();
  assert.equal(e.cursor, 1, 'an emoji is one step');
  e.buffer = 'one\ntwo'; e.up(); e.type('!');
  assert.equal(e.buffer, 'one!\ntwo', 'up moves within several lines before it recalls');
  e.dropLine();
  assert.equal(e.buffer, '\ntwo');
  e.clear(); e.yank();
  assert.equal(e.buffer, '\ntwo');
});

test('the box shows several lines and where the cursor is, and scrolls once it is full', () => {
  assert.deepEqual(inputLines('ab\ncd', 10, 4), { rows: ['ab', 'cd'], row: 1, column: 1 });
  assert.deepEqual(inputLines('abcdef', 4, 5), { rows: ['abcd', 'ef'], row: 1, column: 1 });
  assert.equal(inputLines('注文', 10).column, 4, 'wide characters take two columns');
  const long = inputLines(Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n'), 10);
  assert.equal(long.rows.length, 8);
  assert.equal(long.rows[long.row], 'l19');
});

test('what is typed while an agent answers waits, and is sent once when the reply ends well', async () => {
  const root = temp(), store = new PaneStore(root, temp()), s = store.create('claude', 'claude');
  store.put(s.id, 'first');
  const ran: string[] = [];
  const turn = (code: number) => (async (_r: string, id: string) => { ran.push(store.take(id)!); if (ran.length === 1) { store.wait(id, 'second'); store.wait(id, 'third'); } return code; }) as never;
  assert.equal(await runTurns(root, s.id, () => undefined, process.env, store, turn(0)), 0);
  assert.deepEqual(ran, ['first', 'second\n\nthird']);
  assert.deepEqual(store.waitingIn(s.id), []);
  store.put(s.id, 'again'); ran.length = 0;
  assert.equal(await runTurns(root, s.id, () => undefined, process.env, store, turn(1)), 1);
  assert.deepEqual(store.waitingIn(s.id), ['second', 'third'], 'after a failure nothing more is sent by itself');
});

test('an edit shows the lines it changed, in the terminal and as data for the page', () => {
  assert.deepEqual(editLines({ old_string: 'a\nb\nc', new_string: 'a\nB\nc' }), ['- b', '+ B']);
  assert.deepEqual(editLines({ content: 'x\ny' }), ['+ x', '+ y']);
  assert.match(editLines({ content: 'x\n'.repeat(90) }).at(-1)!, /more lines/);
  const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Edit', input: { file_path: 'a.ts', old_string: 'let a', new_string: 'const a' } }] } });
  const lines = ['> Read a.ts', '> Read b.ts', ...readLine('claude', line).flatMap(showEvent), '-- done'];
  assert.deepEqual(lines.slice(2, 5), ['> Edit a.ts', '±- let a', '±+ const a']);
  const drawn = showTranscript(foldSteps(lines, new Set(), false), 60);
  assert.match(drawn.map((r) => r.text).join('\n'), /2 steps · Read 2[\s\S]*● Edit\(a\.ts\)\n {2}- let a\n {2}\+ const a/);
  assert.equal(drawn.find((r) => r.text.includes('+ const a'))!.spans[0]!.c, 'green');
  const steps = conversation(lines).find((e) => e.kind === 'steps');
  assert.deepEqual(steps?.kind === 'steps' && steps.steps.at(-1)!.edit, ['- let a', '+ const a']);
});

test('code is coloured by what it is, whatever the line holds', () => {
  const of = (l: string, lang: string) => code(l, lang).map((s) => `${s.c}:${s.t}`);
  assert.deepEqual(of('const a = "x"; // why', 'ts'), ['magenta:const', 'gray: a = ', 'green:"x"', 'gray:; ', 'darkgray:// why']);
  assert.ok(of('echo hi # why', 'sh').includes('darkgray:# why'));
  for (const l of ['', '`', '"open', '/* a', "it's # 'odd' // x"]) assert.equal(code(l, 'ts').map((s) => s.t).join(''), l);
});

test('a title with line breaks or wide characters takes one row of the exact width', () => {
  const cells = sessionCells([{ id: 's1', account: 'a', icon: '✻', title: 'one\ntwo\t注文注文注文注文注文注文', at: 0, place: 'recent' }], [], 30, { now: 0, folded: false, fresh: false });
  const row = cells.find((c) => c.session)!;
  assert.ok(!/[\n\t]/.test(row.t));
  assert.equal(displayWidth(row.t), 30);
  assert.equal(row.drop, 's1');
});

test('a new session asks which account when there is more than one, and a conversation moves between them', async () => {
  const root = temp(), store = new PaneStore(root, temp()), pane = new AgentPane(root, store);
  const none = { root, call: async () => ({ entries: [] }) } as never;
  pane.accounts = [{ id: 'claude', provider: 'claude' }];
  const s = store.create('claude', 'claude');
  store.save({ ...s, title: 'Fix it' }); store.say(s.id, ['', 'you> Fix it', '-- done']);
  const nav = () => pane.rows('claude', 'claude', 150, 40, []).map((r) => r.nav?.t ?? '').join('\n');
  assert.match(nav(), /\+ New session · /, 'with one account it is named');
  pane.accounts = [{ id: 'claude', provider: 'claude' }, { id: 'codex', provider: 'codex' }];
  pane.askNew('claude', 'claude');
  assert.match(nav(), /New session with:[\s\S]*Codex/i);
  assert.equal(pane.newWith('codex')?.id, 'codex');
  assert.equal(store.list().at(-1)!.account, 'codex');
  assert.match(await pane.handle('/switch nowhere', 'claude', 'claude', none, () => undefined) ?? '', /codex/);
  pane.pick(store.list().find((x) => x.id === s.id)!);
  pane.store.say(pane.current('claude', 'claude').id, ['you> one', 'The **first**', '> Read a.ts', 'and the end', '-- done', 'you> two']);
  await pane.handle('/copy', 'claude', 'claude', none, () => undefined);
  assert.equal(pane.takeCopy(), 'The **first**\n\nand the end', 'the last reply there is, as it was written');
  assert.equal(pane.takeCopy(), undefined);
  await pane.handle('/switch codex', 'claude', 'claude', none, () => undefined);
  assert.equal(pane.takeMoved()?.id, 'codex');
  const moved = store.list().at(-1)!;
  assert.deepEqual([moved.account, moved.from], ['codex', s.id]);
});

test('deleting from the list asks in the list, and deletes the one that was clicked, not the open one', async () => {
  const root = temp(), store = new PaneStore(root, temp()), pane = new AgentPane(root, store);
  const none = { call: async () => ({ entries: [] }) } as never;
  const [a, b] = ['one', 'two'].map((title) => { const s = store.create('claude', 'claude'); store.save({ ...s, title }); store.say(s.id, ['you> x', '-- done']); return s; });
  pane.pick(b!);
  pane.askDelete(a!.id);
  assert.match(pane.rows('claude', 'claude', 150, 40, []).map((r) => r.nav?.t ?? '').join('\n'), /one[\s\S]*yes, delete it[\s\S]*no, keep it/);
  assert.equal(store.list().length, 2, 'nothing goes before the yes');
  await pane.deleteAsked(none);
  assert.deepEqual(store.list().map((s) => s.title), ['two']);
  store.save({ ...store.list()[0]!, at: 1 }); const c = store.create('claude', 'claude'); store.save({ ...c, title: 'new one' }); store.say(c.id, ['you> x']); pane.pick(c);
  assert.match(await pane.removeOlder(30, 'claude', none), /delete 1 session/);
  assert.match(await pane.removeOlder(30, 'claude', none), /deleted 1/);
  assert.deepEqual(store.list().map((s) => s.title), ['new one']);
});

test('a line that ends in a carriage return never draws over the menu and the list beside it', () => {
  const root = temp(), store = new PaneStore(root, temp()), pane = new AgentPane(root, store), s = store.create('claude', 'claude');
  store.save({ ...s, title: 'Windows file' });
  mkdirSync(store.dir, { recursive: true });
  appendFileSync(join(store.dir, `${s.id}.log`), 'you> read it\r\nconst a = 1;\r\n\u001b[31mred\u001b[0m\r\n');
  assert.deepEqual(store.transcript(s.id), ['you> read it', 'const a = 1;', 'red']);
  store.say(s.id, ['one\r', 'two\u001b[2K']);
  assert.doesNotMatch(readFileSync(join(store.dir, `${s.id}.log`), 'utf8').split('\n').slice(3).join(''), /[\r\u001b]/);
  assert.ok(pane.rows('claude', 'claude', 150, 20, []).every((r) => !/[\r\u001b]/.test(`${r.left}${r.nav?.t ?? ''}`)));
});

test('on the screen: a pasted text is not sent by its line breaks, typing while it answers waits, and Esc stops it', async () => {
  const root = temp(), calls: { method: string; params: { args?: string[]; names?: string[] } }[] = [];
  const entries: { name: string; kind: string; state: string; tail: string[]; answers: string[] }[] = [];
  const status = { root, git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], projects: [], entries };
  const written: string[] = [], screen: string[] = [], release = captureStdout(written);
  const read = async () => { await new Promise((r) => setTimeout(r, 300)); for (const m of written.splice(0).join('').matchAll(/\u001b\[(\d+);1H(.*?)(?=\u001b\[\d+;\d+H|\u001b\[\?|$)/gs)) screen[Number(m[1])] = m[2]!.replace(/\u001b\[[\d;?]*[a-zA-Z]/g, ''); return screen.join('\n'); };
  const press = (name: string, more: object = {}) => { process.stdin.emit('keypress', name === 'return' ? '\r' : undefined, { name, ...more }); return read(); };
  const type = (t: string) => { for (const c of t) process.stdin.emit('keypress', c, { name: c }); return read(); };
  try {
    const done = runDash({ root, call: async (method: string, params: never) => { calls.push({ method, params }); return method === 'status' ? status : []; }, onEvent: () => () => undefined } as never, { run: async () => '', agents: [{ id: 'claude', provider: 'claude' }] } as never);
    await read();
    await type('tab agents'); await press('return');
    process.stdin.emit('keypress', undefined, { name: 'paste-start' });
    for (const c of 'one\rtwo') process.stdin.emit('keypress', c === '\r' ? '\r' : c, { name: c === '\r' ? 'return' : c });
    process.stdin.emit('keypress', undefined, { name: 'paste-end' });
    const pasted = await read();
    assert.match(pasted, /> one[^\n]*\n[^\n]*two/);
    const sent = () => calls.filter((c) => c.method === 'runAgent').length;
    assert.equal(sent(), 0, 'nothing is sent before Enter');
    await press('return');
    assert.equal(sent(), 1);
    const store = new PaneStore(root), s = store.list()[0]!;
    assert.match(store.transcript(s.id).join('\n'), /you> one\n {5}two/);
    entries.push({ name: `agent:${s.id}`, kind: 'job', state: 'running', tail: [], answers: [] });
    await press('l', { ctrl: true });
    await new Promise((r) => setTimeout(r, 1500));
    await type('and this'); await press('return');
    assert.equal(sent(), 1, 'it waits its turn');
    assert.deepEqual(store.waitingIn(s.id), ['and this']);
    assert.match(await read(), /sent next: and this/);
    const back = await press('escape');
    assert.ok(calls.some((c) => c.method === 'stop' && c.params.names?.[0] === `agent:${s.id}`), 'Esc stops the agent');
    assert.match(back, /> and this/, 'and what waited is back in the box');
    entries.length = 0;
    await new Promise((r) => setTimeout(r, 1500));
    await press('escape');
    for (let i = 0; i < 5; i++) await press('escape');
    await done;
  } finally { release(); process.stdin.pause(); }
});
