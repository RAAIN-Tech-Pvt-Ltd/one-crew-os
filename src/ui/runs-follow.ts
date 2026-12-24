/**
 * Following agent runs in the deck. The runs list is read again while it shows a run that has not ended, so the deck
 * follows a run the way the web's run view does, and stops reading once every run shown has ended.
 */
import { FINAL, STATES } from '../core/runs/store.ts';

const WORKING: readonly string[] = STATES.filter((s) => !FINAL.includes(s));

/** How often a list with a live run is read again. */
export const FOLLOW_MS = 2000;

/** Whether `onecrew runs` output shows a run that has not ended: each run's line is its id, then its state. */
export function hasLiveRun(lines: readonly string[]): boolean {
  return lines.some((l) => WORKING.includes(/^\S+\s+([A-Z_]+)\b/.exec(l.trim())?.[1] ?? ''));
}

/** Whether the shown runs list should be read again now: it finished reading at least FOLLOW_MS ago and a run is live. */
export function shouldFollow(answer: { lines: readonly string[]; running: boolean; at?: number } | undefined, now: number): boolean {
  return !!answer && !answer.running && answer.at !== undefined && now - answer.at >= FOLLOW_MS && hasLiveRun(answer.lines);
}
