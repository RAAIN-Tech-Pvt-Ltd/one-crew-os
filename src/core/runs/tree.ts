/** Process-tree control for a run's provider program: list, signal, pause, kill. */
import { execFileSync } from 'node:child_process';

const win = (): boolean => process.platform === 'win32';

/** Every descendant of `pid`, children before parents. Empty where the process table cannot be read. */
export function descendants(pid: number): number[] {
  if (win()) return [];
  let table: string;
  try { table = execFileSync('ps', ['-e', '-o', 'pid=,ppid='], { encoding: 'utf8', windowsHide: true }); } catch { return []; }
  const kids = new Map<number, number[]>();
  for (const l of table.split('\n')) {
    const [p, pp] = l.trim().split(/\s+/).map(Number);
    if (p && pp !== undefined) kids.set(pp, [...(kids.get(pp) ?? []), p]);
  }
  const out: number[] = [];
  const walk = (n: number) => { for (const k of kids.get(n) ?? []) { walk(k); out.push(k); } };
  walk(pid);
  return out;
}

export function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** Ends the program and everything it started. */
export function killTree(pid: number): void {
  if (win()) { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* already gone */ } return; }
  const all = [...descendants(pid), pid];
  for (const p of all) { try { process.kill(p, 'SIGKILL'); } catch { /* already gone */ } }
}

/** Suspends or continues the program and what it started. False where the system has no supported way. */
export function suspend(pid: number, on: boolean): boolean {
  if (win()) return false;
  for (const p of [...descendants(pid), pid]) { try { process.kill(p, on ? 'SIGSTOP' : 'SIGCONT'); } catch { /* already gone */ } }
  return true;
}

/** Interrupts the current step, as Ctrl-C would. False where the system has no supported way. */
export function interrupt(pid: number): boolean {
  if (win()) return false;
  try { process.kill(pid, 'SIGINT'); return true; } catch { return false; }
}
