// Device discovery from recorded tool output: no phone or emulator is needed.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { devicesCommand, parseAdb, parseAvds, parseSimctl, type Runner } from '../src/core/devices.ts';

const ADB = `List of devices attached
R58M12ABCDE            device usb:1-1 product:beyond1 model:SM_G973F device:beyond1 transport_id:3
192.168.1.20:5555      device product:raven model:Pixel_6_Pro device:raven transport_id:5
adb-XYZ123-aBcDeF._adb-tls-connect._tcp device product:husky model:Pixel_8_Pro device:husky transport_id:7
emulator-5554          device product:sdk_gphone64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:1
0123456789ABCDEF       unauthorized usb:1-2 transport_id:9
ZX1G22NOPE             offline transport_id:2
`;
const SIMCTL = JSON.stringify({
  devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-17-5': [
      { name: 'iPhone 15', udid: 'AAAA-1111', state: 'Booted', isAvailable: true },
      { name: 'iPhone SE', udid: 'BBBB-2222', state: 'Shutdown', isAvailable: true },
      { name: 'Broken', udid: 'CCCC-3333', state: 'Shutdown', isAvailable: false },
    ],
  },
});

const fake = (outputs: Record<string, string | 'missing'>): Runner => (command) => {
  const o = outputs[command];
  if (o === undefined || o === 'missing') return { ok: false, missing: true, stdout: '' };
  return { ok: true, missing: false, stdout: o };
};

const home = () => mkdtempSync(join(tmpdir(), 'onecrew-devices-'));

test('recorded adb and simctl output parse into a device list', () => {
  const a = parseAdb(ADB);
  assert.deepEqual(a.map((d) => [d.id, d.kind, d.state, d.selectable]), [
    ['android:R58M12ABCDE', 'device', 'online', true],
    ['android:192.168.1.20:5555', 'wireless', 'online', true],
    ['android:adb-XYZ123-aBcDeF._adb-tls-connect._tcp', 'wireless', 'online', true],
    ['android:emulator-5554', 'emulator', 'online', true],
    ['android:0123456789ABCDEF', 'device', 'unauthorized', false],
    ['android:ZX1G22NOPE', 'device', 'offline', false],
  ]);
  assert.equal(a[0]!.name, 'SM G973F');
  assert.match(a[4]!.note ?? '', /USB debugging/);
  const s = parseSimctl(SIMCTL);
  assert.deepEqual(s.map((d) => [d.id, d.name, d.state]), [['ios:AAAA-1111', 'iPhone 15 (iOS 17.5)', 'online'], ['ios:BBBB-2222', 'iPhone SE (iOS 17.5)', 'available']]);
  assert.deepEqual(parseAvds('INFO    | Storing crashdata\nPixel_6_API_34\nTablet_API_33\n').map((d) => d.id), ['android-avd:Pixel_6_API_34', 'android-avd:Tablet_API_33']);
});

test('a remembered device that is absent is listed offline and cannot be selected', () => {
  const h = home();
  try {
    const present = fake({ adb: 'List of devices attached\nR58M12ABCDE device model:Pixel_7\n', emulator: 'missing' });
    const root = join(h, 'ws');
    assert.equal(devicesCommand(['select', 'android:R58M12ABCDE'], root, { runner: present, platform: 'linux', home: h }).code, 0);
    const gone = fake({ adb: 'List of devices attached\n', emulator: 'missing' });
    const r = devicesCommand(['--json'], root, { runner: gone, platform: 'linux', home: h });
    const out = JSON.parse(r.lines[0]!) as { devices: { id: string; state: string; selectable: boolean; remembered: boolean; target: boolean }[] };
    assert.deepEqual(out.devices.map((d) => [d.id, d.state, d.selectable, d.remembered, d.target]), [['android:R58M12ABCDE', 'offline', false, true, true]]);
    const pick = devicesCommand(['select', 'android:R58M12ABCDE'], root, { runner: gone, platform: 'linux', home: h });
    assert.equal(pick.code, 1);
    assert.match(pick.lines[0]!, /cannot be selected/);
    const unauth = fake({ adb: ADB, emulator: 'missing' });
    assert.equal(devicesCommand(['select', 'android:0123456789ABCDEF'], root, { runner: unauth, platform: 'linux', home: h }).code, 1, 'an unauthorized device is refused');
    assert.equal(devicesCommand(['forget', 'android:R58M12ABCDE'], root, { runner: gone, platform: 'linux', home: h }).code, 0);
    assert.deepEqual((JSON.parse(devicesCommand(['--json'], root, { runner: gone, platform: 'linux', home: h }).lines[0]!) as { devices: unknown[] }).devices, []);
  } finally { rmSync(h, { recursive: true, force: true }); }
});

test('a missing tool gives the install hint and exit code 1', () => {
  const h = home();
  try {
    const none = fake({ adb: 'missing', emulator: 'missing' });
    const r = devicesCommand([], join(h, 'ws'), { runner: none, platform: 'linux', home: h });
    assert.equal(r.code, 1);
    assert.ok(r.lines.some((l) => /adb is not installed: install the Android platform-tools/.test(l)));
    const mac = devicesCommand([], join(h, 'ws'), { runner: fake({ adb: 'List of devices attached\n', xcrun: 'missing' }), platform: 'darwin', home: h });
    assert.equal(mac.code, 1);
    assert.ok(mac.lines.some((l) => /xcode-select --install/.test(l)));
    const fine = devicesCommand([], join(h, 'ws'), { runner: fake({ adb: 'List of devices attached\n' }), platform: 'linux', home: h });
    assert.equal(fine.code, 0, 'nothing connected is not an error when the tools exist');
  } finally { rmSync(h, { recursive: true, force: true }); }
});
