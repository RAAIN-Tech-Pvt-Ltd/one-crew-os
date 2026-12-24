// The web page's view of agent sessions: state, sub-agents, context and the files uncommitted in its folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { porcelainPath, sessionBoard, sessionFileDiff } from '../src/core/agentpane/board.ts';
import { pagesAsset } from '../src/web/pages.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { RunStore } from '../src/core/runs/store.ts';
import { SESSIONS_SCRIPT } from '../src/web/sessions-page.ts';

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'oc-board-'));
  const store = new PaneStore(join(dir, 'repo'), join(dir, 'home'));
  return { store, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a session shows its project, state, sub-agents, last exchange and changed files', () => {
  const { store, done } = fresh();
  try {
    store.create('claude', 'work'); // never used: not listed
    const s = store.create('claude', 'work');
    store.save({ ...s, title: 'fix the login', dir: join(store.root, 'api') });
    store.say(s.id, ['', 'you> fix the login', '> Task search the code', '    > Read a.ts', 'It is fixed.', '-- done']);
    const [only, ...rest] = sessionBoard(store, [], () => ' M a.ts\n?? b.ts\n');
    assert.equal(rest.length, 0);
    assert.equal(only!.project, 'api');
    assert.equal(only!.state, 'done');
    assert.equal(only!.entry, undefined);
    assert.equal(only!.resume, `continue ${s.id}`, 'a finished session can be carried on');
    assert.deepEqual(only!.agents.map((a) => a.title), ['search the code']);
    assert.equal(only!.context.asked, 'fix the login');
    assert.deepEqual(only!.changed.files, [' M a.ts', '?? b.ts']);
    assert.deepEqual(only!.changed.paths, ['a.ts', 'b.ts']);
    const running = sessionBoard(store, [`agent:${s.id}`], () => { throw new Error('not a repository'); })[0]!;
    assert.equal(running.state, 'answering');
    assert.equal(running.entry, `agent:${s.id}`);
    assert.equal(running.resume, undefined, 'a running session is not offered to carry on');
    assert.equal(running.changed.error, 'not a repository', 'an unreadable folder says so, never "nothing changed"');
  } finally { done(); }
});

test('a session carries its recorded requests: plan, tool calls, tests and usage', () => {
  const { store, done } = fresh();
  try {
    const s = store.create('claude', 'work');
    store.save({ ...s, title: 'x' });
    store.say(s.id, ['', 'you> x', '-- done']);
    const runs = new RunStore(store.root, store.home);
    const run = runs.create({ session: s.id, provider: 'claude', account: 'work', request: 'fix it\nmore' });
    runs.note(run.id, 'tool', { name: 'Read', detail: 'a.ts' });
    runs.note(run.id, 'test', { command: 'npm test', ok: false });
    runs.note(run.id, 'usage', { input: 5, output: 2, cacheRead: 0, cacheWrite: 0 });
    const [only] = sessionBoard(store, [], () => '');
    assert.equal(only!.runs[0]!.request, 'fix it');
    assert.deepEqual(only!.runs[0]!.steps, ['Read a.ts']);
    assert.deepEqual(only!.runs[0]!.tests, [{ command: 'npm test', ok: false }]);
    assert.deepEqual(only!.runs[0]!.tokens, { input: 5, output: 2 });
    new Function(SESSIONS_SCRIPT); // the page script parses
  } finally { done(); }
});

test('a status line names its path: a rename by its new name, a quoted name unquoted', () => {
  assert.equal(porcelainPath(' M src/a.ts'), 'src/a.ts');
  assert.equal(porcelainPath('R  old.ts -> new.ts'), 'new.ts');
  assert.equal(porcelainPath('?? "with space.ts"'), 'with space.ts');
  assert.equal(porcelainPath('?? notes/'), 'notes/');
});

test('an uncommitted file of a session opens as a diff, and nothing outside its git status can be asked for', () => {
  const { store, done } = fresh();
  try {
    const repo = store.root;
    mkdirSync(join(repo, 'api'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, stdio: 'pipe', encoding: 'utf8' });
    git('init', '-q');
    writeFileSync(join(repo, 'api', 'a.ts'), 'one\ntwo\n');
    writeFileSync(join(repo, 'secret.txt'), 'kept\n');
    git('add', '.');
    git('commit', '-qm', 'first');
    writeFileSync(join(repo, 'api', 'a.ts'), 'one\nthree\n');
    writeFileSync(join(repo, 'api', 'b.ts'), 'new\n');
    writeFileSync(join(repo, 'api', 'c.bin'), Buffer.from([1, 0, 2]));
    const s = store.create('claude', 'work');
    store.save({ ...s, title: 'x', dir: join(repo, 'api') });
    store.say(s.id, ['', 'you> x', '-- done']);
    const changed = sessionBoard(store, [])[0]!.changed;
    assert.deepEqual([...changed.paths!].sort(), ['api/a.ts', 'api/b.ts', 'api/c.bin']);
    const tracked = sessionFileDiff(store, s.id, 'api/a.ts').diff;
    assert.match(tracked, /^-two$/m);
    assert.match(tracked, /^\+three$/m);
    assert.equal(sessionFileDiff(store, s.id, 'api/b.ts').diff, 'new file api/b.ts\n+new');
    assert.match(sessionFileDiff(store, s.id, 'api/c.bin').diff, /^new binary file api\/c\.bin \(3 bytes\)$/);
    assert.throws(() => sessionFileDiff(store, s.id, 'secret.txt'), /not uncommitted in the folder/);
    assert.throws(() => sessionFileDiff(store, s.id, '../../etc/passwd'), /not uncommitted in the folder/);
    assert.throws(() => sessionFileDiff(store, 'nope', 'api/a.ts'), /no session nope/);
    const long = sessionFileDiff(store, s.id, 'api/a.ts', () => ' M api/a.ts', () => 'x'.repeat(300_000));
    assert.equal(long.truncated, true);
    assert.equal(long.diff.length, 200_000);
    new Function(SESSIONS_SCRIPT);
    assert.match(pagesAsset('/pages.js')!.body, /sessions\?id=' \+ encodeURIComponent\(id\) \+ '&file=/, 'the Agents page asks for one file');
  } finally { done(); }
});

test('a session that did a task for another one, and the one that handed it over, name each other with the reason', () => {
  const { store, done } = fresh();
  try {
    const first = store.create('claude', 'work');
    const second = store.create('codex', 'cx');
    store.save({ ...first, title: 'the app', handover: { request: 'x', why: 'docs work prefers codex', packet: 'p', to: { account: 'cx', provider: 'codex', route: 'codex' } } });
    store.save({ ...second, title: 'write the tests (from s1)', parent: { id: first.id, why: 'test work prefers codex:heavy' } });
    const board = sessionBoard(store, [], () => '');
    const of = (id: string) => board.find((s) => s.id === id)!;
    assert.deepEqual(of(second.id).context.parent, { id: first.id, why: 'test work prefers codex:heavy' });
    assert.deepEqual(of(first.id).context.children, [{ id: second.id, provider: 'codex', why: 'test work prefers codex:heavy' }]);
    assert.deepEqual([of(first.id).state, of(first.id).asks], ['asks you', 'hand-over to codex']);
    assert.match(SESSIONS_SCRIPT, /handed tasks to/);
  } finally { done(); }
});
