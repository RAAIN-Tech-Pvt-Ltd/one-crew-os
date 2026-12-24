/** Screens that are drawn have no elements to list; they are tested from their pictures, and the record says so (#404). */
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { after, test } from 'node:test';
import type { Agent } from '../src/core/qa/agent.ts';
import { runCases } from '../src/core/qa/run.ts';
import { noWeb, qaWorkspace, standIn } from './fixtures/qa.ts';
import { PHONE_CASE, qaPhone, signInOnPhone } from './fixtures/qa-phone/index.ts';
import { qaWebApp } from './fixtures/qa-web-app/app.ts';

/** The middle of the red in a picture: all a vision model has to know for the board. */
function redIn(png: Buffer): { x: number; y: number } {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), size = png[25] === 6 ? 4 : 3, parts: Buffer[] = [];
  for (let at = 8; at < png.length;) { const n = png.readUInt32BE(at); if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + n)); at += n + 12; }
  const raw = inflateSync(Buffer.concat(parts)), row = width * size, now = Buffer.alloc(row), spots: [number, number][] = [];
  const up = Buffer.alloc(row);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)]!;
    for (let i = 0; i < row; i++) {
      const a = i >= size ? now[i - size]! : 0, b = up[i]!, c = i >= size ? up[i - size]! : 0, p = a + b - c, d = [a, b, c].map((n) => Math.abs(p - n)) as [number, number, number];
      const paeth = d[0] <= d[1] && d[0] <= d[2] ? a : d[1] <= d[2] ? b : c;
      now[i] = raw[y * (row + 1) + 1 + i]! + [0, a, b, (a + b) >> 1, paeth][filter]!;
    }
    for (let x = 0; x < width; x++) if (now[x * size]! > 140 && now[x * size + 1]! < 40 && now[x * size + 2]! < 40) spots.push([x, y]);
    now.copy(up);
  }
  assert.ok(spots.length, 'nothing red in the picture');
  const mean = (k: 0 | 1): number => Math.round(spots.reduce((s, p) => s + p[k], 0) / spots.length);
  return { x: mean(0), y: mean(1) };
}

/** An agent that sees pictures, as the vision model behind it would tell it where to press. */
const seeing = (work: (ask: (name: string, args?: object) => Promise<{ text: string; image?: Buffer; bad: boolean }>) => Promise<void>): Agent => async (o) => {
  await work(async (name, args = {}) => {
    const r = await fetch(o.server, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const { result } = (await r.json()) as { result: { isError?: boolean; content: { type: string; text?: string; data?: string }[] } }, image = result.content.find((c) => c.type === 'image')?.data;
    return { text: result.content.map((c) => c.text ?? '').join('\n'), bad: result.isError === true, ...(image ? { image: Buffer.from(image, 'base64') } : {}) };
  });
  return {};
};

const app = await qaWebApp();
after(() => app.close());
const BOARD = (more = ''): string => `name: Pressing the square lights it\ntarget: web\nstart: /board\nsteps:\n  - Press the square\nexpect:\n  - The square is lit\nchecks:\n  - title: Lit\n${more}`;

test('a drawn screen is tested from its picture, and the step is marked', { skip: noWeb }, async () => {
  const s = qaWorkspace({ url: app.url }, { board: BOARD('driver: vision\n'), found: BOARD() });
  const press = (says: boolean) => seeing(async (ask) => {
    assert.doesNotMatch((await ask('browser_snapshot')).text, /button|canvas "|square/i, 'the list of elements knows nothing of it');
    const at = redIn((await ask('browser_take_screenshot')).image!), click = () => ask('browser_mouse_click_xy', { element: 'the square', ...at });
    if (says) {
      const no = await click();
      assert.ok(no.bad && /say so with drawn first/.test(no.text), 'a picture is not the first thing to go by');
      await ask('drawn', { what: 'a square on a canvas' });
    }
    assert.equal((await click()).bad, false);
    await ask('step_done', { step: 1, worked: true, saw: 'It is green' });
    await ask('judge', { expectation: 1, met: true, saw: 'It is green' });
  });
  const [byCase, byStep] = await Promise.all([['board', false], ['found', true]].map(async ([id, says]) => (await runCases(s.deps(press(says as boolean)), id as string, s.cases.filter((c) => c.id === id))).cases[0]!));
  for (const c of [byCase!, byStep!]) {
    assert.equal(c.state, 'passed', c.reason);
    assert.equal(c.steps[0]!.vision, true);
    assert.match(c.steps[0]!.did.join(), /page\.mouse\./);
    assert.match(c.notes.join(), /not saved as a script: no words on the screen show "The square is lit"/);
  }
  assert.match(byStep!.notes.join(), /step 1 went by pictures: a square on a canvas/);
});

test('on a phone too, and only for the step that said so', { skip: process.platform === 'win32' }, async () => {
  const p = qaPhone('android', { cases: { coupon: PHONE_CASE('android') } });
  let first = '', later = '';
  const run = await runCases(p.deps(standIn(async (h) => {
    first = await h.call('tap_point', { x: 50, y: 50 });
    await signInOnPhone({ ...h, call: async (name, args) => { if (name === 'step_done' && args?.step === 2) later = await h.call('tap_point', { x: 1, y: 1 }); return h.call(name, args); } });
  }), { env: p.env }), 'coupon', p.cases);
  assert.equal(run.cases[0]!.state, 'passed', run.cases[0]!.reason);
  assert.match(first, /say so with drawn first/);
  assert.match(later, /say so with drawn first/);
  assert.ok(run.cases[0]!.steps.every((s) => !s.vision));
});
