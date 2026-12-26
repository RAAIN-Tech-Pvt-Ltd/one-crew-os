/** The version card of the web pages: what `onecrew upgrade` does, for a computer and for the company server. */
import { behind, startUpdate, target, updateView, type UpdateView } from '../core/update/job.ts';
import { checkReleases, setChecks } from '../core/update/releases.ts';
import type { WebAction } from './server.ts';

export interface UpdatePageSeams { view?: () => UpdateView; check?: () => Promise<void>; start?: typeof startUpdate; by?: string }

export function updatePageApi(s: UpdatePageSeams = {}): { endpoints: Record<string, () => unknown>; actions: Record<string, WebAction> } {
  const view = s.view ?? (() => updateView()), start = s.start ?? startUpdate;
  const go = (asked?: string): { said: string } => {
    const to = target(view(), asked);
    start(to, s.by ? { by: s.by } : {});
    return { said: `Updating to ${to}. The page carries on by itself.` };
  };
  return {
    endpoints: { update: () => view() },
    actions: {
      'update-check': { run: async () => { await (s.check ?? (() => checkReleases(true)))(); const v = view(); if (v.problem && !v.newer.length) throw new Error(v.problem); return { said: behind(v) }; } },
      // Everything restarts, so both ways are confirmed.
      'update-apply': { confirm: true, run: (b) => go(typeof b.version === 'string' && b.version ? b.version : undefined) },
      'update-back': { confirm: true, run: () => { const v = view(); if (!v.back) throw new Error('there is no earlier version to go back to'); return go(v.back); } },
      'update-checks': { run: (b) => { setChecks(b.on === true); return { said: b.on === true ? 'A new version is looked for once a day.' : 'New versions are no longer looked for by themselves.' }; } },
    },
  };
}
