/**
 * A stable, anonymous id for this machine, used to bind a license token to one device.
 * It is a salted hash of the operating system's machine id; the raw id never leaves the machine.
 * When no machine id can be read, a random id is created once and kept in onecrew's data folder.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dataHome } from '../paths.ts';
import { sha256 } from './sign.ts';

const SALT = 'onecrew-device-v1';

export function deviceIdFrom(machineId: string): string {
  return sha256(`${SALT}:${machineId.trim().toLowerCase()}`).slice(0, 32);
}

export function deviceId(home: string = dataHome()): string {
  const raw = osMachineId() ?? storedRandomId(join(home, 'license', 'device-id'));
  return deviceIdFrom(raw);
}

function osMachineId(): string | null {
  try {
    if (process.platform === 'linux') {
      for (const f of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        const id = tryRead(f);
        if (id) return id;
      }
      return null;
    }
    if (process.platform === 'darwin') {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { windowsHide: true, encoding: 'utf8', timeout: 3000 });
      return /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(out)?.[1] ?? null;
    }
    if (process.platform === 'win32') {
      const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
      return /MachineGuid\s+REG_SZ\s+(\S+)/.exec(out)?.[1] ?? null;
    }
  } catch {
    /* fall through to the stored id */
  }
  return null;
}

function storedRandomId(file: string): string {
  const existing = tryRead(file);
  if (existing) return existing;
  const id = randomBytes(16).toString('hex');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, id, { mode: 0o600 });
  return id;
}

function tryRead(file: string): string | null {
  try {
    const text = readFileSync(file, 'utf8').trim();
    return text || null;
  } catch {
    return null;
  }
}

/** Write a file only the current user can read. On Windows the mode is advisory; the data folder is per-user. */
export function writePrivate(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* not supported on this file system */
  }
}
