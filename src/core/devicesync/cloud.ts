/**
 * Keeping a person's devices in step without a file to carry: each device puts its own encrypted archive in a shared
 * store and reads the others'. What leaves the device is the same archive `sync export` writes, always encrypted with
 * the person's passphrase, so the store holds ciphertext it cannot read. Reading the others' archives goes through the
 * same plan as `sync import`: appended records are merged, a differing setting is listed and left alone unless the
 * person chose. With cloud sync off, nothing here touches the store.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { apply, collect, pack, plan, unpack, type Choice, type PlanItem } from './archive.ts';

/** Where the archives meet. A folder (a shared drive) today; the hosted platform's store has the same shape. */
export interface SyncTransport {
  /** Replaces this device's archive. */
  put(device: string, archive: string): void;
  /** Every device's latest archive, with when it was put. */
  list(): { device: string; at: number; archive: string }[];
}

export interface CloudSettings {
  on: boolean;
  /** This device's name in the store. Two devices must not share one. */
  device: string;
  /** A folder every device can reach. Without it, the hosted platform would be used, which is not live yet. */
  folder?: string;
  lastSync?: number;
}

/** Synced automatically at most this often. */
export const AUTO_SYNC_MS = 15 * 60_000;
const DEVICE = /^[A-Za-z0-9][\w.-]{0,62}$/;
const SUFFIX = '.onecrew-sync';

const settingsFile = (home: string): string => join(home, 'sync-cloud.json');
const defaultDevice = (): string => (hostname().replace(/[^\w.-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 63) || 'device');

export function readCloud(home: string): CloudSettings {
  try {
    const s = JSON.parse(readFileSync(settingsFile(home), 'utf8')) as CloudSettings;
    return { on: s.on === true, device: DEVICE.test(s.device) ? s.device : defaultDevice(), ...(s.folder ? { folder: s.folder } : {}), ...(s.lastSync ? { lastSync: s.lastSync } : {}) };
  } catch { return { on: false, device: defaultDevice() }; }
}

export function writeCloud(home: string, s: CloudSettings): void {
  if (!DEVICE.test(s.device)) throw new Error(`a device name is letters, digits, dots, dashes and underscores, up to 63: ${s.device}`);
  mkdirSync(home, { recursive: true });
  const file = settingsFile(home);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/** A folder as the store: one file per device, replaced in one step. */
export function folderTransport(dir: string): SyncTransport {
  return {
    put(device, archive) {
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${device}${SUFFIX}`);
      writeFileSync(`${file}.tmp`, archive);
      renameSync(`${file}.tmp`, file);
    },
    list() {
      if (!existsSync(dir)) return [];
      return readdirSync(dir).filter((n) => n.endsWith(SUFFIX)).map((n) => {
        const file = join(dir, n);
        return { device: n.slice(0, -SUFFIX.length), at: statSync(file).mtimeMs, archive: readFileSync(file, 'utf8') };
      });
    },
  };
}

export interface SyncResult {
  /** What reading each other device's archive did here, oldest first. */
  pulled: { device: string; items: PlanItem[] }[];
  written: number;
  /** Settings that differ from another device's and were left as they are here. */
  conflicts: { device: string; path: string; detail: string }[];
  /** Files put in the store from this device. */
  pushed: number;
}

/**
 * Reads every other device's archive, then puts this device's. Every archive is opened before anything is written,
 * so one that is damaged or locked with another passphrase writes nothing and the reason is given.
 */
export function syncNow(home: string, transport: SyncTransport, passphrase: string | undefined, now: number, choice?: Choice): SyncResult {
  const s = readCloud(home);
  if (!s.on) throw new Error('cloud sync is off: turn it on with onecrew sync cloud on');
  if (!passphrase) throw new Error('cloud sync needs ONECREW_SYNC_PASSPHRASE: what leaves this device is encrypted with it, and the store never sees it');
  const others = transport.list().filter((x) => x.device !== s.device).sort((a, b) => a.at - b.at);
  const opened = others.map((o) => {
    try { return { device: o.device, payload: unpack(o.archive, passphrase) }; } catch (e) { throw new Error(`nothing was written: the archive of ${o.device} cannot be read: ${(e as Error).message}`); }
  });
  const result: SyncResult = { pulled: [], written: 0, conflicts: [], pushed: 0 };
  for (const o of opened) {
    const items = plan(home, o.payload, choice);
    result.written += apply(home, items);
    result.pulled.push({ device: o.device, items });
    for (const i of items) if (i.action === 'conflict') result.conflicts.push({ device: o.device, path: i.path, detail: i.detail });
  }
  const entries = collect(home);
  transport.put(s.device, pack(entries, now, passphrase));
  result.pushed = entries.length;
  writeCloud(home, { ...s, lastSync: now });
  return result;
}

/**
 * For a loop that runs on its own (the daemon): syncs when cloud sync is on, a folder is set, the passphrase is in the
 * environment and the last sync is older than AUTO_SYNC_MS. Returns what it did, or why it did nothing, for the log.
 */
export function autoSync(home: string, env: NodeJS.ProcessEnv, now: number): string {
  const s = readCloud(home);
  if (!s.on) return 'off';
  if (!s.folder) return 'no store: the hosted platform is not live, and no folder is set';
  if (!env.ONECREW_SYNC_PASSPHRASE) return 'no passphrase in this process';
  if (s.lastSync && now - s.lastSync < AUTO_SYNC_MS) return 'not due';
  const r = syncNow(home, folderTransport(s.folder), env.ONECREW_SYNC_PASSPHRASE, now);
  return `synced: ${r.pulled.length} other device(s), ${r.written} file(s) written, ${r.conflicts.length} setting conflict(s), ${r.pushed} file(s) put`;
}
