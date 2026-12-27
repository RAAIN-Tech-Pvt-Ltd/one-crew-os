/**
 * Agent sessions of one workspace, and the context every one of them is given, whatever its provider or account: the
 * last handoff and the notes the person keeps for agents. Stored outside the repository.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { dataHome } from '../paths.ts';
import { redact } from '../agentops/failures.ts';
import { findSecrets } from '../standards/checks.ts';
import type { TaskKind } from '../routing/kinds.ts';
import { withLock } from '../lock.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import type { Handover } from './handover.ts';
import { saidLines } from './transcript.ts';
import type { PaneProvider } from './adapters.ts';
import { forgetSession } from './rules.ts';

export const SESSION_MODES = ['ask', 'auto', 'pinned'] as const;
export type SessionMode = (typeof SESSION_MODES)[number];

export interface PaneSession {
  id: string;
  provider: PaneProvider;
  account: string;
  title: string;
  /** The provider's own id, used to carry the conversation on. */
  resume?: string;
  /** Every provider id this conversation has had, so its records are not listed a second time as outside ones. */
  ids?: string[];
  /** The outside conversation this was opened from; it stays listed with the outside ones. */
  adopted?: string;
  edits: boolean;
  /** The session this one carries on; its conversation is given with the first request. */
  from?: string;
  /** What of the shared context the session was last told, by part. */
  told?: Record<string, string>;
  /** The folder it runs in, when it was started in a folder inside the workspace. */
  dir?: string;
  /** Tools the person allowed after the agent asked and was refused. */
  allowed?: string[];
  /** The model the person pinned with /model; absent while each turn's is chosen. */
  model?: string;
  /** The route (provider:model@account) of each stage, set with /plan-with, /implement-with and /review-with. */
  stages?: Partial<Record<'plan' | 'implement' | 'review', string>>;
  /** How hard it thinks, set with /thinking. */
  effort?: string;
  /** Whether a task may move to another agent: ask first, do it, or never; absent means the person's default. */
  mode?: SessionMode;
  /** For a session that does a task of another one: which, and why the task came here. */
  parent?: { id: string; why: string };
  /** A task that may go to another agent: asked about and waiting for yes or no, or agreed to. */
  handover?: Handover;
  /** Results that came back from linked sessions, told with the next request. */
  back?: string;
  /** The model and effort the last turn was given by the list for its kind of work. */
  routed?: { model?: string; effort?: string };
  /** The kinds of the last two turns, oldest first. */
  kinds?: TaskKind[];
  /** The kind the person gave the next request, with /kind. */
  kind?: TaskKind;
  /** The model the program said it is running, from its last turn. */
  activeModel?: string;
  /** How full the conversation's window is, and the share of the five hour limit used, as the program last said. */
  context?: { used?: number; window?: number };
  limit?: number;
  /** The commands and skills the program reported it offers. */
  commands?: string[];
  at: number;
}

/** How a request stands in the transcript. */
export const askedLines = (request: string): string[] => ['', `you> ${request.split('\n').join('\n     ')}`];

/** The foldable sections of the sessions column. */
export const PANE_SECTIONS = ['outside'] as const;
export type PaneSection = typeof PANE_SECTIONS[number];
export interface PaneLayout { open: boolean; /** Whether the details are shown. */ info?: boolean; folded: PaneSection[]; /** The account used last in this workspace. */ account?: string }

/**
 * A line without what moves a terminal's cursor. A file with Windows line endings leaves a carriage return at the end
 * of a line, and drawing it would write the rest of the row over the menu and the list at its left.
 */
const plain = (l: string): string => l.replace(/\u001b\[[\d;?]*[ -/]*[@-~]/g, '').replace(/\r+$/, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');

/** How much of a session is read for the screen: what its steps gave back is part of it. */
export const SCREEN_LINES = 1500;

export class PaneStore {
  readonly dir: string;
  readonly root: string;
  readonly home: string;
  constructor(root: string, home: string = dataHome()) {
    this.root = resolve(root);
    this.home = home;
    this.dir = join(home, 'agentpane', createHash('sha256').update(this.root.toLowerCase()).digest('hex').slice(0, 16));
  }

  list(): PaneSession[] {
    return readRecord<PaneSession[]>(join(this.dir, 'sessions.json'), []);
  }

  /** Changes the list while no other window can, so a session started in each of two is kept. */
  private alone<T>(fn: () => T): T { return withLock(join(this.dir, 'sessions.lock'), fn); }

  save(session: PaneSession): void {
    this.alone(() => {
      mkdirSync(this.dir, { recursive: true });
      // The folder is named by a hash of the workspace; this lets the approval center find the workspace from the folder.
      if (!existsSync(join(this.dir, 'workspace'))) writeFileSync(join(this.dir, 'workspace'), this.root);
      const all = this.list();
      const i = all.findIndex((s) => s.id === session.id);
      const ids = [...new Set([...(all[i]?.ids ?? []), ...(session.ids ?? []), ...(session.resume ? [session.resume] : [])])];
      const kept = ids.length ? { ...session, ids } : session;
      if (i < 0) all.push(kept); else all[i] = kept;
      writeJsonAtomic(join(this.dir, 'sessions.json'), all);
    });
  }

  create(provider: PaneProvider, account: string): PaneSession {
    return this.alone(() => {
      // A number is never given twice: a new session must not look like the one just deleted.
      const n = this.list().reduce((m, s) => Math.max(m, Number(s.id.slice(1)) || 0), this.lastNumber()) + 1;
      const session: PaneSession = { id: `s${n}`, provider, account, title: 'new session', edits: false, at: Date.now() };
      this.save(session);
      return session;
    });
  }

  /** A session of another account that carries one on: its conversation goes along with the first request. */
  carryOn(from: PaneSession, provider: PaneProvider, account: string): PaneSession {
    const s: PaneSession = { ...this.create(provider, account), title: `${from.title} (from ${from.id})`.slice(0, 48), from: from.id, edits: from.edits };
    this.save(s);
    this.say(s.id, [`carries on ${from.id} (${from.provider} · ${from.account}): a summary of it, what changed, its checks and the shared context go with your first request`]);
    return s;
  }

  private lastNumber(): number {
    try { return Number(readFileSync(join(this.dir, 'last-session'), 'utf8')) || 0; } catch { return 0; }
  }

  /** Whether anything was ever asked or said in a session; one that was not is a blank page, not a session to list. */
  used(session: PaneSession): boolean {
    return session.title !== 'new session' || Boolean(session.resume || session.from || session.adopted) || existsSync(join(this.dir, `${session.id}.log`)) || existsSync(join(this.dir, `${session.id}.request`));
  }

  /** The provider ids of conversations deleted here: they are never listed again. */
  deleted(): string[] {
    return readRecord<string[]>(join(this.dir, 'deleted.json'), []);
  }

  /**
   * Forgets a session and what OneCrew OS kept of it, and stops listing its conversation. The program's own record of
   * the conversation is not touched.
   */
  remove(id: string): void {
    this.alone(() => {
      const gone = this.list().find((s) => s.id === id);
      const ids = [...(gone?.ids ?? []), ...(gone?.resume ? [gone.resume] : []), ...(gone?.adopted ? [gone.adopted] : [])];
      mkdirSync(this.dir, { recursive: true });
      if (ids.length) writeJsonAtomic(join(this.dir, 'deleted.json'), [...new Set([...this.deleted(), ...ids])]);
      writeFileSync(join(this.dir, 'last-session'), String(Math.max(this.lastNumber(), Number(id.slice(1)) || 0)));
      writeJsonAtomic(join(this.dir, 'sessions.json'), this.list().filter((s) => s.id !== id));
      for (const ext of ['log', 'request', 'waiting', 'draft']) rmSync(join(this.dir, `${id}.${ext}`), { force: true });
      // A personal rule aimed at this session no longer reaches it; one aimed only at deleted sessions goes.
      forgetSession(this.home, this.root, id);
    });
  }

  /** Requests typed while the agent was answering, in order. */
  waitingIn(id: string): string[] { return readRecord<string[]>(join(this.dir, `${id}.waiting`), []); }
  wait(id: string, request: string): void { this.alone(() => { mkdirSync(this.dir, { recursive: true }); writeJsonAtomic(join(this.dir, `${id}.waiting`), [...this.waitingIn(id), request], 0o600); }); }
  /** Takes them out, so each is sent once. */
  unwait(id: string): string[] {
    if (!existsSync(join(this.dir, `${id}.waiting`))) return [];
    return this.alone(() => { const all = this.waitingIn(id); rmSync(join(this.dir, `${id}.waiting`), { force: true }); return all; });
  }

  /** Stops listing a conversation the program itself holds. */
  hide(conversation: string): void {
    this.alone(() => { mkdirSync(this.dir, { recursive: true }); writeJsonAtomic(join(this.dir, 'deleted.json'), [...new Set([...this.deleted(), conversation])]); });
  }

  transcript(id: string, last = 400): string[] {
    try { return readFileSync(join(this.dir, `${id}.log`), 'utf8').split('\n').slice(0, -1).slice(-last).map(plain); } catch { return []; }
  }

  say(id: string, lines: string[]): void {
    if (!lines.length) return;
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(join(this.dir, `${id}.log`), lines.map((l) => `${redact(plain(l))}\n`).join(''));
  }

  /** The line the agent is writing now, not yet part of the transcript; empty takes it away. */
  draft(id: string, text: string): void {
    const file = join(this.dir, `${id}.draft`);
    if (text) writeFileSync(file, redact(plain(text)), { mode: 0o600 }); else rmSync(file, { force: true });
  }
  drafted(id: string): string[] {
    try { return saidLines(readFileSync(join(this.dir, `${id}.draft`), 'utf8')); } catch { return []; }
  }

  /** The request waits here between the screen and the process that runs it, so it is never a command argument. */
  put(id: string, request: string): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, `${id}.request`), request, { mode: 0o600 });
  }

  take(id: string): string | null {
    const file = join(this.dir, `${id}.request`);
    if (!existsSync(file)) return null;
    const request = readFileSync(file, 'utf8');
    rmSync(file, { force: true });
    return request;
  }

  /** How the Agents tab was left: the sessions column shown or hidden, its folded sections and the account used last. Null before it is first changed. */
  layout(): PaneLayout | null {
    try {
      const raw = JSON.parse(readFileSync(join(this.dir, 'layout.json'), 'utf8')) as Partial<PaneLayout>;
      if (typeof raw.open !== 'boolean' || !Array.isArray(raw.folded)) return null;
      return { open: raw.open, ...(typeof raw.info === 'boolean' ? { info: raw.info } : {}), folded: raw.folded.filter((f): f is PaneSection => (PANE_SECTIONS as readonly string[]).includes(f as string)), ...(typeof raw.account === 'string' ? { account: raw.account } : {}) };
    } catch { return null; }
  }

  saveLayout(layout: PaneLayout): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, 'layout.json'), `${JSON.stringify(layout)}\n`);
  }

  notes(): string {
    try { return readFileSync(join(this.dir, 'notes.md'), 'utf8'); } catch { return ''; }
  }

  note(line: string): void {
    if (findSecrets(line).length) throw new Error('that looks like a secret; it is not stored');
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(join(this.dir, 'notes.md'), `- ${line}\n`);
  }
}
