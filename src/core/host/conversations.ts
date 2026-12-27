/**
 * A person's agent conversations and notes on the company server. A connected computer sends each session it holds when
 * it changed, so its person can read it anywhere they sign in and carry it on from another computer. The server keeps it for that
 * person alone: no page or command shows it to anyone else, though whoever runs the server's machine can read its
 * disk. Text with the shape of a secret is masked before it is sent and again when it arrives. What could not be sent
 * is still on the computer, and goes with the next round that reaches the server.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { redact } from '../agentops/failures.ts';
import { rules } from '../agentpane/rules.ts';
import { PaneStore, type PaneSession } from '../agentpane/sessions.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';

const NAME = /^[A-Za-z0-9][\w.-]{0,62}$/, ID = /^(s\d{1,9}|notes)$/, KEY = /^[A-Za-z0-9][\w.-]{0,62}~[0-9a-f]{8}~(s\d{1,9}|notes)$/;
/** The newest part of a long conversation is what is kept. */
export const MOST_TEXT = 300_000;
export const MOST_BODY = 1024 * 1024;
/** Per person; the ones not touched for longest make room. */
const MOST_KEPT = 1000;
/** In one round, so that a computer with years of sessions does not hold the server up. */
const A_ROUND = 20;

export interface Talk {
  computer: string; /** Tells two folders of one name on a computer apart. */ place: string; workspace: string; id: string;
  title: string; provider: string; account: string; model?: string; at: number; /** The first part was left out. */ cut?: boolean; text: string;
}
export type TalkRow = Omit<Talk, 'text'> & { key: string };
export const keyOf = (t: Pick<Talk, 'computer' | 'place' | 'id'>): string => `${t.computer}~${t.place}~${t.id}`;
export const placeKey = (root: string): string => createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 8);

const word = (v: unknown, max: number): string => redact(String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ')).trim().slice(0, max);
/** The end of the text, from the start of a line, without control characters or anything shaped like a secret. */
function body(v: unknown): { text: string; cut: boolean } {
  const clean = redact(String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ''));
  if (clean.length <= MOST_TEXT) return { text: clean, cut: false };
  const end = clean.slice(-MOST_TEXT);
  return { text: end.slice(end.indexOf('\n') + 1), cut: true };
}

/** Rebuilds a conversation from what was given, with the known fields only. Used on both sides. */
export function sanitizeTalk(raw: unknown): Talk {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (typeof r.computer !== 'string' || !NAME.test(r.computer)) throw new Error('computer is not a plain name');
  if (typeof r.place !== 'string' || !/^[0-9a-f]{8}$/.test(r.place)) throw new Error('place is not known');
  if (typeof r.id !== 'string' || !ID.test(r.id)) throw new Error('id is not a session');
  if (typeof r.at !== 'number' || !Number.isFinite(r.at) || r.at < 0) throw new Error('at is not a time');
  const b = body(r.text);
  return { computer: r.computer, place: r.place, workspace: word(r.workspace, 80) || 'workspace', id: r.id, title: word(r.title, 200) || 'Session', provider: word(r.provider, 40), account: word(r.account, 80), ...(r.model ? { model: word(r.model, 100) } : {}), at: r.at, ...(b.cut || r.cut === true ? { cut: true } : {}), text: b.text };
}

// ---- the computer's side --------------------------------------------------------------------------------------------

export interface TalkCalls { keep: (t: Talk) => Promise<void>; drop: (key: string) => Promise<void> }
const sentFile = (home: string): string => join(home, 'host', 'conversations.json');
type Sent = Record<string, Record<string, string>>;

function talkOf(store: PaneStore, s: PaneSession, computer: string): Talk {
  return sanitizeTalk({ computer, place: placeKey(store.root), workspace: basename(store.root), id: s.id, title: s.title === 'new session' ? 'New session' : s.title, provider: s.provider, account: s.account, model: s.activeModel ?? s.model, at: s.at, text: `${store.transcript(s.id, 20_000).join('\n')}\n` });
}

/** What every session here is told: the workspace's shared notes and the person's own rules. */
function notesOf(store: PaneStore, computer: string): Talk | undefined {
  const notes = store.notes().trim(), mine = rules(store.home).filter((r) => r.on).map((r) => `- ${r.text}`);
  if (!notes && !mine.length) return undefined;
  return sanitizeTalk({ computer, place: placeKey(store.root), workspace: basename(store.root), id: 'notes', title: 'Notes and rules', provider: '', account: '', at: 0, text: [...(notes ? ['Notes every session here shares', notes, ''] : []), ...(mine.length ? ['Your rules', ...mine] : [])].join('\n') });
}

/** Sends what changed since the server last took it, newest first, and takes back what was deleted here. Says how many. */
export async function syncTalks(root: string, home: string, address: string, computer: string, calls: TalkCalls): Promise<number> {
  const store = new PaneStore(root, home), mine = `${computer}~${placeKey(store.root)}~`;
  const sent = { ...readRecord<Sent>(sentFile(home), {})[address] };
  const note = (key: string, digest?: string): void => {
    if (digest) sent[key] = digest; else delete sent[key];
    writeJsonAtomic(sentFile(home), { ...readRecord<Sent>(sentFile(home), {}), [address]: sent }, 0o600);
  };
  const notes = notesOf(store, computer), used = store.list().filter((s) => store.used(s)).sort((a, b) => b.at - a.at);
  const here = new Set([...used.map((s) => `${mine}${s.id}`), ...(notes ? [`${mine}notes`] : [])]);
  let n = 0;
  for (const key of Object.keys(sent)) if (key.startsWith(mine) && !here.has(key)) { await calls.drop(key); note(key); n += 1; }
  for (const make of [...(notes ? [() => notes] : []), ...used.map((s) => () => talkOf(store, s, computer))]) {
    if (n >= A_ROUND) break;
    const t = make(), digest = createHash('sha256').update(JSON.stringify(t)).digest('hex');
    if (sent[keyOf(t)] === digest) continue;
    await calls.keep(t);
    note(keyOf(t), digest);
    n += 1;
  }
  return n;
}

/** Makes a session here that carries on one from another computer: its conversation goes along with the first request. */
export function carryHere(store: PaneStore, t: Talk, account: { id: string; provider: PaneSession['provider'] }): PaneSession {
  if (t.id === 'notes') throw new Error('those are notes, not a conversation');
  const s = store.create(account.provider, account.id);
  store.say(s.id, [...t.text.split('\n').filter((l, i, all) => l || i < all.length - 1), `-- brought from ${t.computer}, ${t.workspace}`]);
  const made: PaneSession = { ...s, title: t.title, from: s.id, at: Date.now() };
  store.save(made);
  return made;
}

// ---- the server's side ----------------------------------------------------------------------------------------------

const dirOf = (home: string, employee: string): string => { if (!NAME.test(employee)) throw new Error('not an employee id'); return join(home, 'hub', 'conversations', employee); };
const fileOf = (home: string, employee: string, key: string): string => { if (!KEY.test(key)) throw new Error('no such conversation'); return join(dirOf(home, employee), `${key}.json`); };

/** Keeps one; true when it was not there yet. */
export function storeTalk(home: string, employee: string, t: Talk): boolean {
  const dir = dirOf(home, employee), file = fileOf(home, employee, keyOf(t)), fresh = !existsSync(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.tmp`, JSON.stringify(t), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  if (fresh) for (const old of talksOf(home, employee).slice(MOST_KEPT)) dropTalk(home, employee, old.key);
  return fresh;
}

/** One person's conversations, newest first, without their text. */
export function talksOf(home: string, employee: string): TalkRow[] {
  const dir = dirOf(home, employee);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => n.endsWith('.json') && KEY.test(n.slice(0, -5))).flatMap((n) => {
    try { const { text: _, ...t } = JSON.parse(readFileSync(join(dir, n), 'utf8')) as Talk; return [{ ...t, key: n.slice(0, -5) }]; } catch { return []; }
  }).sort((a, b) => b.at - a.at);
}

export function talkBy(home: string, employee: string, key: string): Talk {
  const file = fileOf(home, employee, key);
  if (!existsSync(file)) throw new Error('no such conversation');
  return JSON.parse(readFileSync(file, 'utf8')) as Talk;
}

export function dropTalk(home: string, employee: string, key: string): boolean {
  const file = fileOf(home, employee, key), had = existsSync(file);
  rmSync(file, { force: true });
  return had;
}
