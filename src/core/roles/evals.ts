/**
 * How well a role finds what it should: its findings on a fixture company with planted problems, scored against the
 * problems that were planted. A role's precision or recall falling below what was last released is a regression.
 */
import type { RawFinding } from './store.ts';

export interface Expected { subject: string; kind: string }
export interface Score { found: number; planted: number; right: number; precision: number; recall: number }

const key = (x: Expected): string => `${x.subject}\n${x.kind}`;
const ratio = (a: number, b: number): number => (b ? Math.round((a / b) * 1000) / 1000 : 1);

export function score(planted: readonly Expected[], found: readonly RawFinding[]): Score {
  const want = new Set(planted.map(key));
  const got = new Set(found.map((f) => key(f)));
  const right = [...got].filter((k) => want.has(k)).length;
  return { found: got.size, planted: want.size, right, precision: ratio(right, got.size), recall: ratio(right, want.size) };
}

/** Each role whose precision or recall is below its released value, with both numbers. */
export function regressions(now: Record<string, Score>, released: Record<string, { precision: number; recall: number }>): string[] {
  const out: string[] = [];
  for (const [role, was] of Object.entries(released)) {
    const is = now[role];
    if (!is) { out.push(`${role}: no score this time; its fixture did not run`); continue; }
    if (is.recall < was.recall) out.push(`${role}: recall ${is.recall} is below the released ${was.recall}`);
    if (is.precision < was.precision) out.push(`${role}: precision ${is.precision} is below the released ${was.precision}`);
  }
  return out;
}
