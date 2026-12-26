// One list of places makes the terminal's menu, the web app's sidebar and both searches.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { atPath, atScreen, PLACE_IDS, PLACES, whereBadge } from '../src/core/places.ts';
import { finderRows, findItems, type Findable } from '../src/ui/finder.ts';
import { MENU_WIDTH, menuRows, menuWidth } from '../src/ui/menu.ts';

test('seven places in one order, each part with a page in the web app and a screen in the terminal', () => {
  assert.deepEqual(PLACES.map((p) => p.id), [...PLACE_IDS]);
  assert.deepEqual(PLACES.map((p) => p.title), ['Inbox', 'Agents', 'Work', 'Projects', 'Code', 'Company', 'Settings']);
  for (const p of PLACES) {
    assert.ok(p.parts.length >= 1 && p.parts.length <= 6, p.title);
    for (const x of p.parts) assert.ok(x.path && x.screen !== undefined, `${p.title} > ${x.title}`);
  }
  const paths = PLACES.flatMap((p) => p.parts.map((x) => x.path));
  assert.equal(new Set(paths).size, paths.length, 'no page is in two places');
});

test('a page and a screen each know their place', () => {
  assert.equal(atPath('/people')?.place.id, 'company');
  assert.equal(atPath('/nowhere'), undefined);
  assert.equal(atScreen('+git')?.part.id, 'changes');
  assert.equal(atScreen('+git', 'pr list')?.part.id, 'pulls');
  assert.equal(atScreen('+git', 'git branches')?.part.id, 'changes', 'a command shown under a part keeps that part marked');
  assert.equal(atScreen('+quality', 'audit')?.part.id, 'checks');
  assert.equal(atScreen('+roles', 'inbox --all')?.place.id, 'company');
});

test('the menu marks the open place, shows what waits, and leaves a narrow screen to the page', () => {
  const rows = menuRows('code', { inbox: { text: '3', color: 'yellow' } }, 24);
  const text = rows.map((r) => r.segs.map((s) => s.t).join(''));
  assert.equal(rows.length, 24);
  assert.ok(text.every((t) => t.length === MENU_WIDTH), 'every row is as wide as the menu');
  assert.match(text.find((t) => t.includes('Inbox'))!, /3 │$/);
  assert.deepEqual(text.filter((t) => t.includes('▸')).map((t) => t.replace('│', '').trim()), ['▸ Code']);
  assert.equal(menuRows('inbox', {}, 8).filter((r) => r.id).length, 7, 'a short screen still has every place');
  assert.equal(menuWidth(80), 0);
  assert.equal(menuWidth(120), MENU_WIDTH);
});

test('the search puts the closest name first and lists commands only for what is typed', () => {
  const items: Findable[] = [
    { kind: 'place', label: 'Work' }, { kind: 'place', label: 'Work: Runs', words: 'agent runs' },
    { kind: 'project', label: 'web' }, { kind: 'command', label: 'run <task>', fill: 'run ' },
  ];
  assert.deepEqual(findItems(items, '').map((x) => x.label), ['Work', 'Work: Runs', 'web']);
  assert.equal(findItems(items, 'run')[0]!.label, 'run <task>');
  assert.deepEqual(findItems(items, 'agent runs').map((x) => x.label), ['Work: Runs']);
  assert.deepEqual(findItems(items, 'zzz'), []);
  const rows = finderRows(findItems(items, ''), '', 1, 90, 12);
  assert.equal(rows.length, 12);
  assert.match(rows.find((r) => r.at === 1)!.segs.map((s) => s.t).join(''), /▸ Go to +Work: Runs/);
  assert.ok(finderRows([], 'zzz', 0, 40, 8).some((r) => r.segs.some((s) => /Nothing matches/.test(s.t))));
});

test('the badge says where the product runs, each kind its own', () => {
  const [local, connected, server] = [whereBadge({}), whereBadge({ connectedTo: 'https://crew.acme.dev' }), whereBadge({ server: 'https://crew.acme.dev' })];
  assert.deepEqual([local.label, connected.label, server.label], ['Local', 'Local · connected to crew.acme.dev', 'Server · crew.acme.dev']);
  assert.equal(new Set([local.kind, connected.kind, server.kind]).size, 3);
});
