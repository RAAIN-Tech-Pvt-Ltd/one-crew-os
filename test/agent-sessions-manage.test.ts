// Sessions can be deleted, outside conversations are grouped by project, and usage is answered in the tab.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { listOutside } from '../src/core/agentpane/external.ts';
import { AgentPane } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-manage-home-'));
const temp = () => mkdtempSync(join(tmpdir(), 'crew-manage-'));
const idle = { call: async () => ({ entries: [] }) } as never;

test('a session is deleted only on the second ask, and never while it answers', async () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane(store.root, store);
  const s = pane.current('claude', 'claude');
  store.say(s.id, ['you> go']);
  const busy = { call: async () => ({ entries: [{ name: `agent:${s.id}`, state: 'running' }] }) } as never;
  assert.match((await pane.handle('session delete s1', 'claude', 'claude', busy))!, /still answering/);
  assert.match((await pane.handle('/delete', 'claude', 'claude', idle))!, /Ask again to confirm/);
  assert.equal(store.list().length, 1);
  pane.toggle('info');
  assert.ok(pane.rows('claude', 'claude', 120, 40, []).some((r) => r.info?.action === 'delete' && r.info.t.includes('yes, delete s1')));
  assert.match((await pane.handle('session delete 1', 'claude', 'claude', idle))!, /^deleted s1/);
  assert.deepEqual(store.list(), []);
  assert.deepEqual(store.transcript('s1'), []);
  assert.equal(pane.current('claude', 'claude').id, 's2', 'the number of a deleted session is not given again');
});

test('outside conversations are one folded group: this project with its folders first, then other projects, which are not carried on here', async () => {
  const home = temp();
  const root = temp();
  const other = temp();
  const put = (cwd: string, id: string, lines: object[]) => {
    const dir = join(home, '.claude', 'projects', resolve(cwd).replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n'));
  };
  // An editor sends what it has open in the same message as the request; the request still names the conversation.
  put(root, 'here-1', [{ type: 'user', cwd: root, message: { content: [{ text: '<ide_opened_file>a.ts</ide_opened_file>' }, { text: 'fix the build' }] } }]);
  put(join(root, 'web'), 'sub-1', [{ type: 'user', cwd: join(root, 'web'), message: { content: 'style the page' } }]);
  put(other, 'far-1', [{ type: 'user', cwd: other, message: { content: 'unrelated work' } }]);

  const found = await listOutside('claude', root, {}, home);
  assert.deepEqual(found.map((o) => [o.id, !!o.elsewhere]).sort(), [['far-1', true], ['here-1', false], ['sub-1', false]]);
  assert.equal(found.at(-1)!.id, 'far-1', 'other projects come last');
  assert.equal(found.find((o) => o.id === 'here-1')!.title, 'fix the build');

  const store = new PaneStore(root, temp());
  const pane = new AgentPane(root, store);
  pane.finder = async (p) => listOutside(p, root, {}, home);
  await pane.lookOutside('claude', 'claude');
  const side = () => pane.rows('claude', 'claude', 120, 30, []).map((r) => r.nav?.t ?? '').join('\n');
  assert.match(side(), /▸ Outside OneCrew \(3\)/);
  assert.doesNotMatch(side(), /fix the build|unrelated work/, 'the group starts folded');
  pane.fold('outside');
  assert.match(side(), /▾ Outside OneCrew \(3\)[\s\S]*(fix the build|style the page)[\s\S]*unrelated work/);
  assert.match(pane.adopt('claude', 'claude', 'far-1'), /belongs to/);
  pane.adopt('claude', 'claude', 'sub-1');
  assert.equal(pane.current('claude', 'claude').dir, join(root, 'web'), 'it is carried on in its own folder');
});

test('usage typed in an account tab asks that account, and another program shows what was recorded', async () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane(store.root, store);
  const client = { root: store.root, call: async () => ({ entries: [] }) } as never;
  const asked: string[] = [];
  await pane.handle('usage', 'claude', 'claude', client, undefined, (p, args) => { asked.push(`${p} ${args[1]}`); return { send: () => undefined, stop: () => undefined, done: Promise.resolve(0) }; });
  assert.deepEqual(asked, ['claude /usage']);
  const said = (await pane.handle('usage', 'gemini', 'gemini', client))!;
  assert.match(said, /recorded by OneCrew OS/);
  assert.doesNotMatch(said, /\[object Promise\]/);
});

test('an outside conversation stays in its group when opened, and a deleted conversation is not listed again', async () => {
  const home = temp();
  const root = temp();
  const dir = join(home, '.claude', 'projects', resolve(root).replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const put = (id: string, ask: string) => writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type: 'user', cwd: root, message: { content: ask } }));
  put('out-1', 'fix the build');
  put('mine-1', 'started in the product');
  const store = new PaneStore(root, temp());
  const pane = new AgentPane(root, store);
  pane.finder = async (p) => listOutside(p, root, {}, home);
  // A session started here, whose program recorded it beside the outside ones, under two ids over its life.
  const mine = pane.current('claude', 'claude');
  store.say(mine.id, ['you> started in the product']);
  store.save({ ...mine, title: 'started in the product', resume: 'mine-0' });
  store.save({ ...store.list()[0]!, resume: 'mine-1' });
  await pane.lookOutside('claude', 'claude');
  const side = () => pane.rows('claude', 'claude', 130, 40, []).map((r) => r.nav?.t.trimEnd() ?? '').join('\n');
  const info = () => pane.rows('claude', 'claude', 130, 50, []).map((r) => r.info?.t.trimEnd() ?? '').join('\n');
  pane.toggle('info');
  assert.match(side(), /RECENT 1\n/);
  assert.match(side(), /Outside OneCrew \(1\)/, 'a conversation started here is not also an outside one');

  pane.adopt('claude', 'claude', 'out-1');
  assert.match(side(), /RECENT 1\n/, 'opening an outside conversation moves nothing');
  assert.match(side(), /▸ Outside OneCrew \(1\)\n▌✻ fix the build/, 'and it is in sight while its group is folded');
  assert.match(info(), /\[ delete s\d+ \]/);
  const opened = pane.current('claude', 'claude').id;
  pane.adopt('claude', 'claude', 'out-1');
  assert.equal(pane.current('claude', 'claude').id, opened, 'clicking it again opens the same session');

  assert.match((await pane.handle(`session delete ${opened}`, 'claude', 'claude', idle))!, /Ask again/);
  assert.match(info(), /Delete s\d+ for good\?\n {2}\[ yes, delete s\d+ \]\n {2}\[ no, keep it \]/, 'the confirmation says what it asks');
  pane.keepSession();
  assert.doesNotMatch(info(), /for good\?/);
  await pane.handle(`session delete ${opened}`, 'claude', 'claude', idle);
  await pane.handle(`session delete ${opened}`, 'claude', 'claude', idle);
  assert.doesNotMatch(side(), /fix the build|Outside OneCrew/, 'a deleted outside conversation does not come back');

  await pane.handle(`session delete ${mine.id}`, 'claude', 'claude', idle);
  await pane.handle(`session delete ${mine.id}`, 'claude', 'claude', idle);
  assert.match(side(), /No session yet/, 'no blank session is counted in its place');
  assert.doesNotMatch(side(), /started in the product|Outside OneCrew/, 'nor does it reappear as an outside one');
  const blank = pane.current('claude', 'claude').id;
  await pane.handle('session new', 'claude', 'claude', idle);
  await pane.handle('/new', 'claude', 'claude', idle);
  assert.equal(pane.current('claude', 'claude').id, blank, 'asking for a new session again reuses the blank one');
  assert.equal(store.list().length, 1);
});
