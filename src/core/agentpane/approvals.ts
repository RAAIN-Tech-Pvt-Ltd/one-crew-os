/**
 * The requests waiting for a person, across the sessions of one workspace or of every workspace on this computer, and
 * the answers to them. A list offers only yes and no. The open session, where the whole request is on screen, also
 * offers what the terminal's card does: allowing a tool for the session, which a high risk never gets, and asking for
 * another way.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { answerAsk, askFile, type Answer } from './permit.ts';
import { PaneStore } from './sessions.ts';

export interface Approval { session: string; provider: string; account: string; tool: string; detail: string; tier?: string }

export const WEB_ANSWERS: readonly Answer[] = ['yes', 'no'];
export const SESSION_ANSWERS: readonly Answer[] = ['yes', 'no', 'always', 'modify'];

function readAsk(store: PaneStore, id: string): { tool: string; detail?: string; tier?: string } | undefined {
  try { return JSON.parse(readFileSync(askFile(store, id), 'utf8')) as { tool: string; detail?: string; tier?: string }; } catch { return undefined; }
}

export function pendingApprovals(store: PaneStore): Approval[] {
  return store.list().flatMap((s) => {
    const ask = readAsk(store, s.id);
    return ask ? [{ session: s.id, provider: s.provider, account: s.account, tool: String(ask.tool), detail: String(ask.detail ?? ''), ...(ask.tier ? { tier: ask.tier } : {}) }] : [];
  });
}

/** Answers the request a session is waiting on. A session with nothing pending is an error, so a stale button does nothing. */
export function answerApproval(store: PaneStore, session: string, answer: string, whole = false): string {
  if (!((whole ? SESSION_ANSWERS : WEB_ANSWERS) as readonly string[]).includes(answer)) throw new Error(`${whole ? `the answers are ${SESSION_ANSWERS.join(', ')}` : 'a list answers yes or no only; open the session for the others'}`);
  const ask = readAsk(store, session);
  if (!ask) throw new Error(`session ${session} is not waiting for an answer`);
  if (answer === 'always' && ask.tier === 'high') throw new Error('a high risk is allowed once, never for the whole session');
  answerAsk(store, session, answer as Answer);
  return `${session}: ${answer} to ${ask.tool}`;
}

/** A request with the workspace it waits in. */
export interface WorkspaceApproval extends Approval { workspace: string; name: string; here: boolean }

/**
 * The session stores on this computer: this workspace's and every other one whose folder says which workspace it is.
 * A folder whose recorded workspace does not hash to that folder is skipped, so a written file cannot point elsewhere.
 */
export function paneStores(current: PaneStore): PaneStore[] {
  const base = join(current.home, 'agentpane');
  const found = new Map<string, PaneStore>([[current.dir, current]]);
  let dirs: string[] = [];
  try { dirs = readdirSync(base); } catch { /* no sessions yet */ }
  for (const d of dirs) {
    let root: string;
    try { root = readFileSync(join(base, d, 'workspace'), 'utf8').trim(); } catch { continue; }
    if (!root) continue;
    const store = new PaneStore(root, current.home);
    if (store.dir === join(base, d) && !found.has(store.dir)) found.set(store.dir, store);
  }
  return [...found.values()];
}

/** Every request waiting for a person on this computer, this workspace's first. */
export function pendingAcross(current: PaneStore): WorkspaceApproval[] {
  return paneStores(current).flatMap((s) => pendingApprovals(s).map((a) => ({ ...a, workspace: s.root, name: basename(s.root), here: s.dir === current.dir })));
}

/** Answers a request in this workspace, or in another one on this computer that `pendingAcross` lists. */
export function answerAcross(current: PaneStore, workspace: string | undefined, session: string, answer: string, whole = false): string {
  if (workspace === undefined || workspace === current.root) return answerApproval(current, session, answer, whole);
  const store = paneStores(current).find((s) => s.root === workspace);
  if (!store) throw new Error(`no agent sessions are known in ${workspace}`);
  return `${basename(store.root)} ${answerApproval(store, session, answer, whole)}`;
}
