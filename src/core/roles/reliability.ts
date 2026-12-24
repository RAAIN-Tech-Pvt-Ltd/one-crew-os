/**
 * How reliable each role assistant is (issue 165), from what is already recorded: its runs, the workflow steps it took,
 * and how people answered what it put in the Inbox. Counts only. A run that never started, because the budget was
 * spent, says nothing about the role and is left out.
 */
import type { Item, RunLog } from './store.ts';

export interface RoleReliability {
  role: string;
  runs: number;
  /** Null when there is nothing to divide by: no data is not 0%. */
  completionRate: number | null;
  /** What it proposed that a person approved, and what they turned down or sent back. */
  approved: number;
  turnedDown: number;
  /** Workflow steps it had to do again because a person sent them back. */
  redone: number;
  /** Turned down, sent back and redone, for each run. */
  interventionsPerRun: number | null;
  /** Spend for each run that finished; null when none finished or no spend is known. */
  costPerSuccess: number | null;
}

const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);

export function roleReliability(runs: readonly RunLog[], items: readonly Item[]): RoleReliability[] {
  const started = runs.filter((r) => r.outcome !== 'refused');
  // A note between roles is not an answer from a person.
  const answered = items.filter((i) => !i.to);
  const no = (i: Item): boolean => i.status === 'rejected' || (i.reason ?? '').startsWith('sent back: ');
  return [...new Set([...started.map((r) => r.role), ...answered.filter((i) => i.status === 'done' || no(i)).map((i) => i.role)])].sort().map((role) => {
    const mine = started.filter((r) => r.role === role);
    const ok = mine.filter((r) => r.outcome === 'ok').length;
    const spent = mine.reduce((t, r) => t + (r.spent || 0), 0);
    const its = answered.filter((i) => i.role === role);
    const steps = mine.filter((r) => r.trigger.startsWith('workflow:') && r.outcome === 'ok').map((r) => r.trigger);
    const redone = steps.length - new Set(steps).size;
    const turnedDown = its.filter(no).length;
    return {
      role, runs: mine.length, completionRate: ratio(ok, mine.length), approved: its.filter((i) => i.status === 'done').length, turnedDown, redone,
      interventionsPerRun: ratio(turnedDown + redone, mine.length), costPerSuccess: ok && spent ? spent / ok : null,
    };
  });
}

export function renderRoles(rows: readonly RoleReliability[]): string[] {
  if (!rows.length) return ['No role has run yet: onecrew role setup <profile>'];
  const pct = (v: number | null): string => (v === null ? 'no data' : `${Math.round(v * 100)}%`);
  return [
    ...rows.map((r) => `${r.role.padEnd(18)} ${String(r.runs).padStart(4)} run(s)  finished ${pct(r.completionRate).padEnd(7)}  approved ${r.approved}, turned down or sent back ${r.turnedDown}, steps redone ${r.redone}  (${r.interventionsPerRun === null ? 'no data' : `${r.interventionsPerRun.toFixed(2)} a run`})  ${r.costPerSuccess === null ? 'cost not known' : `$${r.costPerSuccess.toFixed(2)} for each finished run`}`),
    'Counts only. A cost is counted when the coding agent says what a run cost.',
  ];
}
