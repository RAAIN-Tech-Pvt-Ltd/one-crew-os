/**
 * Cases on an iOS simulator through Maestro and on an iPhone through Appium (#399), with stand-ins for Apple's tools, both
 * drivers and the phones. The last test uses the real ones on a simulator that runs, and is skipped without them.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { discover, parseXctrace, select, type Discovery } from '../src/core/devices.ts';
import { liveFile } from '../src/core/qa/cast.ts';
import { missingForPhone } from '../src/core/qa/phone.ts';
import { runCases } from '../src/core/qa/run.ts';
import { QaRuns } from '../src/core/qa/runs.ts';
import { PHONE_CASE, qaPhone, signInOnPhone } from './fixtures/qa-phone/index.ts';
import { qaWorkspace, standIn } from './fixtures/qa.ts';

const posix = process.platform === 'win32' ? 'the stand-ins are shell scripts' : false;

test('the simulator is started, watched, and gives the right results', { skip: posix }, async () => {
  const p = qaPhone('ios', { online: false, cases: { coupon: PHONE_CASE('ios') } }), runs = new QaRuns(p.root, p.home);
  let live = false;
  const run = await runCases(p.deps(standIn(async (h) => {
    for (let i = 0; i < 40 && !live; i++) { live = existsSync(liveFile(runs.folder(runs.list()[0]!.id), 'coupon')); await new Promise((r) => setTimeout(r, 50)); }
    assert.match(await h.call('press', { key: 'Home' }), /./);
    await signInOnPhone(h);
  }), { env: p.env, platform: 'darwin' }), 'coupon', p.cases);
  const c = run.cases[0]!, s = p.state();
  assert.equal(c.state, 'passed', c.reason);
  assert.ok(live, 'its screen can be watched');
  assert.ok(['screenshot', 'screen', 'video', 'log'].every((k) => c.evidence.some((e) => e.kind === k)), c.notes.join('; '));
  for (const [i, want] of ['simctl boot AAAA-1111', 'simctl bootstatus', 'simctl install', 'simctl uninstall', 'simctl launch', 'simctl shutdown'].entries()) assert.ok(s.asked.some((a) => a.includes(want)), `${i} ${want}`);
  assert.equal(s.online, false);
  assert.ok(s.asked.some((a) => /simctl io AAAA-1111 recordVideo --codec=h264 --force /.test(a)));
  const video = c.evidence.find((e) => e.kind === 'video')!;
  assert.deepEqual(readFileSync(runs.folder(run.id, video.file)), readFileSync(new URL('fixtures/qa-phone/screen.mp4', import.meta.url)), 'the simulator\'s own recording');

  const bad = qaPhone('ios', { broken: true, recorder: false, cases: { coupon: PHONE_CASE('ios', 'start: shop://cart\n').replace('  - Sign in with the test user\n', '') } });
  const failed = (await runCases(bad.deps(standIn(async (h) => { await h.call('tap', { id: 'coupon' }); await h.call('type', { text: 'SAVE5' }); await h.call('tap', { text: 'Apply' }); await h.call('step_done', { step: 1, worked: true, saw: 'still $20' }); await h.call('judge', { expectation: 1, met: false, saw: '$20' }); }), { env: bad.env, platform: 'darwin' }), 'coupon', bad.cases)).cases[0]!;
  assert.equal(failed.state, 'failed', failed.reason);
  assert.ok(failed.evidence.some((e) => e.kind === 'video') || /ffmpeg/.test(failed.notes.join()), 'without one the pictures are the video');
  assert.equal(bad.state().online, true, 'a simulator that was on stays on');
});

test('without a Mac or Xcode it says what is missing and does not start', { skip: posix }, async () => {
  const said = async (platform: NodeJS.Platform, without?: string): Promise<string> => { const p = qaPhone('ios', { ...(without ? { without } : {}), cases: { coupon: PHONE_CASE('ios') } }), agent = standIn(signInOnPhone), run = await runCases(p.deps(agent, { env: p.env, platform }), 'coupon', p.cases); assert.equal(agent.asked, 0); assert.equal(run.cases[0]!.state, 'blocked'); return run.cases[0]!.reason!; };
  assert.match(await said('linux'), /it needs a Mac \(iOS simulators run on macOS with Xcode only\)/);
  assert.match(await said('darwin', 'xcrun'), /it needs Xcode \(install it from the App Store/);
});

test('a real iPhone goes through Appium, and its case needs no Maestro', { skip: posix }, async () => {
  assert.deepEqual(parseXctrace('== Devices ==\nMac (00006001-000A1B2C3D4E5F60)\nMy phone (26.1) (00008130-001A2B3C4D5E6F70)\n== Devices Offline ==\nOld (18.0) (00008101-001A2B3C4D5E6F70)\n== Simulators ==\niPhone 17 (26.1) (00008130-001A2B3C4D5E6F71)').map((d) => [d.name, d.state]), [['My phone (iOS 26.1)', 'online'], ['Old (iOS 18.0)', 'offline']]);
  const p = qaPhone('ios', { iphone: true, without: 'maestro', cases: { coupon: PHONE_CASE('ios') } });
  const found: Discovery = { devices: parseXctrace('== Devices ==\nTest phone (26.1) (00008130-001A2B3C4D5E6F70)'), missing: [], errors: [] };
  select(p.root, 'ios-device:00008130-001A2B3C4D5E6F70', found, p.home);
  const run = await runCases(p.deps(standIn(signInOnPhone), { env: p.env, platform: 'darwin' }), 'coupon', p.cases), c = run.cases[0]!;
  assert.equal(c.state, 'passed', c.reason);
  assert.match(p.state().asked.join('\n'), /"appium:udid":"00008130-001A2B3C4D5E6F70","appium:bundleId":"dev\.acme\.shop","appium:noReset":true/);
  assert.match(c.notes.join(' '), /kept the data it had.*log of a real iPhone is not kept/);
  assert.ok(c.evidence.some((e) => e.kind === 'video'), c.notes.join('; '));
  assert.match(missingForPhone('ios', { PATH: '' }, 'darwin', true).map((m) => m.what).join(), /Xcode,Appium$/);
});

const real = process.platform === 'darwin' ? discover().devices.find((d) => d.kind === 'simulator' && d.state === 'online') : undefined;
test('a real simulator', { skip: real && !missingForPhone('ios', process.env).length ? false : 'no iOS simulator is running here, or Maestro is not installed' }, async () => {
  const s = qaWorkspace({ ios: { app: 'com.apple.Preferences' } }, { settings: 'name: Settings opens\ntarget: ios\nsteps:\n  - Look at the first screen\nexpect:\n  - It is the Settings app\nchecks:\n  - text: General\n' });
  const run = await runCases({ ...s.deps(standIn(async (h) => { await h.call('screen'); await h.call('step_done', { step: 1, worked: true, saw: 'Settings' }); await h.call('judge', { expectation: 1, met: true, saw: 'General' }); })), home: mkdtempSync(join(tmpdir(), 'qa-real-')) }, 'settings', s.cases);
  assert.equal(run.cases[0]!.state, 'passed', run.cases[0]!.reason);
});
