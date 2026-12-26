import './own-home.ts';
import assert from 'node:assert/strict';
import { captureStdout } from './helpers.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseGitStatus } from '../src/core/daemon/supervisor.ts';
import { renderHandoff } from '../src/core/work/render.ts';
import { WorkStore } from '../src/core/work/store.ts';
import { createBatcher, frameDiff, LineEditor, suggest } from '../src/ui/editor.ts';
import { execute, commandList } from '../src/ui/commands.ts';
import { LAUNCHERS, writeShortcuts } from '../src/ui/shortcut.ts';

// The agents signed in on the machine running the tests would add tabs of their own.
process.env.ONECREW_AGENTS = 'none';

test('the line editor remembers history and completes commands and project names', () => {
  const e = new LineEditor();
  e.type('start web'); e.submit();
  e.type('sto'); e.up();
  assert.equal(e.buffer, 'start web');
  e.down();
  assert.equal(e.buffer, 'sto');
  assert.deepEqual(e.complete(['start', 'stop', 'status'], []), []);
  assert.equal(e.buffer, 'stop ');
  e.type('w'); e.complete([], ['web', 'api']);
  assert.equal(e.buffer, 'stop web ');
  e.buffer = 'st';
  assert.deepEqual(e.complete(['start', 'stop'], []), ['start', 'stop']);
});

test('only changed rows are redrawn, and a new height repaints everything', () => {
  assert.equal(frameDiff(['a', 'b'], ['a', 'b']), '');
  assert.equal(frameDiff(['a', 'b'], ['a', 'c']), '\u001b[2;1Hc');
  assert.ok(frameDiff(['a'], ['a', 'b']).includes('\u001b[1;1Ha'));
});

test('a typo is suggested, an unrelated word is not', () => {
  assert.equal(suggest('stauts', ['status', 'start', 'stop']), 'status');
  assert.equal(suggest('banana', ['status', 'start']), null);
});

test('the command catalogue names real commands and derives from the help text', () => {
  const all = commandList();
  assert.ok(all.length > 30);
  assert.ok(all.some((c) => c.command === 'start' && /start/i.test(c.description)));
  assert.ok(all.some((c) => c.command === 'ui' && /browser/i.test(c.description)), 'the local web is listed');
  assert.ok(all.every((c) => c.command && c.description));
});

test('the / palette searches commands by name and by description', async () => {
  const said: string[] = [];
  const ctx = { client: null as never, out: (t: string) => { said.push(t); }, interactive: false, json: false, ask: null, quit: () => undefined };
  await execute('/', ctx);
  assert.ok(said.join('\n').includes('status'), 'the full catalogue lists status');
  said.length = 0;
  await execute('/ handoff', ctx);
  assert.ok(said.join('\n').includes('handoff'), 'a search hits the description');
  said.length = 0;
  await execute('/ zzz-nothing', ctx);
  assert.match(said.join(' '), /no command matches/);
});

test('a flood of output is written once and says what it left out', () => {
  const writes: string[][] = [];
  const b = createBatcher((l) => writes.push(l), 10_000, 3);
  for (let i = 0; i < 10; i++) b.push(`line ${i}`);
  b.flush();
  assert.equal(writes.length, 1);
  assert.match(writes[0]?.[0] ?? '', /7 lines not shown/);
  assert.deepEqual(writes[0]?.slice(1), ['line 7', 'line 8', 'line 9']);
});

test('one git status call gives branch, ahead, behind and changes per folder', () => {
  const v = parseGitStatus('# branch.head main\n# branch.ab +2 -1\n1 .M N... 100644 100644 100644 a b web/x.ts\n2 R. N... 100644 100644 100644 a b R100 api/new name.ts\tapi/old.ts\n? web/y.ts\n');
  assert.deepEqual(v.git, { branch: 'main', ahead: 2, behind: 1, total: 3 });
  assert.deepEqual(v.changed, { web: 2, api: 1 });
});

test('the deck shortcut is written once and never overwrites a file you changed', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-shortcut-'));
  assert.match(writeShortcuts(root, false, 'win32')[0] ?? '', /^wrote /);
  assert.match(readFileSync(join(root, 'onecrew-deck.cmd'), 'utf8'), /call onecrew deck/);
  assert.match(writeShortcuts(root, false, 'win32')[0] ?? '', /already there/);
  writeFileSync(join(root, 'onecrew-deck.cmd'), 'mine');
  assert.match(writeShortcuts(root, true)[0] ?? '', /left alone/);
  assert.equal(readFileSync(join(root, 'onecrew-deck.cmd'), 'utf8'), 'mine');
  for (const l of LAUNCHERS) assert.ok(existsSync(join(root, l.file)), l.file);
});

test('a handoff or work map you wrote yourself is never replaced', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-own-'));
  mkdirSync(join(root, '.todo'));
  writeFileSync(join(root, '.todo', 'HANDOFF.md'), '# Handoff\n\nRead this first. My own notes.\n');
  const store = new WorkStore(root);
  const handoff = { at: 0, session: 's', agent: 'human', summary: 'x', next: [], blockers: [], decisions: [], facts: { branch: 'main', head: 'a', ahead: 0, behind: 0, dirty: [], lastChecks: 'none' } };
  store.writeHandoff(handoff, renderHandoff(handoff));
  store.writeHandoff(handoff, renderHandoff(handoff));
  assert.match(readFileSync(join(root, '.todo', 'HANDOFF.md'), 'utf8'), /My own notes/);
  assert.match(readFileSync(join(root, '.todo', 'handoff.onecrew.md'), 'utf8'), /Written /);
  assert.ok(store.nextPath.endsWith('next.md'), 'a name nobody uses keeps its usual file');
});

test('clear and cls wipe the screen, are listed in help, and leave the running set alone', async () => {
  for (const name of ['clear', 'cls']) assert.ok(commandList().some((c) => c.command === name), name);
  const calls: string[] = [];
  const client = { call: async (m: string) => { calls.push(m); return {}; } };
  const ctx = { client: client as never, out: () => undefined, interactive: false, json: false, ask: null, quit: () => undefined };
  const writes: string[] = [];
  const release = captureStdout(writes);
  try { await execute('clear', ctx); await execute('cls', ctx); } finally { release(); }
  assert.deepEqual(writes, ['\u001b[2J\u001b[H', '\u001b[2J\u001b[H']);
  assert.deepEqual(calls, [], 'no start, stop or status call reached the daemon');
});

test('in the deck, clear and Ctrl+L empty the message area, keep the prompt, and never reach the engine', async () => {
  const { runDash } = await import('../src/ui/dash.ts');
  const status = { root: '/x', git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], projects: [], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };
  const client = { call: async () => status, onEvent: () => () => undefined };
  const ran: string[] = [];
  const out: string[] = [];
  const release = captureStdout(out);
  const key = (str: string | undefined, k: object) => process.stdin.emit('keypress', str, k);
  const wait = () => new Promise((r) => setTimeout(r, 120));
  const deck = runDash(client as never, { run: async (line, say) => { ran.push(line); say('old output'); } });
  try {
    await wait();
    for (const c of 'status') key(c, { name: c });
    key('\r', { name: 'return' });
    await wait();
    assert.ok(out.join('').includes('old output'));
    out.length = 0;
    for (const c of 'clear') key(c, { name: c });
    key('\r', { name: 'return' });
    await wait();
    assert.deepEqual(ran, ['status'], 'clear stays in the deck');
    assert.ok(out.join('').includes('\u001b[2J') && out.join('').includes('─ command ─'), 'repainted with the input');
    assert.ok(!out.join('').includes('old output'));
    out.length = 0;
    key('\f', { name: 'l', ctrl: true });
    await wait();
    assert.ok(out.join('').includes('\u001b[2J'));
    key(undefined, { name: 'escape' });
    assert.equal(await deck, 'leave');
  } finally { release(); process.stdin.pause(); }
});

test('list projects shows every configured project with started or stopped, as a table and as JSON, and says so when none exist', async () => {
  const proj = (name: string) => ({ name, dirName: name, dir: `/w/${name}`, kind: 'scripts', reload: false, gitChanged: 0 });
  const entry = (project: string) => ({ name: project, kind: 'service', project, state: 'running', pid: 1, childPid: 2, startedAt: 1, exitCode: null, owned: true, verified: true, muted: false, answers: [], tail: [] });
  const base = { root: '/w', git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };
  const run = async (status: object, json: boolean, line = 'list projects') => {
    const said: string[] = [];
    const ctx = { client: { call: async () => status } as never, out: (t: string) => { said.push(t); }, interactive: false, json, ask: null, quit: () => undefined };
    await execute(line, ctx);
    return said.join('\n');
  };
  const three = { ...base, projects: [proj('api'), proj('mobile'), proj('web')], entries: [entry('web')] };
  const rows = JSON.parse(await run(three, true));
  assert.deepEqual(rows.map((r: { name: string; state: string }) => [r.name, r.state]), [['api', 'stopped'], ['mobile', 'stopped'], ['web', 'started']]);
  assert.match(await run(three, false), /web\s+scripts\s+started/);
  assert.match(await run(three, false, 'projects'), /api\s+scripts\s+stopped/);
  assert.match(await run({ ...base, projects: [], entries: [] }, false), /no projects configured/);
});

test('help keys lists every tab with its command and shortcut, and help lists help keys', async () => {
  const out: string[] = [];
  const ctx = { client: { call: async () => ({}) } as never, out: (t: string) => out.push(t), interactive: false, json: false, ask: null, quit: () => undefined };
  await execute('help keys', ctx);
  const text = out.join('\n');
  for (const needle of ['tab inbox', 'tab git', 'tab <project>', 'tab agents', 'tab work', 'tab code', 'tab company', 'tab settings', 'Ctrl+K', 'Alt+1 to Alt+7', 'Ctrl+Left, Ctrl+Right', 'PageUp, PageDown', 'Esc']) assert.ok(text.includes(needle), needle);
  assert.ok(commandList().some((c) => c.command === 'help keys'), 'help is listed with its keys form');
  out.length = 0;
  await execute('help', ctx);
  assert.match(out.join('\n'), /help keys +every place and key/);
});

