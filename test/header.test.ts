import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hintLine } from '../src/core/agentpane/pane.ts';
import { whereBadge } from '../src/core/places.ts';
import { setColor } from '../src/ui/ansi.ts';
import { headerRow } from '../src/ui/header.ts';

const status = { root: '/w/shop', git: { branch: 'dev', ahead: 0, behind: 0, total: 3 } } as never;
const text = (width: number, where = whereBadge({}), scope = '') => headerRow({ status, where, scope }, width).map((s) => s.t).join('');

test('one row names the product, where it runs, the repository, its branch and what changed', () => {
  setColor(false);
  try {
    const wide = text(140);
    assert.match(wide, /^ OneCrew OS {2}\[Local\] {2}shop · dev · 3 changed +Ctrl\+K search {3}open web ↗ {3}◐ system $/);
    assert.equal(wide.length, 140);
    assert.match(text(140, whereBadge({ connectedTo: 'https://crew.acme.dev' })), /\[Local · connected to crew\.acme\.dev\]/);
    assert.match(text(80, whereBadge({ connectedTo: 'https://crew.acme.dev' })), /\[Connected\]/, 'a narrow screen says it in a word');
    assert.match(text(140, whereBadge({ server: 'https://crew.acme.dev' })), /\[Server · crew\.acme\.dev\]/);
    for (const width of [40, 60, 80, 100, 200]) assert.ok(text(width).length <= width, `${width} columns`);
  } finally { setColor(true); }
});

test('with colour the badge is filled, each kind in its own, and takes the same width', () => {
  const badge = (where: ReturnType<typeof whereBadge>) => headerRow({ status, where }, 140)[1]!;
  try {
    setColor(true);
    const filled = [whereBadge({}), whereBadge({ connectedTo: 'https://a.b' }), whereBadge({ server: 'https://a.b' })].map(badge);
    assert.equal(new Set(filled.map((b) => /\u001b\[([\d;]+)m/.exec(b.ansi!)![1])).size, 3);
    setColor(false);
    assert.equal(badge(whereBadge({})).t.length, filled[0]!.t.length);
    assert.equal(badge(whereBadge({})).ansi, undefined);
  } finally { setColor(true); }
});

test('the hints under the input are whole: what does not fit is left out from the end', () => {
  const help = ' Type to search  |  PageUp and PageDown move  |  Enter runs the line  |  Esc goes back';
  assert.equal(hintLine(help, 200), help);
  assert.equal(hintLine(help, help.length - 3), ' Type to search  |  PageUp and PageDown move  |  Enter runs the line');
  assert.equal(hintLine(' One hint with no end', 10), ' One hint…');
});
