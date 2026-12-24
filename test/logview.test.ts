import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moveView, openView, showView } from '../src/ui/logview.ts';

const lines = Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`);

test('scrolling reaches lines far older than the tail, holds still while output arrives, and End follows', () => {
  let view = openView('web', lines, 20)!;
  for (let i = 0; i < 100; i++) view = moveView(view, -20, 20)!;
  assert.equal(showView(view, 20).lines[0], 'line 2961');
  view.newer += 7;
  assert.match(showView(view, 20).status, /7 new line\(s\) below/);
  assert.equal(showView(view, 20).lines[0], 'line 2961', 'the view did not move');
  let at: typeof view | null = view;
  for (let i = 0; i < 300 && at; i++) at = moveView(at, 20, 20);
  assert.equal(at, null, 'passing the end follows the output again');
  assert.equal(moveView(openView('web', lines, 20), -99999, 20)!.top, 0);
});
