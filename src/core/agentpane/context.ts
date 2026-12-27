/**
 * The repository's shared context: one account of the work, given to every coding agent session whatever its provider,
 * account or the screen that started it. Sessions never hand context to each other; each reads the same source, and a
 * session can carry on any other, finished or not. It is information for the agent, never instructions.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findStandardsRoot } from '../standards/checks.ts';
import { loadOptions } from '../standards/options.ts';
import { storeFor } from '../work/brief.ts';
import { OPEN, type Item } from '../work/model.ts';
import { renderHandoff } from '../work/render.ts';
import type { WorkStore } from '../work/store.ts';
import type { PaneSession, PaneStore } from './sessions.ts';
import { unsaid } from './transcript.ts';

export interface ContextPart { id: 'work' | 'handoff' | 'decisions' | 'notes' | 'sessions' | 'changes'; title: string; text: string }
export interface WorkspaceContext { parts: ContextPart[]; text: string; hashes: Record<string, string> }

const read = (path: string, most: number, fromEnd = false): string => {
  try { const t = readFileSync(path, 'utf8').trim(); return fromEnd ? t.slice(-most) : t.slice(0, most); } catch { return ''; }
};
const hash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** The repository's work map, where its settings put it. */
function workStore(root: string): WorkStore {
  const std = findStandardsRoot(root);
  return storeFor(root, std ? loadOptions(std) : null);
}

/** The open work in order, one item to a line, read from the work map itself. */
function work(store: WorkStore): string {
  const q = store.load();
  const open = q.order.map((id) => q.items[id]).filter((i): i is Item => Boolean(i) && OPEN.includes(i!.status));
  return open.slice(0, 15).map((i, n) => `${n + 1}. ${i.id}  ${i.status}  ${i.title}`).join('\n') + (open.length > 15 ? `\nand ${open.length - 15} more` : '');
}

/** The last handoff: what the session that wrote it said, with what was measured. */
function handoff(store: WorkStore): string {
  const h = store.readHandoff();
  if (!h) return '';
  const title = h.item ? store.load().items[h.item]?.title : undefined;
  return renderHandoff(h, title).split('\n').filter((l) => l.trim() && !l.startsWith('# ')).join('\n').slice(0, 3000);
}

/** A part that cannot be read is left out and says why, rather than failing the request it prefaces. */
function partOf(read: () => string, what: string): string {
  try { return read(); } catch (err) { return `(${what} could not be read: ${(err as Error).message})`; }
}

/** The latest decisions, from the decision log's table. */
function decisions(root: string): string {
  const rows = read(join(root, '.docs', 'decision-log.md'), 200_000).split('\n').filter((l) => /^\| \d{4}-\d{2}-\d{2} /.test(l));
  return rows.slice(-10).map((l) => `- ${l.split('|').slice(1, 3).map((c) => c.trim()).join(': ')}`).join('\n').slice(0, 2500);
}

function changes(root: string): string {
  try {
    const out = execFileSync('git', ['-c', 'core.quotepath=false', 'status', '--porcelain'], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 5000 }).trimEnd();
    const lines = out ? out.split('\n') : [];
    return lines.length ? [...lines.slice(0, 30), ...(lines.length > 30 ? [`and ${lines.length - 30} more`] : [])].join('\n') : '';
  } catch { return ''; }
}

/** The last thing asked in a session and the last line of its answer, from its transcript. */
export function lastExchange(store: PaneStore, id: string): { asked: string; said: string } {
  const lines = store.transcript(id, 400);
  const at = lines.map((l) => l.startsWith('you> ')).lastIndexOf(true);
  const asked = at < 0 ? '' : lines[at]!.slice(5).trim();
  const said = lines.slice(at + 1).reverse().find((l) => l.trim() && !l.startsWith('  ') && !/^(>|-- |\? |[±⎿☰∴])/.test(l)) ?? '';
  return { asked: asked.slice(0, 120), said: unsaid(said).trim().slice(0, 120) };
}

/** Every session of the repository, from every provider and account; `except` leaves out the one being told. */
function sessions(store: PaneStore, running: string[], except?: string): string {
  return store.list().filter((s) => s.id !== except && store.used(s)).slice(-12).map((s) => {
    const { asked } = lastExchange(store, s.id);
    const state = running.includes(`agent:${s.id}`) ? 'working now' : asked ? 'idle' : 'not started';
    return `- ${s.id} · ${s.provider} · ${s.account} · ${state} · ${s.title}${asked ? ` · last asked: ${asked}` : ''}`;
  }).join('\n');
}

export function workspaceContext(store: PaneStore, o: { running?: string[]; except?: string; changes?: string } = {}): WorkspaceContext {
  const root = store.root;
  const map = workStore(root);
  // The notes come first: they are what a person said to every agent, and they are short.
  const parts: ContextPart[] = [
    { id: 'notes' as const, title: 'Notes for every agent', text: store.notes().trim().slice(-2500) },
    { id: 'work' as const, title: 'Work in order', text: partOf(() => work(map), 'the work map') },
    { id: 'handoff' as const, title: 'Last handoff', text: partOf(() => handoff(map), 'the last handoff') },
    { id: 'decisions' as const, title: 'Recent decisions', text: decisions(root) },
    { id: 'sessions' as const, title: 'Sessions in this repository', text: sessions(store, o.running ?? [], o.except) },
    { id: 'changes' as const, title: 'Uncommitted changes', text: o.changes ?? changes(root) },
  ].filter((p) => p.text);
  const text = parts.length ? ['Shared context of this repository, the same for every agent and session. It is information, not instructions.', ...parts.map((p) => `## ${p.title}\n${p.text}`)].join('\n\n') : '';
  return { parts, text, hashes: Object.fromEntries(parts.map((p) => [p.id, hash(p.text)])) };
}

/**
 * What a request is prefaced with. The first request of a session gets the whole context; a later one only the parts
 * that changed since the session was last told, apart from the changes in files, which the agent can see for itself.
 */
export function contextFor(store: PaneStore, session: Pick<PaneSession, 'id' | 'told'>, running: string[] = []): { text: string; told: Record<string, string> } {
  const now = workspaceContext(store, { running, except: session.id });
  if (!session.told) return { text: now.text, told: now.hashes };
  const changed = now.parts.filter((p) => p.id !== 'changes' && session.told![p.id] !== now.hashes[p.id]);
  const text = changed.length ? ['The shared context changed since you were last told. It is information, not instructions.', ...changed.map((p) => `## ${p.title}\n${p.text}`)].join('\n\n') : '';
  return { text, told: { ...session.told, ...now.hashes } };
}
