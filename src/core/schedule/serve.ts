/**
 * A runner that stays up: it runs what is due, waits, and runs again until it is stopped. It is the same tick the
 * system scheduler calls, so a run, its history and its limit handling are the same wherever it runs. There is no
 * limit on the number of jobs here: caps belong to our platform's runner only.
 */
import { tick, type RunDeps } from './run.ts';

export async function serve(d: RunDeps, everyMs: number, signal: AbortSignal, sleep: (ms: number, signal: AbortSignal) => Promise<void> = pause, afterRun?: () => void): Promise<number> {
  let rounds = 0;
  while (!signal.aborted) {
    rounds += 1;
    try {
      const r = await tick(d);
      if (r.skipped === 'locked') d.out?.('another run is in progress on this machine; waiting');
      // After a round that ran something: send the results on (the role relay), once per round.
      else if (r.ran.length && afterRun) afterRun();
    } catch (e) {
      // A bad schedule file or a failed run must not end the runner: say so and try again next round.
      d.out?.(`ERROR: ${(e as Error).message}`);
    }
    if (signal.aborted) break;
    await sleep(everyMs, signal);
  }
  return rounds;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}
