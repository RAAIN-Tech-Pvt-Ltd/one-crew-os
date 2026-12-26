/**
 * What a person sets for themselves and does with their reports: their own words for the chat, for each assistant and for
 * the agents that run their jobs, where each result goes, and sending a report on. One for a person's own computer and
 * for a company server; the server says who is asking, and what they may write is checked where it is written.
 */
import { AgentOpsStore } from '../core/agentops/store.ts';
import type { ChatService } from '../core/chat/service.ts';
import { placesOf, preferences, setPlaces, setWords, type Places } from '../core/company/preferences.ts';
import { choices, placeWords, type Result } from '../core/results/places.ts';
import { readReport, reports } from '../core/results/server.ts';
import { storeAt } from '../core/roles/service.ts';
import type { WebAction } from './server.ts';

export interface MineOptions {
  root: string; home: string;
  /** Whose preferences these are; nobody named is the one person of this computer. */
  me?: string;
  /** Whose folders and chat apps count, where GitHub has to be asked who is here. */
  who: () => string | undefined;
  chat: Pick<ChatService, 'assistants'>; jobs: () => string[]; repos: () => string[];
  /** Why GitHub cannot be written to from here, when it cannot. */
  github?: () => string | undefined | Promise<string | undefined>;
  /** May read what the assistants report. */
  reads: boolean;
  send: (r: Result, to: Places) => Promise<string[]>;
}

/** The models the catalog knows for each agent, for a choice; another name can still be typed. */
export const modelsOf = (store: AgentOpsStore): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const m of store.catalog()) (out[m.provider] ??= []).push(m.model);
  return out;
};

export function minePageApi(o: MineOptions): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const { root, home, me } = o, word = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const known = (of: string): string => {
    const [kind, name = ''] = of.split(':');
    if (kind === 'job' ? !o.jobs().includes(name) : kind !== 'role' || !o.reads || !/^[\w-]{1,64}$/.test(name)) throw new Error('choose one of your jobs or an assistant');
    return of;
  };
  /** One report, found by its id among those this person may read. */
  const report = (b: Record<string, unknown>): Result => {
    const id = word(b.id);
    if (b.mine === true) { const r = me ? reports(home, me).find((x) => x.id === id) : undefined; if (r) return { of: r.from, title: r.title, lines: r.lines, at: r.at, found: true }; }
    else if (o.reads) { const it = storeAt({ root, home }).items().find((x) => x.id === id && x.kind === 'notify' && !x.findingId && !x.to); if (it) return { of: `role:${it.role}`, title: it.title, lines: it.text ?? [], at: it.updatedAt, found: true }; }
    throw new Error(`there is no report ${id}`);
  };
  return {
    endpoints: {
      'my-settings': async () => {
        const github = await o.github?.();
        const p = preferences(home, me), results = Object.fromEntries(Object.entries(p.results ?? {}).map(([k, v]) => [k, { ...v, said: placeWords(v) }]));
        return { words: { chat: p.chat ?? '', agents: p.agents ?? '', roles: p.roles ?? {} }, results, assistants: o.chat.assistants(), places: { ...choices(root, o.who()), repos: o.repos(), ...(github ? { github } : {}) }, models: modelsOf(new AgentOpsStore(`${home}/agentops`)), reads: o.reads };
      },
    },
    actions: {
      'my-words': { run: (b) => {
        const role = word(b.role);
        if (role && !o.chat.assistants().some((a) => a.name === role)) throw new Error(`there is no assistant '${role}'`);
        setWords(home, me, role ? { role: { name: role, words: b.words } } : { ...(b.chat !== undefined ? { chat: b.chat } : {}), ...(b.agents !== undefined ? { agents: b.agents } : {}) });
        return { said: 'Saved. It counts from the next answer or run, and only for you.' };
      } },
      'my-results': { run: (b) => { const to = placesOf(b); setPlaces(home, me, known(word(b.of)), to); return { said: `Its results go to ${placeWords(to)}.` }; } },
      ...(me ? { 'report-read': { run: (b: Record<string, unknown>) => { readReport(home, me, word(b.id), b.read !== false); return { said: b.read === false ? 'It is new again.' : 'Marked as read.' }; } } } : {}),
      'report-send': { run: async (b) => {
        const r = report(b), said = await o.send(r, { ...placesOf({ ...b, inbox: false }), inbox: false });
        if (said.some((l) => l.startsWith('Not delivered'))) throw new Error(said.join('\n'));
        return { said: said.join('. ') };
      } },
    },
  };
}
