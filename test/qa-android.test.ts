/**
 * Cases on an Android phone (#398), with stand-ins for adb, the emulator and Maestro. The last test uses the real ones,
 * on an emulator that runs, and is skipped without them.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { discover, select, type Runner } from '../src/core/devices.ts';
import { liveFile } from '../src/core/qa/cast.ts';
import { commandsOf, flow, flowLines, linkIn } from '../src/core/qa/mobile.ts';
import { missingForPhone } from '../src/core/qa/phone.ts';
import { qaCommand } from '../src/core/qa/cli.ts';
import { runCases } from '../src/core/qa/run.ts';
import { QaRuns } from '../src/core/qa/runs.ts';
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
