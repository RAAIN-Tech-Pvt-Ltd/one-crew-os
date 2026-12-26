/**
 * Connected mobile devices and emulators, found with the platform tools that are already installed (`adb`, `xcrun
 * simctl` and `xctrace`, the Android `emulator`). Nothing is installed or paired here: a missing tool is reported with how to get it.
 * Devices used before are remembered per workspace and listed as offline when absent.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { dataHome, workspaceId } from './paths.ts';
import { readRecord, writeJsonAtomic } from './state.ts';

export type DeviceState = 'online' | 'available' | 'offline' | 'unauthorized';

export interface Device {
  /** Stable: `<platform>:<serial or udid or avd name>`. */
  id: string;
  name: string;
  platform: 'android' | 'ios';
  kind: 'device' | 'wireless' | 'emulator' | 'simulator';
  state: DeviceState;
  /** True when a run or check can target it now. */
  selectable: boolean;
  /** Why it cannot be selected, or what to do about it. */
  note?: string;
  remembered?: boolean;
}

const NOTES: Partial<Record<DeviceState, string>> = {
  offline: 'not connected; connect it (or start the emulator) and run devices again',
  unauthorized: 'accept the "Allow USB debugging" prompt on the device, then run devices again',
};

const make = (d: Omit<Device, 'selectable' | 'note'>): Device => ({ ...d, selectable: d.state === 'online' || d.state === 'available', ...(NOTES[d.state] ? { note: NOTES[d.state] } : {}) });

/** `adb devices -l`: USB, wireless and running emulators. */
export function parseAdb(text: string): Device[] {
  const out: Device[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\S+)\s+(device|offline|unauthorized|no permissions|authorizing|connecting)\b(.*)$/.exec(line.trim());
    if (!m) continue;
    const [, serial, raw, rest] = m as unknown as [string, string, string, string];
    const model = /\bmodel:(\S+)/.exec(rest)?.[1]?.replace(/_/g, ' ');
    const state: DeviceState = raw === 'device' ? 'online' : raw === 'unauthorized' ? 'unauthorized' : 'offline';
    const kind = serial.startsWith('emulator-') ? 'emulator' : serial.includes(':') || serial.includes('_adb-tls-connect') ? 'wireless' : 'device';
    out.push(make({ id: `android:${serial}`, name: model ?? serial, platform: 'android', kind, state }));
  }
  return out;
}

/** `emulator -list-avds`: emulators that exist, running or not. */
export function parseAvds(text: string): Device[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^(INFO|WARNING|ERROR)\b/.test(l) && /^[\w.-]+$/.test(l))
    .map((name) => make({ id: `android-avd:${name}`, name, platform: 'android', kind: 'emulator', state: 'available' }));
}

/** `xcrun simctl list devices available --json`. */
export function parseSimctl(text: string): Device[] {
  let parsed: { devices?: Record<string, { name: string; udid: string; state: string; isAvailable?: boolean }[]> };
  try { parsed = JSON.parse(text); } catch { throw new Error('xcrun simctl returned output that is not JSON'); }
  const out: Device[] = [];
  for (const [runtime, list] of Object.entries(parsed.devices ?? {})) {
    for (const d of list) {
      if (d.isAvailable === false) continue;
      const os = /iOS-([\d-]+)$/.exec(runtime)?.[1]?.replace(/-/g, '.');
      out.push(make({ id: `ios:${d.udid}`, name: os ? `${d.name} (iOS ${os})` : d.name, platform: 'ios', kind: 'simulator', state: d.state === 'Booted' ? 'online' : 'available' }));
    }
  }
  return out;
}

/** `xcrun xctrace list devices`: the iPhones and iPads that are connected or were before. Macs have no version there. */
export function parseXctrace(text: string): Device[] {
  let state: DeviceState | undefined;
  return text.split(/\r?\n/).flatMap((l) => {
    const head = /^== (.+) ==$/.exec(l.trim());
    if (head) { state = head[1] === 'Devices' ? 'online' : head[1] === 'Devices Offline' ? 'offline' : undefined; return []; }
    const m = state && /^(.+) \(([\d.]+)\) \(([0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}|[0-9a-f]{40})\)$/.exec(l.trim());
    return m ? [make({ id: `ios-device:${m[3]}`, name: `${m[1]} (iOS ${m[2]})`, platform: 'ios', kind: 'device', state: state! })] : [];
  });
}

export interface Tool { ok: boolean; missing: boolean; stdout: string; error?: string }
export type Runner = (command: string, args: string[]) => Tool;

export const run: Runner = (command, args) => {
  const r = spawnSync(command, args, { windowsHide: true, encoding: 'utf8', timeout: 15000 });
  if (r.error && (r.error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, missing: true, stdout: '' };
  if (r.error) return { ok: false, missing: false, stdout: '', error: r.error.message };
  return { ok: r.status === 0, missing: false, stdout: r.stdout ?? '', ...(r.status === 0 ? {} : { error: (r.stderr ?? '').trim() || `exit ${r.status}` }) };
};

const HINTS: Record<string, string> = {
  adb: 'adb is not installed: install the Android platform-tools (https://developer.android.com/tools/releases/platform-tools) and put adb on your PATH',
  xcrun: 'xcrun is not installed: install the Xcode command line tools with `xcode-select --install`',
};

export interface Discovery {
  devices: Device[];
  /** One install hint per tool that is needed on this platform and missing. */
  missing: string[];
  /** A tool that exists but failed. */
  errors: string[];
}

export function discover(runner: Runner = run, platform: NodeJS.Platform = process.platform): Discovery {
  const devices: Device[] = [];
  const missing: string[] = [];
  const errors: string[] = [];
  const adb = runner('adb', ['devices', '-l']);
  if (adb.missing) missing.push(HINTS.adb!);
  else if (!adb.ok) errors.push(`adb devices failed: ${adb.error}`);
  else devices.push(...parseAdb(adb.stdout));
  // The emulator binary is optional: it only adds emulators that are not running.
  const avds = runner('emulator', ['-list-avds']);
  if (avds.ok) {
    const running = new Set(devices.filter((d) => d.kind === 'emulator').map((d) => d.name));
    devices.push(...parseAvds(avds.stdout).filter((d) => !running.has(d.name)));
  }
  if (platform === 'darwin') {
    const sim = runner('xcrun', ['simctl', 'list', 'devices', 'available', '--json']);
    if (sim.missing) missing.push(HINTS.xcrun!);
    else if (!sim.ok) errors.push(`xcrun simctl failed: ${sim.error}`);
    else devices.push(...parseSimctl(sim.stdout));
    // Without the whole of Xcode there is no xctrace, and simulators are all there is.
    const real = runner('xcrun', ['xctrace', 'list', 'devices']);
    if (real.ok) devices.push(...parseXctrace(real.stdout));
  }
  return { devices, missing, errors };
}

// ---- remembered devices and the selection -------------------------------------------------------------------------------

interface Store { known: { id: string; name: string; platform: Device['platform']; kind: Device['kind'] }[]; selected?: string }

const storePath = (root: string, home?: string): string => join(home ?? dataHome(), 'devices', `${workspaceId(root)}.json`);

/** The live devices, plus every device remembered from before that is not connected now (offline, not selectable). */
export function merge(live: Device[], store: Store): Device[] {
  const seen = new Set(live.map((d) => d.id));
  const gone = store.known.filter((k) => !seen.has(k.id)).map((k) => make({ ...k, state: 'offline', remembered: true }));
  return [...live.map((d) => ({ ...d, remembered: store.known.some((k) => k.id === d.id) })), ...gone];
}

export function list(root: string, d: Discovery, home?: string): Device[] {
  const store = readRecord<Store>(storePath(root, home), { known: [] });
  return merge(d.devices, store);
}

export function selected(root: string, home?: string): string | null {
  return readRecord<Store>(storePath(root, home), { known: [] }).selected ?? null;
}

/** Chooses the target for run and quality checks. Only a device that can be used now may be chosen; it is then remembered. */
export function select(root: string, id: string, d: Discovery, home?: string): Device {
  const all = list(root, d, home);
  const dev = all.find((x) => x.id === id) ?? all.find((x) => x.name === id);
  if (!dev) throw new Error(`no device '${id}'. Ids: ${all.map((x) => x.id).join(', ') || 'none found'}`);
  if (!dev.selectable) throw new Error(`${dev.id} cannot be selected: ${dev.note ?? dev.state}`);
  const path = storePath(root, home);
  const store = readRecord<Store>(path, { known: [] });
  const known = store.known.some((k) => k.id === dev.id) ? store.known : [...store.known, { id: dev.id, name: dev.name, platform: dev.platform, kind: dev.kind }];
  writeJsonAtomic(path, { known, selected: dev.id });
  return dev;
}

export function forget(root: string, id: string, home?: string): void {
  const path = storePath(root, home);
  const store = readRecord<Store>(path, { known: [] });
  if (!store.known.some((k) => k.id === id)) throw new Error(`'${id}' is not a remembered device`);
  writeJsonAtomic(path, { known: store.known.filter((k) => k.id !== id), ...(store.selected && store.selected !== id ? { selected: store.selected } : {}) });
}

export const DEVICES_HELP = `onecrew devices                  connected phones, tablets and emulators, and the ones used before
onecrew devices --json           the same list for tools; each device has a stable id
onecrew devices select <id>      the device that run and checks aim at (only one that is connected)
onecrew devices forget <id>      drop a remembered device

Uses adb, the Android emulator and (on macOS) xcrun simctl, whichever are installed. Nothing is installed or paired for you.`;

export interface Io { runner?: Runner; platform?: NodeJS.Platform; home?: string }

/** Runs a `devices` command. Exit 1 when a tool this platform needs is missing or a request is refused. */
export function devicesCommand(args: string[], root: string, io: Io = {}): { lines: string[]; code: number } {
  const json = args.includes('--json');
  const rest = args.filter((a) => a !== '--json');
  const d = discover(io.runner, io.platform);
  const fail = (text: string) => ({ lines: [text], code: 1 });
  if (rest[0] === 'forget') {
    if (!rest[1]) return fail('usage: onecrew devices forget <id>');
    try { forget(root, rest[1], io.home); } catch (e) { return fail((e as Error).message); }
    return { lines: [`forgot ${rest[1]}`], code: 0 };
  }
  if (rest[0] === 'select') {
    if (!rest[1]) return fail('usage: onecrew devices select <id>');
    try { const dev = select(root, rest[1], d, io.home); return { lines: [`target: ${dev.id} (${dev.name})`], code: 0 }; } catch (e) { return fail((e as Error).message); }
  }
  if (rest.length) return fail(`unknown devices command '${rest[0]}'\n${DEVICES_HELP}`);
  const all = list(root, d, io.home);
  const pick = selected(root, io.home);
  const code = d.missing.length ? 1 : 0;
  if (json) return { lines: [JSON.stringify({ devices: all.map((x) => ({ ...x, target: x.id === pick })), missing: d.missing, errors: d.errors }, null, 2)], code };
  const lines: string[] = [];
  if (all.length) {
    const w = Math.max(...all.map((x) => x.id.length));
    for (const x of all) lines.push(`${x.id === pick ? '*' : ' '} ${x.id.padEnd(w)}  ${x.state.padEnd(12)} ${x.kind.padEnd(9)} ${x.name}${x.note ? `  (${x.note})` : ''}`);
  } else lines.push('no devices found.');
  lines.push(...d.missing, ...d.errors);
  return { lines, code };
}
