import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SIXELS } from '../src/ui/brand-data.ts';
import { askGraphics, handedOver, handOver, pickImage, readReply, replyFilter } from '../src/ui/sixel.ts';

test('the logo image is drawn only for a terminal that says it can, sized to three rows', async () => {
  assert.deepEqual(readReply('\u001b[6;20;9t\u001b[?61;4;6;22c'), { sixel: true, cell: { height: 20, width: 9 } });
  assert.equal(readReply('\u001b[?61;6;22c')!.sixel, false);
  assert.equal(readReply('half a reply'), null);
  assert.equal((await askGraphics({ ONECREW_LOGO: 'text' })).sixel, false);
  assert.equal(pickImage(SIXELS, { width: 9, height: 20 }).columns, 7);
  for (const s of Object.values(SIXELS)) assert.ok(s.startsWith('\u001bP0;1;0q') && s.endsWith('\u001b\\'));
});

test('an answer that arrives late is swallowed, not typed', () => {
  const swallow = replyFilter();
  assert.equal(swallow(undefined, '\u001b[?'), true);
  for (const ch of '61;4;52c') assert.equal(swallow(ch, ch), true, ch);
  assert.equal(swallow('s', 's'), false);
});

test('a reload hands the new process what the terminal already answered', () => {
  const g = { sixel: true, cell: { width: 10, height: 22 } };
  assert.deepEqual(handedOver(handOver(g)), g);
  assert.equal(handedOver('nonsense'), null);
});
