import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';

export interface ProcInfo {
  pid: number;
  ppid: number;
  /** ISO-8601 creation time; together with the pid it identifies one process, so a reused pid cannot be mistaken for it. */
  created: string;
  cmd: string;
}

function run(cmd: string, args: string[], timeoutMs = 20000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

const WIN_TABLE_SCRIPT =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
  "Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid=[int]$_.ProcessId; ppid=[int]$_.ParentProcessId; " +
  "created=$(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { '' }); cmd=[string]$_.CommandLine } } | ConvertTo-Json -Compress";

export function parseWindowsTable(json: string): ProcInfo[] {
  const text = json.trim();
  if (!text) return [];
  const parsed: unknown = JSON.parse(text);
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows.map((r) => {
    const row = r as { pid: number; ppid: number; created: string; cmd: string | null };
    return { pid: row.pid, ppid: row.ppid, created: row.created ?? '', cmd: row.cmd ?? '' };
  });
}

const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

export function parsePosixTable(text: string): ProcInfo[] {
  const out: ProcInfo[] = [];
  for (const line of text.split('\n')) {
    // pid ppid "Mon Nov 27 15:00:00 2026" args...
    const m = /^\s*(\d+)\s+(\d+)\s+\w{3}\s+(\w{3})\s+(\d+)\s+(\d\d):(\d\d):(\d\d)\s+(\d{4})\s+(.*)$/.exec(line);
    if (!m) continue;
    const [, pid, ppid, mon, day, hh, mm, ss, year, cmd] = m;
    const when = new Date(Number(year), MONTHS[mon ?? ''] ?? 0, Number(day), Number(hh), Number(mm), Number(ss));
    out.push({ pid: Number(pid), ppid: Number(ppid), created: when.toISOString(), cmd: cmd ?? '' });
  }
  return out;
}

export async function getProcessTable(): Promise<ProcInfo[]> {
  if (process.platform === 'win32') {
    const r = await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WIN_TABLE_SCRIPT], 30000);
    return r.code === 0 ? parseWindowsTable(r.stdout) : [];
  }
  const r = await run('ps', ['-eo', 'pid=,ppid=,lstart=,args=']);
  return r.code === 0 ? parsePosixTable(r.stdout) : [];
}

export interface Identity {
  pid: number;
  created: string;
  /** Text the command line must contain (the runner file), lower-cased. */
  marker: string;
}

/** A recorded process is only "the same process" if the pid exists, started when we recorded, and runs what we started. */
export function sameProcess(table: ProcInfo[], id: Identity, toleranceMs = 3000): ProcInfo | null {
  const p = table.find((t) => t.pid === id.pid);
  if (!p) return null;
  if (id.created && p.created) {
    if (Math.abs(Date.parse(p.created) - Date.parse(id.created)) > toleranceMs) return null;
  }
  if (id.marker && p.cmd && !p.cmd.toLowerCase().includes(id.marker)) return null;
  return p;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return !ended(pid);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Whether a process has ended and only waits for its parent to read that. A container's first process can take long. */
function ended(pid: number): boolean {
  if (process.platform !== 'linux') return false;
  try { return / \(.*\) Z /s.test(readFileSync(`/proc/${pid}/stat`, 'latin1')); } catch { return false; }
}

export function descendants(table: ProcInfo[], pid: number): ProcInfo[] {
  const out: ProcInfo[] = [];
  const queue = [pid];
  while (queue.length) {
    const cur = queue.shift() as number;
    for (const p of table) {
      if (p.ppid === cur && p.pid !== cur && !out.some((o) => o.pid === p.pid)) {
        out.push(p);
        queue.push(p.pid);
      }
    }
  }
  return out;
}

export const waitGone = (pid: number, ms: number): Promise<boolean> => waitAllGone([pid], ms);

async function waitAllGone(pids: number[], ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!pids.some(isAlive)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !pids.some(isAlive);
}

export interface KillResult {
  method: 'already-gone' | 'graceful' | 'forced' | 'failed';
  /** Descendant pids still alive afterwards (reported, never auto-killed beyond the tree). */
  survivors: number[];
}

/**
 * Windows finds a family through its first process, so once that has gone the ones it started are ended by name. Each is
 * checked first: its number may belong to another program by now. True when any was still there.
 */
export async function forceEach(family: ProcInfo[]): Promise<boolean> {
  const now = await getProcessTable();
  const left = family.filter((p) => isAlive(p.pid) && sameProcess(now, { pid: p.pid, created: p.created, marker: '' }, 0));
  await Promise.all(left.map((p) => run('taskkill', ['/PID', String(p.pid), '/F'])));
  return left.length > 0;
}

/**
 * Stop a process and everything it started. Asks first (graceful), then forces what is left after `graceMs`.
 * Windows: `taskkill /T`. POSIX: the process group (the child was started detached, so it leads its own group).
 */
export async function killTree(pid: number, graceMs: number): Promise<KillResult> {
  if (!isAlive(pid)) return { method: 'already-gone', survivors: [] };
  const family = descendants(await getProcessTable(), pid), before = family.map((p) => p.pid);
  let method: KillResult['method'] = 'graceful';
  const asked = Date.now();
  if (process.platform === 'win32') {
    const soft = await run('taskkill', ['/PID', String(pid), '/T']);
    if (soft.code !== 0 || !(await waitGone(pid, graceMs))) {
      await run('taskkill', ['/PID', String(pid), '/T', '/F']);
      method = 'forced';
    }
  } else {
    try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
    if (!(await waitGone(pid, graceMs))) {
      try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
      method = 'forced';
    }
  }
  const gone = await waitGone(pid, 3000);
  // The first process can end before the ones it started: give those the rest of the same time, then force the group.
  if (gone && !(await waitAllGone(before, Math.max(0, asked + graceMs - Date.now())))) {
    if (process.platform === 'win32') { if (await forceEach(family)) method = 'forced'; }
    else { try { process.kill(-pid, 'SIGKILL'); method = 'forced'; } catch { /* each left the group, and is reported */ } }
    // A forced process still takes a moment to go, longer on a busy computer. Only what stays after that is left over.
    await waitAllGone(before, 2000);
  }
  const survivors = before.filter((p) => isAlive(p));
  return { method: gone ? method : 'failed', survivors };
}

export interface Leftover {
  pid: number;
  created: string;
  cmd: string;
  kind: 'project';
}

/**
 * Project processes started outside onecrew (an earlier session, or by hand) that no live onecrew entry owns.
 * Roots only: a process whose parent also matches is part of the same tree.
 */
export function findLeftovers(table: ProcInfo[], runners: string[], ownedPids: Set<number>, selfPid: number): Leftover[] {
  const lowered = runners.map((r) => r.toLowerCase());
  const matches = (p: ProcInfo): 'project' | null => {
    const c = p.cmd.toLowerCase();
    if (!c) return null;
    if (lowered.some((r) => c.includes(r)) && /(-inside|-task|-part|--inside|--task)\b/.test(c)) return 'project';
    return null;
  };
  const matched = new Map<number, 'project'>();
  for (const p of table) {
    if (p.pid === selfPid || ownedPids.has(p.pid)) continue;
    const kind = matches(p);
    if (kind) matched.set(p.pid, kind);
  }
  const out: Leftover[] = [];
  for (const p of table) {
    const kind = matched.get(p.pid);
    if (!kind) continue;
    if (matched.has(p.ppid) || ownedPids.has(p.ppid)) continue;
    out.push({ pid: p.pid, created: p.created, cmd: p.cmd, kind });
  }
  return out;
}

export { run as runCapture };
