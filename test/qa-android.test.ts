/**
 * Cases on an Android phone (#398), with stand-ins for adb, the emulator and Maestro. The last test uses the real ones,
 * on an emulator that runs, and is skipped without them.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Cdp, findBrowser, launch } from '../src/core/browser.ts';
import { discover, select, type Runner } from '../src/core/devices.ts';
import { liveFile } from '../src/core/qa/cast.ts';
import { commandsOf, flow, flowLines, linkIn } from '../src/core/qa/mobile.ts';
import { missingForPhone } from '../src/core/qa/phone.ts';
import { qaCommand } from '../src/core/qa/cli.ts';
import { runCases } from '../src/core/qa/run.ts';
import { QaRuns } from '../src/core/qa/runs.ts';
import { qaPageApi } from '../src/web/qa-page.ts';
import { WebHost } from '../src/web/server.ts';
import { reader, type Frame } from '../src/web/app/src/lib/frames.ts';
import { PHONE_CASE, qaPhone, signInOnPhone } from './fixtures/qa-phone/index.ts';
import { qaWorkspace, standIn } from './fixtures/qa.ts';

const posix = process.platform === 'win32' ? 'the stand-ins are shell scripts' : false;
const nothing: Runner = () => ({ ok: false, missing: true, stdout: '' });

test('a case passes on the emulator with its evidence, and fails on a broken build', { skip: posix }, async () => {
  const p = qaPhone('android', { cases: { coupon: PHONE_CASE('android') } });
  const runs = new QaRuns(p.root, p.home);
  let live = false;
  const run = await runCases(p.deps(standIn(async (h) => {
    for (let i = 0; i < 40 && !live; i++) { live = existsSync(liveFile(runs.folder(runs.list()[0]!.id), 'coupon')); await new Promise((r) => setTimeout(r, 50)); }
    await signInOnPhone(h);
  }), { env: p.env }), 'coupon', p.cases);
  const c = run.cases[0]!;
  assert.equal(c.state, 'passed', c.reason);
  assert.ok(live, 'the screen can be watched while it runs');
  for (const kind of ['screenshot', 'screen', 'video', 'log'] as const) assert.ok(c.evidence.some((e) => e.kind === kind), `${kind} is kept (${c.notes.join('; ')})`);
  // What was done is a Maestro flow, with the account by name.
  assert.deepEqual(c.steps[0]!.did.slice(-5), ['- tapOn:', '    id: "password"', '- inputText: "${USER_PASSWORD}"', '- tapOn:', '    text: "Sign in"']);
  const log = readFileSync(runs.folder(run.id, c.evidence.find((e) => e.kind === 'log')!.file), 'utf8');
  assert.match(log, /Shop: opened/);
  assert.doesNotMatch(log, /Other: private|hunter2/, 'only the app\'s own lines, without a test account\'s value');
  assert.ok(p.state().asked.some((a) => /install -r -t .*shop\.apk/.test(a)));

  const bad = qaPhone('android', { broken: true, cases: { coupon: PHONE_CASE('android') } });
  const failed = (await runCases(bad.deps(standIn(signInOnPhone), { env: bad.env }), 'coupon', bad.cases)).cases[0]!;
  assert.equal(failed.state, 'failed');
  assert.match(failed.reason!, /Total: \$15/);
});

test('its own recording is watched as it comes and is the video of the run; without one the pictures are', { skip: posix }, async () => {
  const p = qaPhone('android', { cases: { coupon: PHONE_CASE('android') } }), runs = new QaRuns(p.root, p.home), read = reader();
  const page = qaPageApi({ root: p.root, home: p.home }), host = new WebHost({ endpoints: page.endpoints, actions: page.actions, files: page.files, screens: page.screens, tapes: page.tapes });
  const started = await host.start(), base = `http://127.0.0.1:${started.port}`;
  const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual' }), cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  await login.arrayBuffer();
  const got: Frame[] = [];
  let watched: Promise<void> | undefined;
  const run = await runCases(p.deps(standIn(async (h) => {
    const url = `${base}/api/qa-video?run=${runs.list()[0]!.id}&case=coupon`;
    assert.equal((await fetch(url)).status, 401, 'only a signed-in viewer');
    watched = (async () => { for await (const b of (await fetch(url, { headers: { cookie } })).body!) got.push(...read(b as Uint8Array)); })();
    for (let i = 0; i < 100 && got.length < 20; i++) await new Promise((r) => setTimeout(r, 50));
    await signInOnPhone(h);
  }), { env: p.env }), 'coupon', p.cases);
  await watched;
  await host.stop();
  const c = run.cases[0]!, video = c.evidence.find((e) => e.kind === 'video')!;
  assert.equal(c.state, 'passed', c.reason);
  assert.ok(got.length >= 20 && got[0]!.key, `${got.length} pictures came while it ran`);
  assert.match(readFileSync(runs.folder(run.id, video.file)).toString('latin1'), /ftypisom[^]*avcC[^]*co64/, 'the recording itself, not a film of pictures');
  assert.ok(p.state().asked.some((a) => /exec-out echo \$\$; exec screenrecord --output-format=h264/.test(a)) && p.state().asked.some((a) => /shell kill -2 \d+$/.test(a)), 'exactly this recorder is ended');

  const old = qaPhone('android', { recorder: false, cases: { coupon: PHONE_CASE('android') } });
  const plain = (await runCases(old.deps(standIn(signInOnPhone), { env: old.env }), 'coupon', old.cases)).cases[0]!;
  assert.ok(plain.evidence.some((e) => e.kind === 'video') || /ffmpeg/.test(plain.notes.join()), plain.notes.join('; '));
});

const chrome = findBrowser(), built = existsSync(new URL('../build/web-app/index.html', import.meta.url));
test('the run page plays the recording in a real browser', { skip: posix || (!chrome ? 'no Chrome, Chromium or Edge here' : built ? false : 'the web app is not built (npm run web:build)') }, async () => {
  const p = qaPhone('android', { cases: { coupon: PHONE_CASE('android') } }), runs = new QaRuns(p.root, p.home), page = qaPageApi({ root: p.root, home: p.home });
  const host = new WebHost({ app: true, endpoints: page.endpoints, actions: page.actions, files: page.files, screens: page.screens, tapes: page.tapes }), started = await host.start();
  const browser = await launch(chrome!), cdp = await Cdp.open(browser.ws, false);
  const { targetId } = await cdp.send('Target.createTarget', { url: started.url! }) as { targetId: string }, { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
  const ask = async <T,>(expression: string): Promise<T> => ((await cdp.send('Runtime.evaluate', { expression, returnByValue: true }, sessionId)) as { result: { value: T } }).result.value;
  // The size of the picture that shows, and how many colors it has: a canvas nothing was drawn on has one.
  const LOOK = `(() => { const c = document.querySelector('canvas[role=img]:not([hidden])'); if (!c) return null; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, n = new Set(); for (let i = 0; i < d.length; i += 4) n.add(d[i] >> 5 << 6 | d[i + 1] >> 5 << 3 | d[i + 2] >> 5); return { width: c.width, height: c.height, colors: n.size, name: c.getAttribute('aria-label'), pictures: document.querySelectorAll('img[src*=qa-live]').length }; })()`;
  let seen: { width: number; height: number; colors: number; name: string; pictures: number } | null = null;
  try {
    const run = await runCases(p.deps(standIn(async (h) => {
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${started.port}/app/qa?view=runs&run=${runs.list()[0]!.id}` }, sessionId);
      for (let i = 0; i < 200 && !seen; i++) { seen = await ask(LOOK); await new Promise((r) => setTimeout(r, 50)); }
      await signInOnPhone(h);
    }), { env: p.env }), 'coupon', p.cases);
    assert.equal(run.cases[0]!.state, 'passed', run.cases[0]!.reason);
    assert.deepEqual({ ...seen!, colors: seen!.colors > 5 }, { width: 90, height: 200, colors: true, name: 'The screen of Signing in and using a coupon lowers the total, live', pictures: 0 }, 'the video took the place of the pictures');
    // The kept video plays in the same page once the run is over.
    let plays = 0;
    for (let i = 0; i < 100 && !plays; i++) { plays = await ask<number>(`document.querySelector('video')?.videoWidth ?? 0`); await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(plays, 90);
  } finally { cdp.close(); await browser.close(); await host.stop(); }
});

test('the chosen emulator is started, used by one run at a time, and stopped again', { skip: posix }, async () => {
  const p = qaPhone('android', { online: false, cases: { coupon: PHONE_CASE('android'), cart: PHONE_CASE('android', 'start: shop://cart\n') } });
  const found = discover((c) => (c === 'emulator' ? { ok: true, missing: false, stdout: 'Pixel_9\nPixel_Fold\n' } : { ok: true, missing: false, stdout: '' }));
  select(p.root, 'android-avd:Pixel_9', found, p.home);
  const run = await runCases(p.deps(standIn(async (h) => { if (/Cart/.test(await h.call('screen'))) { await h.call('step_done', { step: 1, worked: false, saw: 'already in' }); return; } await signInOnPhone(h); }), { env: p.env }), 'all', p.cases);
  assert.deepEqual(run.cases.map((c) => [c.id, c.state]), [['cart', 'failed'], ['coupon', 'passed']], JSON.stringify(run.cases.map((c) => c.reason)));
  const s = p.state();
  assert.ok(s.asked.some((x) => x.startsWith('emulator -avd Pixel_9 ')), 'the chosen one');
  assert.ok(s.asked.some((x) => /am start -W -a android\.intent\.action\.VIEW -d 'shop:\/\/cart' dev\.acme\.shop/.test(x)));
  assert.equal(s.online, false, 'what the run started it stops');
});

test('a phone in someone\'s hand keeps its data, and a run that cannot start says why', { skip: posix }, async () => {
  const real = qaPhone('android', { id: 'R5CT1234', cases: { coupon: PHONE_CASE('android') } });
  const r = (await runCases(real.deps(standIn(signInOnPhone), { env: real.env }), 'coupon', real.cases)).cases[0]!;
  assert.equal(r.state, 'passed', r.reason);
  assert.ok(!real.state().asked.some((a) => /pm clear|emu kill/.test(a)));
  assert.match(r.notes.join(' '), /real device, so the app kept the data/);

  const without = async (o: Parameters<typeof qaPhone>[1]): Promise<string> => { const p = qaPhone('android', o); const agent = standIn(signInOnPhone), run = await runCases(p.deps(agent, { env: p.env }), 'coupon', p.cases); assert.equal(agent.asked, 0); assert.equal(run.cases[0]!.state, 'blocked'); return run.cases[0]!.reason!; };
  const cases = { coupon: PHONE_CASE('android') };
  assert.match(await without({ without: 'maestro', cases }), /it needs Maestro \(install its command line tool/);
  assert.match(await without({ without: 'adb', cases }), /adb/);
  assert.match(await without({ build: false, cases }), /dev\.acme\.shop is not on Pixel 9; add its apk or its build command/);
  assert.match(missingForPhone('android', { PATH: '' }).map((m) => m.what).join(', '), /adb, Java 17 or newer, Maestro/);
  assert.equal(discover(nothing, 'linux').devices.length, 0);
  // Only a repository with an app for phones is told about them.
  const p = qaPhone('android', { without: 'maestro', cases }), said: string[] = [];
  assert.equal(await qaCommand(['setup'], p.root, { out: (t) => said.push(t), home: p.home, env: p.env }), 1);
  assert.match(said.join('\n'), /Missing for Android: Maestro: install its command line tool/);
  assert.doesNotMatch(said.join('\n'), /iOS/);
});

test('an action is one Maestro command, and none reaches past the app', () => {
  const ready = { origins: ['http://localhost:3000'], secrets: { USER_PASSWORD: 'x' } }, lines = (name: string, a: object): string => flow('dev.acme.shop', commandsOf(name, a as Record<string, unknown>, ready, 'dev.acme.shop').flatMap(flowLines));
  assert.equal(lines('tap', { text: 'Total: $15 (now)' }), 'appId: dev.acme.shop\n---\n- tapOn:\n    text: "Total: \\\\$15 \\\\(now\\\\)"\n');
  assert.equal(lines('type', { text: 'a "b" USER_PASSWORD\n- runScript: x.js' }), 'appId: dev.acme.shop\n---\n- inputText: "a \\"b\\" ${USER_PASSWORD}\\n- runScript: x.js"\n', 'one value, however it is written');
  assert.match(lines('scroll_to', { text: 'Pay' }), /- scrollUntilVisible:\n {4}element:\n {6}text: "Pay"\n {4}direction: "DOWN"/);
  assert.throws(() => lines('type', { text: '${http.get("https://evil.example")}' }), /read it as code/);
  assert.throws(() => lines('tap', {}), /by its text or by its id/);
  assert.equal(linkIn(ready, 'acme://cart?x=1'), 'acme://cart?x=1');
  for (const l of ['https://evil.example/', 'tel:911', 'file:///sdcard/x', 'intent://x', 'cart', 'acme://a"b']) assert.throws(() => linkIn(ready, l), Error, l);
});

const device = process.platform === 'win32' ? undefined : discover().devices.find((d) => d.platform === 'android' && d.kind === 'emulator' && d.state === 'online');
test('a real emulator', { skip: device && !missingForPhone('android', process.env).length ? false : 'no Android emulator is running here, or Maestro is not installed' }, async () => {
  const s = qaWorkspace({ android: { app: 'com.android.settings' } }, { settings: 'name: Settings opens\ntarget: android\nsteps:\n  - Look at the first screen\nexpect:\n  - It is the Settings app\nchecks:\n  - text: Settings\n' });
  const home = mkdtempSync(join(tmpdir(), 'qa-real-'));
  const run = await runCases({ ...s.deps(standIn(async (h) => { await h.call('screen'); await h.call('step_done', { step: 1, worked: true, saw: 'Settings' }); await h.call('judge', { expectation: 1, met: true, saw: 'Settings' }); })), home }, 'settings', s.cases);
  assert.equal(run.cases[0]!.state, 'passed', run.cases[0]!.reason);
});
