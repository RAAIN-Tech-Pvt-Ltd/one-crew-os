import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cell } from '../src/ui/format.ts';
import { areaAt, around, columns, osc52, placeIn, reversed, selectedText, span } from '../src/ui/select.ts';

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

const side = (l: string, m: string, r: string): string => `${l.padEnd(10)} │ ${m.padEnd(20)} │ ${r.padEnd(8)}`;
const screen = ['top', side('Sessions', 'the total is wrong', 'Model'), side('one', 'because the tax is', 'opus'), side('two', 'added twice', 'Used'), side('three', '', '4%'), side('', 'end', '')];

test('a selection stays in the column it began in', () => {
  const middle = areaAt(screen, { x: 20, y: 3 });
  assert.deepEqual([middle.x, middle.cols, middle.y, middle.rows], [14, 20, 2, 5]);
  const from = placeIn(middle, { x: 14, y: 2 }), to = placeIn(middle, { x: 200, y: 4 });
  assert.equal(selectedText(middle.text, from, to), 'the total is wrong\nbecause the tax is\nadded twice', 'also when the mouse leaves it');
  assert.equal(selectedText(middle.text, placeIn(middle, { x: 18, y: 4 }), placeIn(middle, { x: 1, y: 1 })), 'the total is wrong\nbecause the tax is\nadded');
  assert.deepEqual([areaAt(screen, { x: 2, y: 3 }).cols, areaAt(screen, { x: 40, y: 3 }).text[0]], [10, 'Model   ']);
  assert.deepEqual([areaAt(screen, { x: 2, y: 1 }).x, areaAt(['a │ b', 'c │ d'], { x: 1, y: 1 }).cols], [1, 5], 'a small table is not a column of the screen');
});

test('a wrapped line is copied as one line, and what is drawn around text is not copied', () => {
  const said = [{ text: '┌ ts', frame: 'all' as const }, { text: '│ const a =', frame: 2 }, { text: '│ 1;', frame: 2, join: ' ' }, { text: '└', frame: 'all' as const }, { text: 'one two' }, { text: '  three', frame: 2, join: ' ' }];
  assert.equal(selectedText(said, { x: 1, y: 1 }, { x: 40, y: 6 }), 'const a = 1;\none two three');
  assert.equal(selectedText(said, ...around(said, { x: 3, y: 5 }, 'line')!), 'one two three', 'a triple click takes the whole line');
});

test('wide characters are selected by the columns they take, and colors stay while marked', () => {
  assert.equal(columns('注文 a', 1, 4), '注文');
  assert.equal(selectedText(['注文合計'], { x: 3, y: 1 }, { x: 6, y: 1 }), '文合');
  assert.equal(reversed('\u001b[31mab\u001b[0mcd', 1, 3), '\u001b[31ma\u001b[7mb\u001b[0m\u001b[7mc\u001b[27md');
});
