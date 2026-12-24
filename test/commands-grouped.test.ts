import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandList } from '../src/ui/commands.ts';
import { commandRows, lastOffset } from '../src/ui/commands-tab.ts';
import { moveView } from '../src/ui/logview.ts';

const all = commandList();

test('every command sits under a heading of the help, and the list and a search are shown by group', () => {
  assert.deepEqual(all.filter((c) => c.group === 'Other'), []);
  assert.ok(new Set(all.map((c) => c.group)).size >= 5);
  const rows = commandRows(all, {}, 'all', '', 500);
  assert.match(rows[2]!.text, /^ Projects \(\d+\)$/);
  const found = commandRows(all, {}, 'all', 'log', 500, 0, 1000).slice(2);
  assert.equal(found[0]!.color, 'cyan');
  for (const r of found) if (r.color === 'gray') assert.match(r.text, /log/i);
  assert.ok(found.filter((r) => r.color === 'cyan').length > 1, 'matches stay under their own groups');
});

test('a page inside a group names it, and scrolling stops at the end', () => {
  const rows = commandRows(all, {}, 'all', '', 12, 4);
  assert.match(rows[2]!.text, /\(continued\)$/);
  const end = lastOffset(all, 'all', '', 12);
  assert.deepEqual(commandRows(all, {}, 'all', '', 12, end + 50), commandRows(all, {}, 'all', '', 12, end));
});

test('an answer stays open at its end; a project\'s output goes back to following', () => {
  const view = { name: 'x', lines: ['a', 'b', 'c'], top: 1, newer: 0 };
  assert.equal(moveView(view, 1, 2), null);
  assert.deepEqual(moveView({ ...view, answer: true }, 1, 2), { ...view, answer: true });
});
