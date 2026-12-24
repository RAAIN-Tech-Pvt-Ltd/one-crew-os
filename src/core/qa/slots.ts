/** How many cases run at once on this computer, over every run of the workspace, and one at a time on a device (issue 402). */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { alive } from '../runs/store.ts';

/** Takes a slot when one is free; one whose process is gone is free. */
export function takeSlot(dir: string, name: string, most: number): (() => void) | undefined {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let i = 0; i < most; i++) {
    const file = join(dir, `${name}-${i}`);
    try { if (!alive(Number(readFileSync(file, 'utf8')))) rmSync(file, { force: true }); } catch { /* free */ }
    try { writeFileSync(file, String(process.pid), { flag: 'wx' }); return () => rmSync(file, { force: true }); } catch { /* taken */ }
  }
  return undefined;
}
export async function waitSlot(dir: string, name: string, most: number, o: { stopped: () => boolean; everyMs?: number }): Promise<(() => void) | undefined> {
  for (;;) {
    if (o.stopped()) return undefined;
    const free = takeSlot(dir, name, most);
    if (free) return free;
    await new Promise((r) => setTimeout(r, o.everyMs ?? 500));
  }
}
