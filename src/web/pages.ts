/**
 * What the company pages read and change: the Inbox, Reports, Assistants, Connections and Spending, through
 * the role service that the `role` and `inbox` commands call. The pages themselves are the web application.
 */
import { AgentOpsStore } from '../core/agentops/store.ts';
import { dataHome } from '../core/paths.ts';
import { join } from 'node:path';
import { signInRequired } from '../core/company/signin-rule.ts';
import type { GitHubApi } from '../core/roles/github.ts';
import { readSchedule } from '../core/schedule/file.ts';
import { ticking } from '../core/schedule/install.ts';
import { makeReady, type Answers } from '../core/roles/ready.ts';
import { answerItem, roleSpend, briefings, connectionRows, customizeRole, inboxEntries, pauseItem, pausesView, resumePause, roleRows, roleRuns, scheduleRole, setConnection, setRepositories, switchRole, packsAt, type InboxAnswer, type MakeOptions, type Where } from '../core/roles/service.ts';
import { readSettings, ROLE_NAME } from '../core/roles/pack.ts';
import { runNow } from '../core/host/assistants.ts';
import { inventory } from '../core/company/repos.ts';
import type { WebAction } from './server.ts';
import { hasScopes, tree, scopeChoices, scopeView, setCurrentScope } from '../core/company/scopes.ts';
import { type Wide, wideFor, wideItems, wideSpend } from '../core/hub/wide.ts';
import type { Http } from '../core/hub/signin.ts';

/** A command's lines as an action's answer: the first is the headline, the rest is shown under it. */
export const told = (t: string): { said: string; lines?: string[] } => { const [said, ...lines] = t.split('\n'); return { said: said!, ...(lines.length ? { lines } : {}) }; };

const list = (v: unknown, by: RegExp): string[] => (Array.isArray(v) ? v.map(String) : String(v ?? '').split(by));
/** What the Set up form of an assistant sends. */
export const answersOf = (b: Record<string, unknown>): Answers => ({
  repositories: list(b.repositories, /[\s,]+/), objectives: list(b.objectives, /\r?\n/),
  ...(typeof b.spending === 'string' ? { spending: b.spending } : {}), ...(b.monthBudget !== undefined ? { monthBudget: Number(b.monthBudget) } : {}),
});

/** The data endpoints and actions the pages use, each one call into the role service. */
export function rolePagesApi(w: Where, api?: GitHubApi, http?: Http, o: Partial<Pick<MakeOptions, 'me' | 'mayWrite'>> = {}): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v) throw new Error(`${what} is required`); return v; };
  // Who answers, for a role that has owners: an employee id, and a stated profile that a registry overrides. Where the
  // company requires the sign-in, the answer is always this computer's GitHub sign-in, whatever was typed.
  const as = (body: Record<string, unknown>): { as?: { id: string; authority?: string } } => signInRequired(w.root) ? { as: { id: 'me' } } : typeof body.by === 'string' && body.by ? { as: { id: body.by, ...(typeof body.authority === 'string' && body.authority ? { authority: body.authority } : {}) } } : {};
  const answer = (body: Record<string, unknown>, a: InboxAnswer): Promise<unknown> => answerItem(w, text(body.id, 'id'), a, { ...as(body), ...(typeof body.reason === 'string' ? { reason: body.reason } : {}), ...(a === 'approve' && body.make && typeof body.make === 'object' ? { change: body.make as Record<string, unknown> } : {}), ...(api ? { api } : {}), ...o });
  // A wider scope adds the other workspaces' records from the hub, read only; the hub's address and sign-in are
  // this person's, kept by onecrew scope hub and onecrew hub signin.
  const inScope = async <T extends object>(none: T, read: () => T, more: (wide: Wide) => object): Promise<T & { note?: string; hub?: object }> => {
    const wide = await wideFor(w.root, w.home, http);
    if (!wide) return read();
    return { ...(wide.here ? read() : none), note: wide.note, ...(wide.from ? { hub: { from: wide.from, ...more(wide) } } : {}) };
  };
  return {
    endpoints: {
      // Records belong to this workspace, so a scope that leaves it out shows none of them, with the reason.
      inbox: (q) => {
        const role = q.get('role') || undefined;
        if (role !== undefined && !ROLE_NAME.test(role)) throw new Error('role is a role name, such as team-lead');
        // Notes sent to one role are this workspace's own: the hub's summaries do not say who a note went to.
        return inScope({ items: [], paused: [] } as { items: ReturnType<typeof inboxEntries>; paused: ReturnType<typeof pausesView> }, () => ({ items: inboxEntries(w, q.get('all') === '1', role), paused: pausesView(w) }), (wide) => ({ items: role === undefined ? wideItems(wide, q.get('all') === '1') : [] }));
      },
      briefings: () => inScope({ briefings: [] }, () => ({ briefings: briefings(w) }), (wide) => ({ briefings: wide.workspaces.flatMap((x) => x.briefings.map((b) => ({ ...b, workspace: x.workspace }))).sort((a, b) => b.at - a.at) })),
      roles: async () => {
        const waits = readSchedule(w.root).jobs.some((j) => j.check === 'role' && !j.runner && !j.paused);
        return { ...roleRows(w), zone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...(waits ? { ticking: await ticking(w.root, w.home) } : {}) };
      },
      connections: () => ({
        connections: connectionRows(w), repositories: readSettings(w.root).repositories ?? [],
        known: [...new Set([...tree(w.root).projects.flatMap((p) => p.repos ?? []), ...inventory(w.root).filter((r) => !r.archived).map((r) => r.fullName)])].sort(),
      }),
      roleruns: () => inScope({ runs: [], spend: [] }, () => ({ runs: roleRuns(w, 1000), spend: roleSpend(w) }), (wide) => ({ runs: wide.workspaces.flatMap((x) => x.runs.map((r) => ({ ...r, workspace: x.workspace }))).sort((a, b) => b.at - a.at).slice(0, 100), spend: wideSpend(wide) })),
      scope: () => ({ ...scopeView(w.root, w.home), choices: hasScopes(w.root) ? scopeChoices(w.root) : [] }),
    },
    actions: {
      // Approving writes outside this computer (an issue), so the browser must say it means it.
      'inbox-approve': { confirm: true, run: (b) => answer(b, 'approve') },
      'inbox-reject': { run: (b) => answer(b, 'reject') },
      'inbox-return': { run: (b) => answer(b, 'return') },
      'inbox-pause': { run: (b) => ({ said: pauseItem(w, text(b.id, 'id'), { ...as(b), ...(api ? { api } : {}), ...(typeof b.scope === 'string' ? { scope: b.scope } : {}), ...(typeof b.length === 'string' ? { length: b.length } : {}) }) }) },
      'inbox-resume': { run: (b) => ({ said: resumePause(w, text(b.id, 'id')) }) },
      'inbox-done': { run: (b) => answer(b, 'done') },
      role: { run: (b) => ({ said: switchRole(w, text(b.name, 'name'), b.on === true) }) },
      connection: { run: (b) => ({ said: setConnection(w.root, text(b.name, 'name'), b.on === true) }) },
      'role-schedule': { run: (b) => ({ said: scheduleRole(w, text(b.name, 'name'), text(b.at, 'when it runs')) }) },
      'role-run': { run: async (b) => told(await runNow(w, text(b.name, 'name'))) },
      'role-setup': { run: (b) => {
        const name = text(b.name, 'name'), pack = packsAt(w).packs.find((p) => p.name === name);
        if (!pack) throw new Error(`no role '${name}'`);
        return { said: [...makeReady(w.root, pack, answersOf(b)), switchRole(w, name, true)].join(' ') };
      } },
      'role-custom': { run: (b) => {
        const t = (k: string): string | undefined => (typeof b[k] === 'string' ? b[k] as string : undefined);
        return { said: customizeRole(w, text(b.name, 'name'), { instructions: t('instructions'), account: t('account'), model: t('model'), effort: t('effort') }, new AgentOpsStore(join(w.home ?? dataHome(), 'agentops')).accounts()) };
      } },
      'role-repositories': { run: (b) => ({ said: setRepositories(w.root, Array.isArray(b.repositories) ? b.repositories.map(String) : String(b.repositories ?? '').split(/[\s,]+/)) }) },
      scope: { run: (b) => ({ said: `Scope: ${setCurrentScope(w.root, text(b.scope, 'scope'), w.home)}` }) },
    },
  };
}
