/** A phone with the shop app on it, for runs of phone cases, through stand-ins for the platform tools and Maestro. */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, crc32 } from 'node:zlib';
import { qaWorkspace, type Hands } from '../qa.ts';

/** A picture of one color, in the shape of a phone. */
function plain(rgb: [number, number, number]): Buffer {
  const w = 90, h = 200, part = (type: string, data: Buffer): Buffer => { const body = Buffer.concat([Buffer.from(type), data]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(data.length); c.writeUInt32BE(crc32(body)); return Buffer.concat([n, body, c]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: w }, () => Buffer.from(rgb)))]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), part('IHDR', head), part('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), part('IEND', Buffer.alloc(0))]);
}

export interface State { online: boolean; installed: boolean; asked: string[]; did: string[]; screen: string; broken?: boolean }
export function qaPhone(platform: 'android' | 'ios', o: { id?: string; online?: boolean; broken?: boolean; without?: string; iphone?: boolean; /** Off where the phone cannot record its screen. */ recorder?: boolean; cases: Record<string, string>; build?: boolean; settings?: object }) {
  const dir = mkdtempSync(join(tmpdir(), 'qa-phone-')), bin = join(dir, 'bin'), id = o.id ?? (platform === 'android' ? 'emulator-5554' : 'AAAA-1111');
  mkdirSync(bin);
  for (const t of ['adb', 'emulator', 'xcrun', 'maestro', 'java', 'appium']) if (t !== o.without) { writeFileSync(join(bin, t), `#!/bin/sh\nexec "${process.execPath}" "${join(dirname(fileURLToPath(import.meta.url)), 'phone.mjs')}" ${t} "$@"\n`); chmodSync(join(bin, t), 0o755); }
  writeFileSync(join(dir, 'sign-in.png'), plain([40, 90, 200]));
  writeFileSync(join(dir, 'cart.png'), plain([30, 160, 90]));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ id, model: id.startsWith('emulator-') ? 'Pixel_9' : 'Pixel_9_Pro', online: o.online ?? true, installed: false, broken: o.broken, iphone: o.iphone, recorder: o.recorder, did: [], screen: 'sign-in', focus: '', email: '', password: '', coupon: '', total: 20 }));
  const build = platform === 'android' ? { apk: 'build/shop.apk' } : { path: 'build/Shop.app' };
  const s = qaWorkspace({ accounts: { user: { email: 'QA_EMAIL', password: 'QA_PASSWORD' } }, ...o.settings, [platform]: { app: 'dev.acme.shop', ...(o.build === false ? {} : build) } }, o.cases);
  mkdirSync(join(s.root, 'build'));
  writeFileSync(join(s.root, Object.values(build)[0]!), 'the build');
  // The rest of the PATH stays, for sh and ffmpeg, but no real tool of a phone does.
  const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, HOME: dir, JAVA_HOME: '', QA_PHONE: dir, QA_EMAIL: 'tester@acme.dev', QA_PASSWORD: 'hunter2-of-the-test' };
  return { ...s, id, env, state: () => ({ ...(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as State), asked: existsSync(join(dir, 'asked.log')) ? readFileSync(join(dir, 'asked.log'), 'utf8').split('\n') : [] }) };
}

export const PHONE_CASE = (target: 'android' | 'ios', extra = ''): string => `name: Signing in and using a coupon lowers the total
target: ${target}
steps:
  - Sign in with the test user
  - Apply the coupon SAVE5
expect:
  - The total goes from $20 to $15
checks:
  - text: Total: $15
${extra}`;
/** What a good tester does with that case. */
export const signInOnPhone = async (h: Hands): Promise<void> => {
  await h.call('case');
  await h.call('tap', { text: 'Email' });
  await h.call('type', { text: 'USER_EMAIL' });
  await h.call('tap', { id: 'password' });
  await h.call('type', { text: 'USER_PASSWORD' });
  await h.call('tap', { text: 'Sign in' });
  await h.call('step_done', { step: 1, worked: /Cart/.test(await h.call('screen')), saw: 'The cart is open' });
  await h.call('tap', { id: 'coupon' });
  await h.call('type', { text: 'SAVE5' });
  await h.call('tap', { text: 'Apply' });
  const total = /\$\d+/.exec(await h.call('screen'))![0];
  await h.call('step_done', { step: 2, worked: true, saw: `The total is ${total}` });
  await h.call('judge', { expectation: 1, met: total === '$15', saw: `The total is ${total}`, shown: `Total: ${total}` });
};
