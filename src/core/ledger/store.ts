/**
 * Where usage records live, and how they travel.
 *
 * Records are append-only JSON lines partitioned by UTC day and by machine (`usage/2026-11/2026-11-27.<machine>.jsonl`),
 * so two machines never write the same file: a git merge, a cloud-drive sync or a copy cannot conflict, and the
 * reader drops duplicate ids. Moving records between places never deletes anything anywhere.
 */
import { appendFile, copyFile, mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { isUsageRecord } from './record.ts';
import type { UsageRecord } from './record.ts';

const SAFE = /^[A-Za-z0-9._-]{1,64}$/;

export class LedgerStore {
  readonly root: string;
  readonly machine: string;

  constructor(root: string, machine: string) {
    if (!SAFE.test(machine)) throw new Error('machine id must be letters, digits, dot, dash or underscore');
    this.root = root;
    this.machine = machine;
  }

  private fileFor(ts: number): string {
    const day = new Date(ts).toISOString().slice(0, 10);
    return join(this.root, 'usage', day.slice(0, 7), `${day}.${this.machine}.jsonl`);
  }

  /** Appends records, skipping ids already in the target file. Returns how many were written. */
  async append(records: UsageRecord[]): Promise<number> {
    const byFile = new Map<string, UsageRecord[]>();
    for (const r of records) {
      const f = this.fileFor(r.ts);
      byFile.set(f, [...(byFile.get(f) ?? []), r]);
    }
    let written = 0;
    for (const [file, list] of byFile) {
      await mkdir(dirname(file), { recursive: true });
      const have = new Set((await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => safeId(l)));
      const fresh = list.filter((r, i) => !have.has(r.id) && list.findIndex((x) => x.id === r.id) === i);
      if (fresh.length === 0) continue;
      await appendFile(file, fresh.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
      written += fresh.length;
    }
    return written;
  }

  /** Every record under the root, from every machine, duplicates dropped, oldest first. Unreadable lines are counted. */
  async readAll(): Promise<{ records: UsageRecord[]; skipped: number }> {
    const files = await listJsonl(join(this.root, 'usage'));
    const seen = new Map<string, UsageRecord>();
    let skipped = 0;
    for (const f of files) {
      for (const line of (await readFile(f, 'utf8')).split('\n')) {
        if (!line.trim()) continue;
        try {
          const v: unknown = JSON.parse(line);
          if (isUsageRecord(v)) seen.set(v.id, v);
          else skipped++;
        } catch {
          skipped++;
        }
      }
    }
    return { records: [...seen.values()].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id)), skipped };
  }
}

function safeId(line: string): string {
  try {
    const v = JSON.parse(line) as { id?: unknown };
    return typeof v.id === 'string' ? v.id : '';
  } catch {
    return '';
  }
}

async function listJsonl(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listJsonl(p)));
    else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out.sort();
}

export type SyncTarget =
  | { kind: 'folder'; path: string }
  | { kind: 'rclone'; remote: string; extraArgs?: string[] };

export type Exec = (cmd: string, args: string[]) => Promise<{ code: number; stderr: string }>;

export interface SyncReport {
  direction: 'push' | 'pull';
  target: SyncTarget['kind'];
  copied: number;
  ok: boolean;
  error?: string;
}

/**
 * `folder` covers any directory a sync client or mount exposes: Google Drive, OneDrive and Dropbox desktop folders, a
 * NAS or server share, a USB disk, or a folder inside a git repository. `rclone` reaches the same services without a
 * desktop client, plus SFTP, WebDAV and S3; encryption belongs in an rclone `crypt` remote.
 */
export async function sync(store: LedgerStore, target: SyncTarget, direction: 'push' | 'pull', exec: Exec): Promise<SyncReport> {
  if (target.kind === 'rclone') {
    if (!/^[A-Za-z0-9_.-]+:.*/.test(target.remote)) return { direction, target: 'rclone', copied: 0, ok: false, error: 'remote must look like name:path' };
    const local = join(store.root, 'usage');
    await mkdir(local, { recursive: true });
    const args = direction === 'push' ? ['copy', local, target.remote, '--include', '*.jsonl'] : ['copy', target.remote, local, '--include', '*.jsonl'];
    const res = await exec('rclone', [...args, ...(target.extraArgs ?? [])]);
    return res.code === 0 ? { direction, target: 'rclone', copied: -1, ok: true } : { direction, target: 'rclone', copied: 0, ok: false, error: res.stderr.slice(0, 500) };
  }
  const from = direction === 'push' ? join(store.root, 'usage') : join(target.path, 'usage');
  const to = direction === 'push' ? join(target.path, 'usage') : join(store.root, 'usage');
  let copied = 0;
  for (const file of await listJsonl(from)) {
    const dest = join(to, relative(from, file));
    const [a, b] = await Promise.all([stat(file), stat(dest).catch(() => undefined)]);
    if (b && b.size === a.size) continue;
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(file, dest);
    copied++;
  }
  return { direction, target: 'folder', copied, ok: true };
}
