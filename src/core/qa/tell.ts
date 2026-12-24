/** Says how a run ended when nobody was watching it: one Inbox item per thing that is run, and the delivery rules (issue 402). */
import { send } from '../delivery/send.ts';
import type { Seams } from '../delivery/router.ts';
import { addNote, RoleStore } from '../roles/store.ts';
import { QA_ROLE } from './propose.ts';
import { counts, summary, type QaRun } from './runs.ts';

export function tellResults(root: string, run: QaRun, o: { home?: string; now: number; seams?: Seams }): void {
  const n = counts(run), bad = run.cases.filter((c) => c.state !== 'passed');
  const item = addNote(new RoleStore(root, o.home), QA_ROLE.name, `QA run: ${run.what}`, [
    `${summary(run)}, ${new Date(run.startedAt).toLocaleString()}.`,
    ...bad.slice(0, 20).map((c) => `${c.name}: ${c.reason ?? c.state}${c.finding ? ` (${c.finding})` : ''}`), ...(bad.length > 20 ? [`and ${bad.length - 20} more`] : []),
    `See it: onecrew qa show ${run.id}`,
  ], o.now);
  // The names of the cases are the team's own; what was seen on a screen stays in the Inbox.
  send(root, { key: `qa:${run.id}`, source: 'qa', kind: n.failed || n.blocked ? 'job-failed' : 'job-finished', severity: n.failed ? 'high' : n.blocked ? 'medium' : 'info', title: `QA run ${run.what}: ${summary(run)}`, item: item.id }, { ...(o.home ? { home: o.home } : {}), now: o.now, ...(o.seams ? { seams: o.seams } : {}) });
}
