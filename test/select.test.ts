import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cell } from '../src/ui/format.ts';
import { around, osc52, selectedText, span } from '../src/ui/select.ts';

const rows = ['+- web  RUNNING ----+', '| listening on 3000  |', '| ready in 2s        |', '+--------------------+'];

test('dragging over log rows reads as their text, without the panel around it', () => {
  assert.equal(selectedText(rows, { x: 3, y: 2 }, { x: 22, y: 3 }), 'listening on 3000\nready in 2s');
  assert.equal(selectedText(rows, { x: 3, y: 2 }, { x: 11, y: 2 }), 'listening');
  assert.equal(selectedText(rows, { x: 11, y: 2 }, { x: 3, y: 2 }), 'listening', 'dragged backwards');
  assert.equal(span(1, { x: 3, y: 2 }, { x: 5, y: 3 }, 22), null);
});

test('colour codes, tabs and returns in a log line cannot bend the screen', () => {
  assert.equal(cell('\u001b[31mred\u001b[0m\tx\r', 8), 'red  x  ');
});

test('a double click takes a word, a triple click the line, and the terminal is asked in its own way', () => {
  assert.deepEqual(around(rows, { x: 6, y: 2 }, 'word'), [{ x: 3, y: 2 }, { x: 11, y: 2 }]);
  assert.equal(selectedText(rows, ...around(rows, { x: 6, y: 2 }, 'line')!), 'listening on 3000');
  assert.equal(around(rows, { x: 2, y: 2 }, 'word'), null, 'blank space holds no word');
  assert.equal(osc52('hi'), '\u001b]52;c;aGk=\u0007');
});
