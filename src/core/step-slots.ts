/**
 * A limit on heavy check steps across everyone on a shared server (#267). Each person's steps already run one at a
 * time (the lock in their own data home); on a server five people would still run five type checks at once. On a
 * machine marked as shared, a step also takes one of a fixed number of slots in the shared folder, and waits while all
 * are held. A laptop has no shared folder, so nothing changes there.
 *
 * A slot is a directory `steps/slot-<n>` holding the holder's process id and account. The shared folder is group-owned
 * and group-writable with no sticky bit, so a slot left by a process that died, whoever ran it, is taken over.
 */
import { availableParallelism } from 'node:os';
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isAlive } from './runs/tree.ts';
import { currentPerson } from './tenancy.ts';

export const SLOTS_ENV = 'ONECREW_STEP_SLOTS';

/** How many steps may run at once on this server: `ONECREW_STEP_SLOTS`, else half the processors, at least one. */
export function stepSlots(env: NodeJS.ProcessEnv = process.env, cpus: number = availableParallelism()): number {
  const set = env[SLOTS_ENV];
  if (set !== undefined && set !== '') {
    const n = Number(set);
    if (!Number.isInteger(n) || n < 1 || n > 256) throw new Error(`${SLOTS_ENV}=${set} is not a number of slots: give 1 to 256`);
    return n;
  }
  return Math.max(1, Math.floor(cpus / 2));
}

export interface SlotOptions {
  /** Ends the wait: the run that asked was replaced. */
  stop?: () => boolean;
  alive?: (pid: number) => boolean;
  /** Said once, when every slot is held and this step has to wait. */
  waiting?: (holders: string[]) => void;
  pause?: () => Promise<void>;
}

const holderOf = (slot: string): { pid: number; who: string } | null => {
  try {
    const [pid, who] = readFileSync(join(slot, 'pid'), 'utf8').trim().split(' ');
    return { pid: Number(pid), who: who ?? '?' };
  } catch { return null; }
};

/**
 * Takes a free slot under `<shared>/steps`, waiting while all `count` are held. Returns the release, or null when
 * `stop` ended the wait.
 */
export async function takeSlot(shared: string, count: number, o: SlotOptions = {}): Promise<(() => void) | null> {
  const alive = o.alive ?? isAlive;
  const pause = o.pause ?? (() => new Promise<void>((r) => setTimeout(r, 1000)));
  const dir = join(shared, 'steps');
  try { mkdirSync(dir); chmodSync(dir, 0o2770); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err; }
  const me = `${process.pid} ${currentPerson()?.name ?? 'unknown'}`;
  let told = false;
  for (;;) {
    if (o.stop?.()) return null;
    const holders: string[] = [];
    for (let i = 0; i < count; i++) {
      const slot = join(dir, `slot-${i}`);
      try {
        mkdirSync(slot);
        try { chmodSync(slot, 0o770); } catch { /* another file system: the slot still works for this account */ }
        writeFileSync(join(slot, 'pid'), me, { mode: 0o660 });
        return () => rmSync(slot, { recursive: true, force: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        const h = holderOf(slot);
        // A holder that died leaves its slot behind; one that has not written its id yet is given a few seconds.
        const age = Date.now() - (statSync(slot, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
        if ((h && h.pid && !alive(h.pid)) || (!h && age > 5000)) { rmSync(slot, { recursive: true, force: true }); i--; continue; }
        if (h) holders.push(h.who);
      }
    }
    if (!told) { told = true; o.waiting?.(holders); }
    await pause();
  }
}
