import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splash } from '../src/ui/splash.ts';
import * as mark from '../src/ui/mark.ts';
import { colorEnabled, setColor } from '../src/ui/ansi.ts';

test('the loading screen shows the logo and the product, and leaves the terminal as it found it', () => {
  let out = '';
  const down = splash({ isTTY: true, rows: 30, columns: 100, write: (t: string) => { out += t; return true; } } as never);
  down();
  down();
  const plain = out.replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '|');
  assert.match(plain, /╲ {2}━━━ ● [\s\S]*❯ ━━ ●[\s\S]*╱ {2}━━━ ● [\s\S]*OneCrew OS/);
  assert.match(plain, /by RAAIN Tech Pvt\. Ltd\./, 'the company is named as the maker');
  assert.equal(out.split('\u001b[?1049l').length, 2, 'taken down once');
});

test('the logo\'s dots light one after another while it loads, and a still screen lights none', () => {
  const { markCell } = mark;
  setColor(true);
  try {
    const lit = [0, 1, 2].map((row) => markCell(row, row).ansi);
    const plain = [0, 1, 2].map((row) => markCell(row).ansi);
    for (const row of [0, 1, 2]) assert.notEqual(lit[row], plain[row], `the dot of row ${row} lights`);
    assert.equal(markCell(0, 1).ansi, plain[0], 'only the lit row changes');
  } finally { setColor(colorEnabled()); }
});

test('where the terminal draws images, the logo image itself lights its dots in turn, sent only when the light moves', async () => {
  const { SIXELS_LIT } = await import('../src/ui/brand-data.ts');
  let out = '';
  const down = splash({ isTTY: true, rows: 30, columns: 100, write: (t: string) => { out += t; return true; } } as never, { sixel: true, cell: { width: 10, height: 20 } });
  // Twelve frames of 90 ms: each dot lit for three, then a beat with none.
  await new Promise((r) => setTimeout(r, 90 * 13));
  down();
  const sent = [...out.matchAll(/\u001bP[\s\S]*?\u001b\\/g)].map((m) => m[0]);
  const side = Number(Object.keys(SIXELS_LIT).find((k) => SIXELS_LIT[Number(k)]!.includes(sent[0]!)));
  assert.ok(side, 'the first image is a lit frame');
  const frames = SIXELS_LIT[side]!;
  for (const lit of frames) assert.ok(sent.includes(lit), 'every dot is lit in turn');
  assert.ok(sent.length < 10, `an image is sent when the light moves, not every frame (${sent.length} sent)`);
});
