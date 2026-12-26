/**
 * The phone a run uses (issues 398 and 399): the Android device or emulator, or the iOS simulator, chosen with `onecrew
 * devices select`. This starts it when it is off, puts the project's build on it, opens the app for each case, and takes
 * its pictures and its log, with the platform's own tools. What the run started it stops again.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { discover, list, selected, type Device, type Runner, type Tool } from '../devices.ts';
import { openIphone } from './iphone.ts';
import type { Fingers } from './mobile.ts';
import { command } from './prepare.ts';
import { Cutter, keep, writeMp4 } from './stream.ts';
import type { Missing } from './tools.ts';

/** The platform's own recorder at work on one case. */
export interface Recording {
  /** Whether its pictures can be watched as they come, so hardly any others are needed. */
  watched: () => boolean;
  /** Ends it, and says whether the whole case is in the video. */
  end: (to: string) => Promise<boolean>;
}
export interface AppBuild { /** The app's id. */ app: string; /** The build to install, from the project's folder. */ file?: string; /** The command that makes it. */ build?: string }
export interface Phone {
  /** What Maestro calls it. */
  id: string;
  name: string;
  platform: 'android' | 'ios';
  /** Opens the app at its start for one case, or at a link of its own. Gives what a person should know about it. */
  open: (link: string | undefined) => Promise<string[]>;
  picture: () => Promise<Buffer>;
  /** Records the screen; what can be watched meanwhile goes to the file `live`. */
  record?: (live: string) => Recording;
  /** What the app logged since it was opened. */
  log?: () => Promise<string>;
  close: () => Promise<void>;
  /** What carries out the actions, when it is not Maestro. */
  fingers?: (secrets: Record<string, string>) => Fingers;
}
export interface PhoneIO {
  root: string;
  home?: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  log: (t: string) => void;
  timeoutMs: number;
  /** Ports of this computer the app reaches as localhost. */
  ports: number[];
  everyMs?: number;
  platform?: NodeJS.Platform;
}

interface Ran { ok: boolean; out: Buffer; said: string; gone: boolean }
const exec = (env: NodeJS.ProcessEnv) => (cmd: string, args: string[], timeoutMs = 60_000): Promise<Ran> => new Promise((ok) => {
  execFile(cmd, args, { env, encoding: 'buffer', timeout: timeoutMs, maxBuffer: 64 << 20, windowsHide: true }, (e, out, err) => ok({ ok: !e, out, gone: (e as NodeJS.ErrnoException | null)?.code === 'ENOENT', said: `${err.toString()}\n${out.subarray(0, 4000).toString()}`.trim().split('\n').slice(-3).join(' ') }));
});
type Exec = ReturnType<typeof exec>;
const must = async (r: Promise<Ran>, what: string): Promise<Ran> => { const x = await r; if (!x.ok) throw new Error(`${what}: ${x.said || 'it gave no reason'}`); return x; };
const until = async (what: string, io: PhoneIO, ready: () => Promise<boolean>): Promise<void> => {
  const end = Date.now() + io.timeoutMs;
  while (!(await ready())) { if (Date.now() > end) throw new Error(`${what} in ${io.timeoutMs / 1000} seconds`); await new Promise((r) => setTimeout(r, io.everyMs ?? 1000)); }
};

/** The device of this platform a person chose; without a choice, the only one there is. */
export async function chosenDevice(platform: Device['platform'], io: Pick<PhoneIO, 'root' | 'home' | 'env' | 'platform'>): Promise<Device> {
  // The lookup asks its tools one after another; they are asked here first, so the program is not held meanwhile.
  const run = exec(io.env), asked = new Map<string, Tool>(), key = (c: string, a: string[]): string => [c, ...a].join(' ');
  const wanted: [string, string[]][] = [['adb', ['devices', '-l']], ['emulator', ['-list-avds']], ['xcrun', ['simctl', 'list', 'devices', 'available', '--json']], ['xcrun', ['xctrace', 'list', 'devices']]];
  await Promise.all(wanted.map(async ([c, a]) => { const r = await run(c, a, 15_000); asked.set(key(c, a), { ok: r.ok, missing: r.gone, stdout: r.out.toString(), ...(r.ok ? {} : { error: r.said }) }); }));
  const runner: Runner = (c, a) => asked.get(key(c, a))!;
  const all = list(io.root, discover(runner, io.platform ?? process.platform), io.home).filter((d) => d.platform === platform), id = selected(io.root, io.home);
  const mine = all.find((d) => d.id === id);
  if (mine) { if (!mine.selectable) throw new Error(`the chosen device ${mine.name} cannot be used: ${mine.note ?? mine.state}`); return mine; }
  const usable = all.filter((d) => d.selectable), on = usable.filter((d) => d.state === 'online');
  const only = usable.length === 1 ? usable[0] : on.length === 1 ? on[0] : undefined;
  if (only) return only;
  throw new Error(usable.length ? `choose the ${platform === 'ios' ? 'simulator' : 'device'} with onecrew devices select <id> (${usable.map((d) => d.id).join(', ')})` : platform === 'ios' ? 'there is no iOS simulator; add one in Xcode under Settings, Components' : 'there is no Android device or emulator; connect one, or create an emulator in Android Studio');
}

export function missingForPhone(platform: Device['platform'], env: NodeJS.ProcessEnv, os: NodeJS.Platform = process.platform, iphone = false): Missing[] {
  const has = (cmd: string): boolean => (env.PATH ?? env.Path ?? '').split(os === 'win32' ? ';' : ':').some((d) => d && [cmd, ...(os === 'win32' ? [`${cmd}.exe`, `${cmd}.bat`, `${cmd}.cmd`] : [])].some((f) => existsSync(join(d, f))));
  return [
    ...(platform === 'android' && !has('adb') ? [{ what: 'adb', how: 'install the Android platform tools, https://developer.android.com/tools/releases/platform-tools' }] : []),
    ...(platform === 'ios' && os !== 'darwin' ? [{ what: 'a Mac', how: 'iOS simulators run on macOS with Xcode only' }] : platform === 'ios' && !has('xcrun') ? [{ what: 'Xcode', how: 'install it from the App Store, then open it once' }] : []),
    // Maestro drives emulators, Android phones and simulators; a real iPhone needs Appium.
    ...(iphone ? (has('appium') ? [] : [{ what: 'Appium', how: 'npm install -g appium, then appium driver install xcuitest' }]) : [
    ...(env.JAVA_HOME && existsSync(join(env.JAVA_HOME, 'bin')) || has('java') ? [] : [{ what: 'Java 17 or newer', how: 'install a JDK, such as https://adoptium.net' }]),
    ...(maestroFile(env, os) ? [] : [{ what: 'Maestro', how: 'install its command line tool, https://docs.maestro.dev/getting-started/installing-maestro' }]),
    ]),
  ];
}
/** Maestro's own program, on the PATH or where its installer puts it. */
export function maestroFile(env: NodeJS.ProcessEnv, os: NodeJS.Platform = process.platform): string | undefined {
  const name = os === 'win32' ? 'maestro.bat' : 'maestro', home = env.HOME ?? env.USERPROFILE;
  return [...(env.PATH ?? env.Path ?? '').split(os === 'win32' ? ';' : ':'), ...(home ? [join(home, '.maestro', 'bin')] : [])].filter(Boolean).map((d) => join(d, name)).find((f) => existsSync(f));
}

async function built(b: AppBuild, io: PhoneIO): Promise<string | undefined> {
  if (b.build) { io.log(`building ${b.app}`); try { await command(b.build, io.cwd, io.env, 30 * 60_000); } catch (e) { throw new Error(`the build of ${b.app} did not work: ${(e as Error).message}`); } }
  if (!b.file) return undefined;
  const file = isAbsolute(b.file) ? b.file : join(io.cwd, b.file);
  if (!existsSync(file)) throw new Error(`there is no build at ${b.file}${b.build ? '' : '; build it first, or add its build command to .onecrew/qa.json'}`);
  return file;
}

export async function openPhone(platform: Device['platform'], build: AppBuild, io: PhoneIO): Promise<Phone> {
  const device = await chosenDevice(platform, io), run = exec(io.env), file = await built(build, io);
  if (device.id.startsWith('ios-device:')) return openIphone(device, build.app, file, io);
  return platform === 'android' ? android(device, build.app, file, run, io) : simulator(device, build.app, file, run, io);
}

/** Android ends a recording after three minutes at the latest, so the next one follows at once. */
const RECORD = 'screenrecord --output-format=h264 --bit-rate=2500000 --time-limit=180 - 2>/dev/null';
function recordAndroid(serial: string, env: NodeJS.ProcessEnv, live: string): Recording {
  let on = true, moving = false, gap = false, pid = '', ended: Promise<void> = Promise.resolve(), child: ReturnType<typeof spawn> | undefined;
  const start = (): void => {
    let pictures = 0, first = true;
    const cut = new Cutter((f) => { pictures++; moving = true; try { keep(live, f); } catch { gap = true; } });
    // The device's shell says its process number and then becomes the recorder, so exactly this one is ended.
    const c = child = spawn('adb', ['-s', serial, 'exec-out', `echo $$; exec ${RECORD}`], { env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    pid = '';
    ended = new Promise((done) => {
      c.stdout!.on('data', (d: Buffer) => {
        if (first) { const n = d.indexOf(10); pid += d.subarray(0, n < 0 ? d.length : n).toString(); if (n < 0) return; first = false; pid = /^\d+$/.test(pid.trim()) ? pid.trim() : ''; d = d.subarray(n + 1); }
        if (d.length) cut.push(d);
      });
      c.on('error', () => undefined);
      c.on('close', () => {
        cut.flush();
        // A recorder that gave nothing gives nothing the next time either: this device's pictures do instead.
        if (on && pictures) start(); else { if (on) { gap = true; rmSync(live, { force: true }); } moving = false; }
        done();
      });
    });
  };
  start();
  return {
    watched: () => moving,
    end: async (to) => {
      on = false;
      if (pid) await exec(env)('adb', ['-s', serial, 'shell', 'kill', '-2', pid], 10_000);
      const stop = setTimeout(() => child?.kill(), pid ? 3000 : 0);
      await ended;
      clearTimeout(stop);
      try { return !gap && existsSync(live) && writeMp4(live, to); } catch { return false; } finally { rmSync(live, { force: true }); }
    },
  };
}

/** simctl writes its video when it is interrupted, and can show nothing of it before. */
function recordSimulator(udid: string, env: NodeJS.ProcessEnv, live: string): Recording {
  const file = `${live}.mp4`, c = spawn('xcrun', ['simctl', 'io', udid, 'recordVideo', '--codec=h264', '--force', file], { env, stdio: 'ignore' });
  let over = false;
  const ended = new Promise<void>((done) => { for (const e of ['error', 'close'] as const) c.on(e, () => { over = true; done(); }); });
  return {
    watched: () => false,
    end: async (to) => {
      const early = over;
      c.kill('SIGINT');
      const stop = setTimeout(() => c.kill('SIGKILL'), 20_000);
      await ended;
      clearTimeout(stop);
      try { if (early || !statSync(file).size) return false; renameSync(file, to); return true; } catch { return false; } finally { rmSync(file, { force: true }); }
    },
  };
}

async function android(device: Device, app: string, file: string | undefined, run: Exec, io: PhoneIO): Promise<Phone> {
  let serial = device.id.replace(/^android(-avd)?:/, ''), started = false;
  if (device.id.startsWith('android-avd:')) {
    io.log(`starting the emulator ${device.name}`);
    const child = spawn('emulator', ['-avd', serial, '-no-boot-anim', '-no-snapshot-save'], { env: io.env, stdio: 'ignore', detached: true, windowsHide: true });
    let why: string | undefined;
    child.on('error', (e) => { why = e.message; });
    child.on('exit', (code) => { why ??= `it ended with ${code}`; });
    child.unref();
    const avd = serial;
    await until(`the emulator ${avd} did not start`, io, async () => {
      if (why) throw new Error(`the emulator ${avd} did not start: ${why}`);
      for (const [, s] of (await run('adb', ['devices'])).out.toString().matchAll(/^(emulator-\d+)\s+device/gm)) if ((await run('adb', ['-s', s!, 'emu', 'avd', 'name'])).out.toString().split(/\r?\n/)[0]!.trim() === avd) { serial = s!; return true; }
      return false;
    });
    started = true;
  }
  const adb = (...a: string[]): Promise<Ran> => run('adb', ['-s', serial, ...a], 5 * 60_000), shell = async (...a: string[]): Promise<string> => (await adb('shell', ...a)).out.toString().trim();
  const close = async (): Promise<void> => {
    for (const p of io.ports) await adb('reverse', '--remove', `tcp:${p}`);
    if (started) { await adb('emu', 'kill'); io.log(`stopped the emulator ${device.name}`); }
  };
  try {
    await until(`${device.name} did not finish starting`, io, async () => (await shell('getprop', 'sys.boot_completed')) === '1');
    if (file) { io.log(`installing ${basename(file)} on ${device.name}`); await must(adb('install', '-r', '-t', file), `${basename(file)} did not install on ${device.name}`); }
    else if (!(await shell('pm', 'path', app))) throw new Error(`${app} is not on ${device.name}; add its apk or its build command to .onecrew/qa.json`);
    for (const p of io.ports) await must(adb('reverse', `tcp:${p}`, `tcp:${p}`), `the app cannot reach port ${p} of this computer`);
  } catch (e) { await close(); throw e; }
  const emulator = device.kind === 'emulator', pids = new Set<string>();
  let since = '';
  const running = async (): Promise<void> => { for (const p of (await shell('pidof', app)).split(/\s+/)) if (/^\d+$/.test(p)) pids.add(p); };
  return {
    id: serial, name: device.name, platform: 'android', close,
    open: async (link) => {
      since = await shell('date', "'+%m-%d %H:%M:%S.000'");
      await adb('shell', 'am', 'force-stop', app);
      // A phone in someone's hand may hold what they typed into the app; an emulator is there for tests.
      if (emulator) await must(adb('shell', 'pm', 'clear', app), `the data of ${app} was not cleared`);
      // The device's own shell reads these words again, so the link is one quoted word there.
      const r = await must(link ? adb('shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', `'${link.replace(/'/g, "'\\''")}'`, app) : adb('shell', 'monkey', '-p', app, '-c', 'android.intent.category.LAUNCHER', '1'), `${app} did not open`);
      if (/^Error|No activities found/m.test(r.out.toString())) throw new Error(`${app} did not open${link ? ` at ${link}` : ''}: ${r.said}`);
      await running();
      return emulator ? [] : [`${device.name} is a real device, so the app kept the data it had`];
    },
    picture: async () => (await must(adb('exec-out', 'screencap', '-p'), 'no picture of the screen')).out,
    record: (live) => recordAndroid(serial, io.env, live),
    log: async () => { await running(); return (await adb('logcat', '-d', '-v', 'threadtime', '-T', since)).out.toString().split(/\r?\n/).filter((l) => l.includes(app) || pids.has(l.trim().split(/\s+/)[2] ?? '')).join('\n'); },
  };
}

async function simulator(device: Device, app: string, file: string | undefined, run: Exec, io: PhoneIO): Promise<Phone> {
  const udid = device.id.replace(/^ios:/, ''), simctl = (...a: string[]): Promise<Ran> => run('xcrun', ['simctl', ...a], 5 * 60_000);
  let started = false, since = '';
  if (device.state !== 'online') { io.log(`starting ${device.name}`); await must(simctl('boot', udid), `${device.name} did not start`); started = true; }
  const close = async (): Promise<void> => { if (started) { await simctl('shutdown', udid); io.log(`stopped ${device.name}`); } };
  const install = async (): Promise<void> => { if (file) await must(simctl('install', udid, file), `${basename(file)} did not install on ${device.name}`); };
  let bundle = '';
  try {
    await must(simctl('bootstatus', udid, '-b'), `${device.name} did not finish starting`);
    if (file) io.log(`installing ${basename(file)} on ${device.name}`);
    await install();
    const at = await simctl('get_app_container', udid, app, 'app');
    if (!at.ok) throw new Error(`${app} is not on ${device.name}; add the path of its .app or its build command to .onecrew/qa.json`);
    bundle = basename(at.out.toString().trim());
  } catch (e) { await close(); throw e; }
  return {
    id: udid, name: device.name, platform: 'ios', close,
    open: async (link) => {
      const d = new Date(), two = (n: number): string => String(n).padStart(2, '0');
      since = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
      await simctl('terminate', udid, app);
      // Taking the app off is the only way to clear what it stored.
      if (file) { await simctl('uninstall', udid, app); await install(); }
      await must(simctl('launch', '--terminate-running-process', udid, app), `${app} did not open`);
      if (link) await must(simctl('openurl', udid, link), `${app} did not open at ${link}`);
      return file ? [] : ['the app kept the data it had, because .onecrew/qa.json names no build to install again'];
    },
    picture: async () => (await must(simctl('io', udid, 'screenshot', '--type=jpeg', '-'), 'no picture of the screen')).out,
    record: (live) => recordSimulator(udid, io.env, live),
    log: async () => (await simctl('spawn', udid, 'log', 'show', '--style', 'compact', '--start', since, '--predicate', `processImagePath CONTAINS "${bundle}"`)).out.toString(),
  };
}
