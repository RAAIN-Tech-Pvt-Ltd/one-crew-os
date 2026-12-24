/**
 * A wider scope across workspaces (#254). Each workspace keeps only its own records, so when the chosen scope reaches
 * past this workspace the terminal and the local web ask the hub for the rest: the person's own Inbox summaries that
 * their other workspaces sent (`onecrew hub report --to <hub>`), each placed in the scope tree by the hub from its
 * repository. Read only: an item from another workspace is answered in that workspace or on the phone.
 */
import { scopeView, workspaceScopes } from '../company/scopes.ts';
import { SEVERITIES } from '../roles/store.ts';
import { dataHome } from '../paths.ts';
import { hubAddress, hubInboxes, remoteSession } from './client.ts';
import { sanitizeInbox, type InboxSummary } from './inbox.ts';
import { originRepo, workspaceName } from './report.ts';
import { httpFetch, type Http } from './signin.ts';

const SCOPE = /^(company|(department|product|project):[\w.-]{1,64})$/;

export interface WideWorkspace extends InboxSummary { chain: string[] }
export interface Wide {
  /** The scope shown. */
  scope: string;
  /** Whether this workspace's own records belong to it. */
  here: boolean;
  /** The hub the other workspaces came from, when it was read. */
  from?: string;
  /** The other workspaces in the scope, as the hub holds them for this person. */
  workspaces: WideWorkspace[];
  /** What to tell the person about what is shown. */
  note: string;
}

const utc = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/**
 * What the current scope adds beyond this workspace, or undefined when the scope is this workspace's own project.
 * Never throws: a hub that cannot be read becomes the note.
 */
export async function wideFor(root: string, home: string = dataHome(), http: Http = httpFetch): Promise<Wide | undefined> {
  const v = scopeView(root, home);
  if (v.here && v.scope === workspaceScopes(root)[0]) return undefined;
  const lead = v.here ? `Showing ${v.scope}: this workspace's records` : `Scope ${v.scope} does not include this workspace`;
  const back = v.here ? '' : ' onecrew scope .. goes back.';
  const base = { scope: v.scope, here: v.here, workspaces: [] as WideWorkspace[] };
  const origin = hubAddress(home);
  if (!origin) return { ...base, note: `${lead}. Other workspaces' records come from the company hub: onecrew scope hub https://<address>, then onecrew hub signin --hub <address>.${back}` };
  if (!remoteSession(home, origin)) return { ...base, note: `${lead}. Other workspaces' records come from ${origin}: sign in with onecrew hub signin --hub ${origin}.${back}` };
  let raw: unknown[];
  try { raw = await hubInboxes(origin, home, http); } catch (e) { return { ...base, note: `${lead}. ${origin} could not be read: ${(e as Error).message}.${back}` }; }
  const mine = { workspace: workspaceName(root), repo: originRepo(root) ?? '' };
  const workspaces: WideWorkspace[] = [];
  for (const x of raw) {
    const c = (x && typeof x === 'object' ? (x as { chain?: unknown }).chain : undefined);
    const chain = Array.isArray(c) ? c.filter((s): s is string => typeof s === 'string' && SCOPE.test(s)) : [];
    if (!chain.includes(v.scope)) continue;
    let s: InboxSummary;
    try { s = sanitizeInbox(x); } catch { continue; }
    if (s.workspace === mine.workspace && (s.repo ?? '') === mine.repo) continue;
    workspaces.push({ ...s, chain });
  }
  const ats = workspaces.map((x) => x.at).sort();
  const times = ats.length ? `, sent ${ats[0] === ats.at(-1) ? `at ${utc(ats[0]!)}` : `between ${utc(ats[0]!)} and ${utc(ats.at(-1)!)}`}` : '';
  const count = workspaces.length ? `${workspaces.length} other workspace(s) from ${origin}${times}` : `no other workspace of yours on ${origin} is in it`;
  return { ...base, from: origin, workspaces, note: `${lead}; ${count}. Items from another workspace are answered there or on your phone.${back}` };
}

export interface WideItem { workspace: string; at: string; id: string; kind: string; role: string; title: string; severity: string; status: string }

/** The other workspaces' Inbox items, open or failed unless `all`, most severe and newest first. */
export function wideItems(w: Wide, all = false): WideItem[] {
  const rank = (s: string): number => (SEVERITIES as readonly string[]).indexOf(s);
  return w.workspaces.flatMap((x) => x.items.filter((i) => all || i.status === 'open' || i.status === 'failed').map((i) => ({ workspace: x.workspace, at: x.at, id: i.id, kind: i.kind, role: i.role, title: i.title, severity: i.severity, status: i.status, createdAt: i.createdAt })))
    .sort((a, b) => rank(b.severity) - rank(a.severity) || b.createdAt - a.createdAt)
    .map(({ createdAt: _, ...i }) => i);
}

/** Each workspace's spend rows, and the totals across them by role. */
export function wideSpend(w: Wide): { rows: (InboxSummary['spend'][number] & { workspace: string })[]; byRole: { role: string; spent: number; runs: number; ok: number; failed: number; refused: number }[] } {
  const rows = w.workspaces.flatMap((x) => x.spend.map((s) => ({ ...s, workspace: x.workspace })));
  const by = new Map<string, { role: string; spent: number; runs: number; ok: number; failed: number; refused: number }>();
  for (const r of rows) {
    const t = by.get(r.role) ?? { role: r.role, spent: 0, runs: 0, ok: 0, failed: 0, refused: 0 };
    t.spent += r.spent; t.runs += r.runs; t.ok += r.ok; t.failed += r.failed; t.refused += r.refused;
    by.set(r.role, t);
  }
  return { rows, byRole: [...by.values()].sort((a, b) => b.spent - a.spent || a.role.localeCompare(b.role)) };
}
