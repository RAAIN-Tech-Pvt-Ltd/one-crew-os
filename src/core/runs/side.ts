/** The few rows the Agents tab shows for a session's latest run: where it is, its plan, what it asked and what it changed. */
import type { RunRecord } from './store.ts';

export function sideRunLines(r: RunRecord | undefined): string[] {
  if (!r) return ['  no run recorded yet'];
  const plan = r.plan ?? [];
  const asked = r.approvals.filter((a) => a.decision === 'requested').length;
  const allowed = r.approvals.filter((a) => a.decision === 'allowed').length;
  const refused = r.approvals.filter((a) => a.decision === 'refused').length;
  return [
    `  ${r.id} ${r.state.toLowerCase().replace(/_/g, ' ')}${r.paused ? ' (paused)' : ''}`,
    ...(plan.length ? [`  plan ${plan.filter((t) => t.status === 'completed').length} of ${plan.length} done`, `  now: ${plan.find((t) => t.status === 'in_progress')?.title ?? 'none'}`] : []),
    ...(asked ? [`  asked ${asked} · allowed ${allowed} · refused ${refused}`] : []),
    `  tools ${r.toolCalls} · changed ${r.modified.length} file(s)`,
    ...(r.tests.length ? [`  tests ${r.tests.at(-1)!.ok ? 'pass' : 'FAIL'}`] : []),
    ...(r.errors.length ? [`  error: ${r.errors.at(-1)}`] : []),
  ];
}
