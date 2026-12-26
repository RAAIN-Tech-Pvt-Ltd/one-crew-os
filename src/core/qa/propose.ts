/** What a QA run puts in the Inbox, as findings of `qa-runs` beside those of the role assistants (issues 400 and 401). */
import { createHash } from 'node:crypto';
import { recordRun, RoleStore, type RawFinding } from '../roles/store.ts';

export const QA_ROLE = { name: 'qa-runs', outputs: ['qa-script' as const, 'github-issue' as const, 'agent-rework' as const], autonomy: { 'qa-script': 'propose' as const, 'agent-rework': 'propose' as const, 'github-issue': 'propose' as const } };

export function record(store: RoleStore, f: RawFinding, now: number, trigger = 'run'): { id: string; item?: string } {
  const { log } = recordRun(store, QA_ROLE, { findings: [f] }, { now, trigger });
  if (log.outcome !== 'ok') throw new Error(`the Inbox did not take it: ${log.reason}`);
  const s = store.load(), found = s.findings.find((x) => x.role === QA_ROLE.name && x.subject === f.subject && x.kind === f.kind)!;
  const item = s.items.find((i) => i.findingId === found.id && (i.status === 'open' || i.status === 'failed'));
  return { id: found.id, ...(item ? { item: item.id } : {}) };
}

/** Asks a person whether a changed script may replace the saved one. Gives the Inbox item, or nothing when they said no to this one. */
export function proposeScript(root: string, id: string, file: string, text: string, o: { home?: string; now: number }): string | undefined {
  const store = new RoleStore(root, o.home), kind = `script ${createHash('sha256').update(text).digest('hex').slice(0, 10)}`, subject = `case ${id}`;
  // An older change to the same script no longer fits, so only the newest waits.
  const s = store.load();
  let changed = false;
  for (const f of s.findings) if (f.role === QA_ROLE.name && f.subject === subject && f.kind.startsWith('script ') && f.kind !== kind && f.status !== 'done' && f.status !== 'dismissed') {
    Object.assign(f, { status: 'done' });
    f.history.push({ at: o.now, change: 'a newer change replaced it' });
    for (const i of s.items) if (i.findingId === f.id && i.status === 'open') Object.assign(i, { status: 'read', updatedAt: o.now });
    changed = true;
  }
  if (changed) store.save(s);
  return record(store, { subject, kind, title: `The screens of ${id} changed: update its script`, detail: 'The saved script stopped, an agent finished the case, and it passed. This is what it did. Without it, each run asks a model for the steps that changed.', evidence: [{ source: 'qa', ref: `qa/cases/${id}.yaml` }], severity: 'low', confidence: 1, proposal: { output: 'qa-script', title: `Update ${file}`, sections: { file, text } } }, o.now).item;
}
