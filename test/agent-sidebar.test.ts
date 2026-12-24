import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readLine } from '../src/core/agentpane/adapters.ts';
import { accountStrip, AgentPane, menuRows, slashMenu, wrapLine } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { slashCommands } from '../src/core/agentpane/suggest.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'crew-side-'));
const make = () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane('.', store);
  const s = pane.current('claude', 'claude');
  store.say(s.id, ['you> go', '> Task look around', '    > Bash npm test', '    -- tests passed: npm test', '-- tests passed: npm test', '-- done']);
  return { store, pane, s };
};

test('the sidebar has sessions above and the sub-agents and test runs below, each foldable, and it can be hidden', () => {
  const { pane } = make();
  const side = () => pane.rows('claude', 'claude', 120, 24, []);
  const at = (re: RegExp) => side().findIndex((r) => re.test(r.right));
  assert.equal(side()[0]!.action, 'hide');
  assert.equal(side()[at(/new session/)]!.action, 'new');
  assert.ok(at(/Sessions \(1\)/) < at(/Sub-agents of s1 \(1\)/));
  assert.ok(at(/Sub-agents/) >= 12, 'held in the lower half');
  assert.equal(side()[at(/1 tests✓ look around/)]!.sub, 1);
  assert.ok(at(/Test runs/) > 0);
  pane.fold('subs');
  assert.equal(at(/look around/), -1);
  pane.fold('subs');
  pane.fold('sessions');
  assert.equal(at(/> s1/), -1);
  pane.setSessions(false);
  assert.ok(side().every((r) => !r.right));
  assert.ok(accountStrip([{ id: 'claude', provider: 'claude' }], 'claude', 120, true).hits.some((h) => h.id === '+sessions'));
});

test('the arrow keys walk the sessions and the open session\'s sub-agents', () => {
  const { pane, s } = make();
  pane.step('claude', 'claude', 1);
  assert.ok(pane.rows('claude', 'claude', 120, 20, []).some((r) => /sub-agent 1: look around/.test(r.left)));
  pane.step('claude', 'claude', 1);
  assert.equal(pane.current('claude', 'claude').id, s.id);
  assert.ok(!pane.rows('claude', 'claude', 120, 20, []).some((r) => /sub-agent 1:/.test(r.left)));
});

test('the commands the program reports are offered, and run in its conversation', async () => {
  const init = readLine('claude', '{"type":"system","subtype":"init","session_id":"x","slash_commands":["compact","my-skill","bad name"]}')[0] as { commands: string[] };
  assert.deepEqual(init.commands, ['compact', 'my-skill']);
  assert.ok(slashCommands('claude', init.commands).includes('/my-skill'));
  assert.equal(new Set(slashCommands('claude', init.commands)).size, slashCommands('claude', init.commands).length, 'each once');
  const menu = slashMenu('claude', '/my', init.commands);
  assert.deepEqual(menu.map((c) => c.name), ['/my-skill']);
  assert.match(menuRows(slashMenu('claude', '/'), 12, 100).map((r) => r.text).join('\n'), /commands 13 of \d+[\s\S]*›/);
  assert.deepEqual(slashMenu('claude', '/model opus'), []);
  const { store, pane, s } = make();
  store.save({ ...s, commands: init.commands });
  const calls: string[] = [];
  const client = { root: '/w', call: async (m: string) => { calls.push(m); return { entries: [] }; } };
  await pane.handle('/my-skill now', 'claude', 'claude', client as never, () => assert.fail('no window'));
  assert.ok(calls.includes('runAgent'));
  assert.equal(store.take(s.id), '/my-skill now');
});

test('long lines break between words', () => {
  assert.deepEqual(wrapLine('one two three', 8), ['one two', 'three']);
  assert.deepEqual(wrapLine('abcdefghij', 4), ['abcd', 'efgh', 'ij']);
  assert.deepEqual(wrapLine('', 4), ['']);
});

test('the sidebar shows the routes set for plan, implement and review, and nothing when none is set', () => {
  const { pane, store, s } = make();
  const side = () => pane.rows('claude', 'claude', 120, 40, []).map((r) => r.right);
  assert.ok(!side().some((t) => /Stages/.test(t)), 'no stages are shown until one is set');
  store.save({ ...s, stages: { plan: 'claude:opus@work' } });
  const lines = side();
  assert.ok(lines.some((t) => /Stages · s1/.test(t)));
  assert.ok(lines.some((t) => /plan\s+claude:opus@work/.test(t)));
  assert.ok(lines.some((t) => /implement\s+automatic/.test(t)));
  assert.ok(lines.some((t) => /review\s+automatic/.test(t)));
});

test('the sessions column opens as it was left: hidden or shown, and its folded sections', async () => {
  const { store, pane } = make();
  assert.equal(store.layout(), null, 'nothing is written until the column is changed');
  pane.fold('subs');
  pane.setSessions(false);
  const again = new AgentPane('.', store);
  assert.equal(again.sessionsOpen, false);
  again.setSessions(true);
  const side = () => again.rows('claude', 'claude', 120, 24, []);
  assert.equal(side().findIndex((r) => /look around/.test(r.right)), -1, 'sub-agents stay folded');
  assert.ok(side().some((r) => /> s1/.test(r.right)), 'sessions stay open');
  const client = { call: async () => ({}), root: '.' } as never;
  assert.match((await again.handle('sessions hide', 'claude', 'claude', client))!, /hidden/);
  assert.equal(new AgentPane('.', store).sessionsOpen, false, 'the sessions command is remembered too');
  writeFileSync(join(store.dir, 'layout.json'), '{"open":"yes"}');
  assert.equal(new AgentPane('.', store).sessionsOpen, true, 'a damaged file is ignored');
});
