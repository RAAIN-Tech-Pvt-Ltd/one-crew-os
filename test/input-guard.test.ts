// Mouse reports and terminal answers whose escape arrives apart from the rest are not typed into the deck's input.
import assert from 'node:assert/strict';
import { emitKeypressEvents } from 'node:readline';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { inputGuard, mouseReader } from '../src/ui/tabs.ts';

type Key = { name?: string; sequence?: string };

/** Feeds the chunks through Node's own key reader, as the deck reads stdin, with a pause between reads. */
async function through(chunks: string[], gapMs: number, o: { holdMs?: number; lateMs?: number } = {}): Promise<{ typed: string; escapes: number; clicks: { button: number; x: number; y: number; release: boolean }[] }> {
  const input = new PassThrough();
  emitKeypressEvents(input, { escapeCodeTimeout: 50 } as never);
  let typed = '';
  let escapes = 0;
  const clicks: { button: number; x: number; y: number; release: boolean }[] = [];
  const mouse = mouseReader();
  // What the deck does with a key: a mouse report goes to the mouse, Esc is Esc, anything else is typed.
  const guard = inputGuard((str, key: Key | undefined) => {
    const click = mouse.take(str, key?.sequence);
    if (click !== 'no') { if (click && click !== 'more') clicks.push(click); return; }
    if (key?.name === 'escape') { escapes++; return; }
    typed += str ?? '';
  }, o);
  input.on('keypress', guard.take);
  for (const c of chunks) { input.write(c); await new Promise((r) => setTimeout(r, gapMs)); }
  await new Promise((r) => setTimeout(r, (o.holdMs ?? 150) + (o.lateMs ?? 1000) + 50));
  return { typed, escapes, clicks };
}

test('a scroll whose escape came in a read of its own is a scroll, not text in the input', async () => {
  // Without the guard Node reads this as Esc, then "[<65;12;44M" as typed characters.
  const r = await through(['\u001b', '[<65;12;44M'], 80);
  assert.equal(r.typed, '');
  assert.equal(r.escapes, 0, 'no Esc reaches the deck either, so a question is not cancelled by scrolling');
  assert.deepEqual(r.clicks, [{ button: 65, x: 12, y: 44, release: false }]);
});

test('the same report split anywhere else, and several scrolls in a row, are read whole', async () => {
  const r = await through(['\u001b', '[<6', '4;1', '2;44M\u001b', '[<64;12;44M'], 80);
  assert.equal(r.typed, '');
  assert.equal(r.clicks.length, 2);
  assert.ok(r.clicks.every((c) => c.button === 64));
});

test('the older mouse form and terminal answers are kept out of the text', async () => {
  const r = await through(['\u001b[Ma,5', '\u001b', '[M`!!', '\u001b', '[?1;2c', '\u001b', '[12;40R', 'hi'], 80);
  assert.equal(r.typed, 'hi');
  assert.deepEqual(r.clicks.map((c) => c.button), [65, 64], 'the wheel is read from the older form too');
});

test('a plain Esc, Esc then typing, and ordinary keys still arrive as they were pressed', async () => {
  const plain = await through(['\u001b'], 10);
  assert.equal(plain.escapes, 1, 'a lone Esc is passed on once its moment has passed');
  const then = await through(['\u001b', 'x', 'yz'], 80);
  assert.deepEqual([then.escapes, then.typed], [1, 'xyz']);
  const bracket = await through(['\u001b', '[', 'abc'], 80);
  assert.deepEqual([bracket.escapes, bracket.typed], [1, '[abc'], 'a [ typed after Esc is still typed');
  const report = await through(['\u001b[<0;3;4M', '\u001b[<0;3;4m', 'ok'], 10);
  assert.deepEqual([report.typed, report.clicks.length], ['ok', 2], 'a report read in one piece is untouched');
});

test('a report that arrives after the Esc was already passed on is still kept out of the text', async () => {
  const r = await through(['\u001b', '[<65;12;44M'], 300, { holdMs: 100, lateMs: 1000 });
  assert.equal(r.typed, '');
  assert.equal(r.escapes, 1);
  assert.equal(r.clicks.length, 1);
});
