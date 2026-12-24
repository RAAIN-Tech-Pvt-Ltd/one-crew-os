/**
 * Which ports a project uses, as far as its own output and links say, and which processes are listening on one.
 * Nothing is guessed: a project that names no port has none to offer.
 */
import { runCapture } from './proc.ts';

const TAKEN = /EADDRINUSE.*?(?::|port )(\d{2,5})\b|[Aa]ddress already in use.*?:(\d{2,5})\b/;
const LOCAL = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::)(\d{2,5})\b/g;

/** `taken` is a port the last run was refused; `all` is every local port named, in the order first seen. */
export function portsIn(lines: readonly string[]): { taken: number | null; all: number[] } {
  let taken: number | null = null;
  const all = new Set<number>();
  for (const line of lines) {
    const refused = TAKEN.exec(line);
    const port = Number(refused?.[1] ?? refused?.[2] ?? 0);
    if (valid(port)) { taken = port; all.add(port); }
    for (const m of line.matchAll(LOCAL)) if (valid(Number(m[1]))) all.add(Number(m[1]));
  }
  return { taken, all: [...all] };
}

export const valid = (port: number): boolean => Number.isInteger(port) && port > 0 && port < 65536;

export interface Holder { pid: number; command: string }

/** The processes listening on this TCP port. Throws when the system cannot be asked: "none" would be a claim. */
export async function holdersOf(port: number): Promise<Holder[]> {
  if (!valid(port)) throw new Error(`${port} is not a port number`);
  const windows = process.platform === 'win32';
  const r = windows
    ? await runCapture('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$ErrorActionPreference='Stop'; $all = @(Get-NetTCPConnection -State Listen); foreach ($id in @($all | Where-Object LocalPort -eq ${port} | Select-Object -ExpandProperty OwningProcess -Unique)) { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"; "$id\`t$($p.CommandLine)" }`], 30_000)
    : await runCapture('sh', ['-c', `command -v lsof >/dev/null || exit 127; for id in $(lsof -nP -t -iTCP:${port} -sTCP:LISTEN); do printf '%s\\t%s\\n' "$id" "$(ps -o command= -p "$id")"; done`], 30_000);
  if (r.code !== 0) throw new Error(`could not ask the system what listens on port ${port}${r.code === 127 ? ' (lsof is not installed)' : `: ${r.stderr?.trim() ?? `exit ${r.code}`}`}`);
  return r.stdout.split(/\r?\n/).map((l) => l.split('\t')).filter((p) => /^\d+$/.test(p[0] ?? '')).map(([id, command]) => ({ pid: Number(id), command: command?.trim() || '(command not readable)' }));
}
