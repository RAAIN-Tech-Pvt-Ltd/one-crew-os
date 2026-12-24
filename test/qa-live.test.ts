/** Watching a run: its screen as it happens, for a signed-in viewer only, and gone when it is over (#397). */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { runCases } from '../src/core/qa/run.ts';
import { qaPageApi } from '../src/web/qa-page.ts';
import { WebHost } from '../src/web/server.ts';
import { ACCOUNTS, noWeb, qaWorkspace, SIGN_IN, signIn, standIn } from './fixtures/qa.ts';
import { qaWebApp } from './fixtures/qa-web-app/app.ts';

after(() => new Promise((r) => setTimeout(r, 250)));

test('a viewer gets the screen within two seconds, the stream ends with the run, and nobody else may open it', { skip: noWeb }, async (t) => {
  const app = await qaWebApp();
  const s = qaWorkspace({ url: app.url, accounts: ACCOUNTS }, { coupon: SIGN_IN() });
  const page = qaPageApi({ root: s.root, home: s.home });
  const host = new WebHost({ endpoints: page.endpoints, actions: page.actions, files: page.files, screens: page.screens });
  const started = await host.start();
  t.after(() => { app.close(); return host.stop(); });
  const base = `http://127.0.0.1:${started.port}`;
  const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual' });
  await login.arrayBuffer();
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

  let watched: Promise<{ first: number; pictures: number; ended: number }> | undefined, id = '', opened = 0;
  const watch = async (): Promise<{ first: number; pictures: number; ended: number }> => {
    const r = await fetch(`${base}/api/qa-live?run=${id}&case=coupon`, { headers: { cookie } });
    assert.match(r.headers.get('content-type')!, /^multipart\/x-mixed-replace/);
    let first = 0, all = Buffer.alloc(0);
    for await (const part of r.body!) { all = Buffer.concat([all, part as Buffer]); if (!first && all.includes(Buffer.from([0xff, 0xd8, 0xff]))) first = Date.now(); }
    return { first, pictures: all.toString('latin1').split('--frame\r\n').length - 1, ended: Date.now() };
  };
  const slow = standIn(async (h) => { opened = Date.now(); await new Promise((ok) => setTimeout(ok, 700)); await signIn(h); });
  const run = await runCases(s.deps(slow, { started: (r) => { id = r.id; watched = watch(); } }), 'coupon', s.cases);
  const over = Date.now(), seen = await watched!;
  assert.equal(run.cases[0]!.state, 'passed', run.cases[0]!.reason);
  assert.ok(seen.first - opened < 2000, `the first picture came ${seen.first - opened} ms after the page opened`);
  assert.ok(seen.pictures >= 2, `${seen.pictures} pictures`);
  assert.ok(seen.ended - over < 1500, 'it ends with the run');

  // Without a session there is no stream, no record and no evidence.
  const shot = run.cases[0]!.evidence.find((e) => e.step === 1 && e.kind === 'screenshot')!.file;
  for (const path of [`/api/qa-live?run=${id}&case=coupon`, `/api/qa-run?id=${id}`, `/api/qa-file/${id}/${shot}`]) {
    const no = await fetch(base + path);
    await no.arrayBuffer();
    assert.equal(no.status, 401, path);
  }
  const get = async (path: string) => { const r = await fetch(base + path, { headers: { cookie } }); return { status: r.status, type: r.headers.get('content-type'), body: Buffer.from(await r.arrayBuffer()) }; };
  assert.deepEqual([(await get(`/api/qa-file/${id}/${shot}`)).type], ['image/png']);
  assert.equal((await get(`/api/qa-file/${id}/coupon/video.mp4`)).type, 'video/mp4');
  assert.equal((await get(`/api/qa-file/${id}/run.json`)).status, 404, 'only what the record lists as evidence');
  assert.equal((await get(`/api/qa-file/${id}/..%2F..%2Fdrafts.json`)).status, 404);
  assert.equal((await get(`/api/qa-live?run=${id}&case=none`)).status, 404);
  assert.equal(((JSON.parse((await get(`/api/qa-run?id=${id}`)).body.toString()) as { summary: string }).summary), '1 passed, 0 failed');
});
