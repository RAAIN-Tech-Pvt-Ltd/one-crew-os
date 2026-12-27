import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readLine } from '../src/core/agentpane/adapters.ts';
import { CARD_SETTLES_MS } from '../src/core/agentpane/card.ts';
import { accountStrip, AgentPane, boxLine, menuRows, slashMenu, wrapLine } from '../src/core/agentpane/pane.ts';
import { askFile } from '../src/core/agentpane/permit.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { foldQuestions, foldSteps } from '../src/core/agentpane/steps.ts';
import { slashCommands } from '../src/core/agentpane/suggest.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'crew-side-'));
const make = () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane('.', store);
  const s = pane.current('claude', 'claude');
  store.say(s.id, ['you> go', '> Task look around', '    > Bash npm test', '    -- tests passed: npm test', '-- tests passed: npm test', '-- done']);
  return { store, pane, s };
};

test('the list puts who needs the person first, then what runs, then the rest by age; the details open beside it', () => {
  const { store, pane, s } = make();
  const add = (title: string, minutes: number, lines: string[]) => { const x = store.create('codex', 'codex'); store.say(x.id, lines); store.save({ ...x, title, at: Date.now() - minutes * 60_000 }); return x; };
  const old = add('old work', 2000, ['you> old', '-- failed: limit reached']);
  const runs = add('long job', 5, ['you> run', '> Bash npm test']);
  const asks = add('ship it', 3, ['you> ship', '? Bash npm publish', '  Risk: high']);
  writeFileSync(askFile(store, asks.id), JSON.stringify({ tool: 'Bash', detail: 'npm publish', tier: 'high' }));
  store.save({ ...store.list().find((x) => x.id === s.id)!, title: 'look around', at: Date.now() });
  const rows = (w = 130) => pane.rows('claude', 'claude', w, 30, [`agent:${runs.id}`]);
  const nav = rows().map((r) => r.nav?.t.trimEnd() ?? '').join('\n');
  assert.match(nav, /^ \+ New session[\s\S]*NEEDS YOU 1\n ◎ ship it +3m\n {3}Bash npm publish[\s\S]*WORKING 1\n ◎ long job +5m\n {3}Bash npm test[\s\S]*RECENT 2\n▌✻ look around +now ×\n ✗ old work +1d ×/);
  assert.equal(rows().find((r) => r.nav?.t.includes('old work'))!.nav!.account, 'codex', 'a click opens it on its own account');
  assert.ok(rows().every((r) => !r.info), 'the details are closed until asked for');
  pane.toggle('info');
  assert.match(rows().map((r) => r.info?.t.trimEnd() ?? '').join('\n'), /Test runs\n {2}passed: npm test[\s\S]*Sub-agents \(1\)\n▌ whole conversation\n {2}1 ✓ look around/);
  assert.ok(rows(100).some((r) => r.info) && rows(100).every((r) => !r.nav), 'with room for one, the details take the list’s place');
  assert.ok(rows(80).every((r) => !r.info && !r.nav), 'narrow, the conversation is alone');
  pane.toggle('nav');
  assert.ok(rows(80).some((r) => r.nav) && rows(80).every((r) => !r.left), 'until the list is asked for');
  pane.pick(old);
  assert.ok(rows(80).some((r) => r.left), 'choosing a session shows it');
});

test('one button shows and hides the list of sessions, in reach however many accounts there are, and the choice is kept', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `claude-${i}`, provider: 'claude' as const }));
  for (const [hidden, label] of [[true, 'Show sessions'], [false, 'Hide sessions']] as const) {
    assert.equal(accountStrip(many, 'claude-3', 80, hidden).text.slice(0, 5).trim().replace('│', '').trim(), '☰', 'narrow, it is the sign alone');
    const strip = accountStrip(many, 'claude-3', 160, hidden);
    assert.equal(strip.hits[0]!.id, '+sessions');
    assert.ok(strip.text.slice(strip.hits[0]!.from - 1, strip.hits[0]!.to).includes(label));
  }
  assert.ok(!accountStrip(many, 'claude-3', 80).hits.some((h) => h.id === '+sessions'), 'no button where there is no list');
  const { store, pane } = make();
  const listed = (p: AgentPane) => p.rows('claude', 'claude', 130, 30, []).some((r) => r.nav);
  assert.equal(listed(pane), true);
  pane.toggle('nav');
  assert.equal(listed(pane), false);
  const next = new AgentPane('.', store);
  next.current('claude', 'claude');
  assert.equal(listed(next), false, 'still hidden the next time onecrew opens');
});

test('the arrow keys walk the sessions in the order shown, across accounts', () => {
  const { store, pane, s } = make();
  const other = store.create('codex', 'codex');
  store.say(other.id, ['you> hello', '-- done']);
  store.save({ ...other, title: 'hello', at: Date.now() - 60_000 });
  assert.equal(pane.step('claude', 'claude', 1).id, other.id);
  assert.equal(pane.step('codex', 'codex', 1).id, s.id, 'and round again');
});

test('finished steps are one line that opens; a reply still being written keeps its steps in view', async () => {
  const lines = ['you> go', '> Read a.ts', '> Read b.ts', '? Bash npm test', '  low risk', '  answered: yes', '> Bash npm test', 'Done.', 'you> more', '> Read c.ts', '> Edit c.ts'];
  const shown = (opened: ReadonlySet<number> | 'all', busy: boolean) => foldSteps(foldQuestions(lines), opened, busy).map((l) => l.text);
  assert.deepEqual(shown(new Set(), true), ['you> go', '2 steps · Read 2', '? Bash npm test · allowed', '> Bash npm test', 'Done.', 'you> more', '> Read c.ts', '> Edit c.ts']);
  assert.equal(shown(new Set(), false).at(-1), '2 steps · Read 1, Edit 1');
  assert.deepEqual(shown(new Set([1]), false).slice(1, 4), ['2 steps · Read 2', '> Read a.ts', '> Read b.ts']);
  assert.deepEqual(foldQuestions(['? Bash npm publish', '  Risk: high']), [], 'an open question is on its card');
  const { store, pane, s } = make();
  store.say(s.id, lines);
  const left = () => pane.rows('claude', 'claude', 120, 40, []);
  const at = left().find((r) => /▸ 2 steps · Read 2/.test(r.left))!.fold!;
  pane.toggleSteps(at);
  assert.match(left().map((r) => r.left).join('\n'), /▾ 2 steps[\s\S]*● Read\(a\.ts\)/);
});

test('a question is a card with a key for each answer; a high risk is not offered for good, and a key waits until the card can be read', () => {
  const { store, pane, s } = make();
  const ask = (tier: string) => writeFileSync(askFile(store, s.id), JSON.stringify({ tool: 'Bash', detail: 'npm publish', tier }));
  assert.equal(pane.drawnCard('claude', 'claude', 80), null);
  store.say(s.id, ['? Bash npm publish', '  It publishes to people outside.', '  type  yes  ·  no']);
  ask('high');
  const text = (width: number) => pane.drawnCard('claude', 'claude', width)!.rows.map((r) => r.text);
  assert.match(text(80).join('\n'), /Needs your answer · high risk[\s\S]*Bash {2}npm publish[\s\S]*\[Y\] Allow {2}\[N\] Refuse/);
  assert.doesNotMatch(text(80).join('\n'), /Always|publishes to people/);
  for (const w of [30, 60, 80]) assert.ok(text(w).every((l) => l.length === w), `every row is ${w} wide`);
  assert.equal(pane.cardTakes('claude', 'claude', 'y'), false, 'a letter typed as it appears is no answer');
  const later = Date.now() + CARD_SETTLES_MS;
  assert.equal(pane.cardTakes('claude', 'claude', 'y', later), true);
  assert.equal(pane.cardTakes('claude', 'claude', 'a', later), false);
  pane.toggleCard();
  assert.match(text(80).join('\n'), /It publishes to people outside\./);
  const card = pane.drawnCard('claude', 'claude', 80)!;
  for (const b of card.buttons) assert.match(card.rows[card.buttonRow]!.text.slice(b.from - 1, b.to), new RegExp(`^\\[${b.key.toUpperCase()}\\]`));
  ask('medium');
  assert.match(text(80).join('\n'), /\[A\] Always/);
});

test('the message box talks to the agent; a slash, two slashes or an exclamation mark make it a command', () => {
  const known = new Set(['status', 'start', 'stop', 'git']);
  const to = (line: string, now = {}) => { const b = boxLine(line, 'claude', ['my-skill'], known, now); return `${b.to} ${b.line}`; };
  assert.equal(to('status of the build'), 'agent status of the build');
  assert.equal(to('stop using tabs'), 'agent stop using tabs');
  assert.equal(to('yes'), 'agent yes');
  assert.equal(to('yes', { asked: true }), 'pane yes');
  assert.equal(to('stop', { answering: true }), 'pane stop');
  assert.equal(to('123456', { running: true }), 'pane 123456', 'the answer a sign-in waits for');
  assert.equal(to('/session 2'), 'pane session 2');
  assert.equal(to('/diff a.ts'), 'pane diff a.ts');
  assert.equal(to('/my-skill now'), 'pane /my-skill now');
  assert.equal(to('/start web'), 'deck start web');
  assert.equal(to('/stop web'), 'deck stop web');
  assert.equal(to('/status'), 'pane /status', 'the agent’s own');
  assert.equal(to('//status'), 'deck status', 'OneCrew’s');
  assert.equal(to('!npm test'), 'deck !npm test');
  assert.equal(to('tab work'), 'deck tab work');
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

test('the details show the routes set for plan, implement and review, and nothing when none is set', () => {
  const { pane, store, s } = make();
  pane.toggle('info');
  const side = () => pane.rows('claude', 'claude', 120, 60, []).map((r) => r.info?.t.trimEnd() ?? '');
  assert.ok(!side().some((t) => /Stages/.test(t)), 'no stages are shown until one is set');
  store.save({ ...s, stages: { plan: 'claude:opus@work' } });
  const lines = side();
  assert.ok(lines.some((t) => /^Stages$/.test(t)));
  assert.ok(lines.some((t) => /plan\s+claude:opus@work/.test(t)));
  assert.ok(lines.some((t) => /implement\s+automatic/.test(t)));
  assert.ok(lines.some((t) => /review\s+automatic/.test(t)));
});

test('the panes open as they were left: the list hidden or shown, the details, and the folded group', async () => {
  const { store, pane } = make();
  assert.equal(store.layout(), null, 'nothing is written until a pane is changed');
  pane.toggle('info');
  pane.setSessions(false);
  const again = new AgentPane('.', store);
  assert.equal(again.sessionsOpen, false);
  assert.equal(again.infoOpen, true);
  again.setSessions(true);
  const client = { call: async () => ({}), root: '.' } as never;
  assert.match((await again.handle('sessions hide', 'claude', 'claude', client))!, /hidden/);
  assert.equal(new AgentPane('.', store).sessionsOpen, false, 'the sessions command is remembered too');
  writeFileSync(join(store.dir, 'layout.json'), '{"open":"yes"}');
  assert.equal(new AgentPane('.', store).sessionsOpen, true, 'a damaged file is ignored');
});
