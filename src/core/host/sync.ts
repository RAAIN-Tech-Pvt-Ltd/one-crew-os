/**
 * Keeping a connected computer's record current on the company server, by itself. The background service sends the
 * workspace's summary and the person's Inbox summary when they change, as `onecrew hub report` does by hand: names, counts
 * and states. Their agent conversations and notes go too, for them alone (`conversations.ts`), once they connected with a
 * version that says so. Nothing is lost while the server cannot be
 * reached: the runs and findings are kept on this computer, the next summary has them, and clocking in or out waits in
 * its own queue. It runs only while the person is signed in, and they can switch it off.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { sendWaiting } from '../company/day.ts';
import { kept } from '../company/day-queue.ts';
import { buildInboxSummary } from '../hub/inbox.ts';
import { hubAddress, remoteSession, sendInbox, sendReport, sendTalk } from '../hub/client.ts';
import { defaultReporter, reportFor } from '../hub/cli.ts';
import type { Http } from '../hub/signin.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { CompanyView } from './company-view.ts';
import { syncTalks } from './conversations.ts';

interface Sent { at: number; digest: string }
interface SyncFile { off?: boolean; /** Conversations go too: asked for by connecting, and switched off by the person. */ conversations?: boolean; sent?: Record<string, Sent>; problem?: { said: string; since: number } }
const file = (home: string): string => join(home, 'host', 'sync.json');
const read = (home: string): SyncFile => readRecord<SyncFile>(file(home), {});

/** A server is told again this often even when nothing changed, so that a quiet computer is not taken for a lost one. */
const AGAIN_MS = 30 * 60_000, EVERY_MS = 60_000, MOST_MS = 15 * 60_000;

export interface SyncView { on: boolean; conversations: boolean; address?: string; signedIn: boolean; /** The last time everything reached the server. */ at?: number; waiting: number; problem?: string }
export function syncView(home: string): SyncView {
  const s = read(home), address = hubAddress(home), at = Math.max(0, ...Object.values(s.sent ?? {}).map((x) => x.at));
  return { on: !s.off, conversations: !s.off && s.conversations === true, ...(address ? { address } : {}), signedIn: address !== undefined && remoteSession(home, address) !== undefined, ...(at ? { at } : {}), waiting: address ? kept(home, address).waiting.length : 0, ...(s.problem ? { problem: s.problem.said } : {}) };
}

export function setSync(home: string, on: boolean): string {
  const { off: _, ...rest } = read(home);
  writeJsonAtomic(file(home), on ? rest : { ...rest, off: true }, 0o600);
  return on ? 'This computer keeps the company server up to date while you are signed in: names, counts and states of your projects and agent runs, and your Inbox titles for you alone. Your agent conversations go too when they are on: onecrew host sync conversations on|off.' : 'This computer sends the company server nothing by itself. Clocking in and out still goes there.';
}

export function setConversations(home: string, on: boolean): string {
  writeJsonAtomic(file(home), { ...read(home), conversations: on }, 0o600);
  return on ? 'Your agent conversations and notes are kept on the company server too, for you alone: read them wherever you sign in. Secrets are masked. Whoever runs the server machine can read its disk.' : 'Your agent conversations stay on this computer from now on. What the server has stays there until you delete it on its Agents page.';
}
/** Connecting is what turns it on, and the page and command say so first; a person who switched it off keeps it off. */
export function connected(home: string): void { if (read(home).conversations === undefined) setConversations(home, true); }

/** What `onecrew host` says about it. */
export function syncLine(v: SyncView): string {
  const wait = v.waiting ? ` ${v.waiting} clock ${v.waiting === 1 ? 'entry waits' : 'entries wait'} to be sent.` : '';
  if (!v.on) return `Sync is off: onecrew host sync on.${wait}`;
  if (!v.signedIn) return `Nothing is synced until you sign in again.${wait}`;
  return `${v.problem ? `The last sync did not work: ${v.problem}.` : v.at ? `Last synced ${new Date(v.at).toISOString().slice(0, 16).replace('T', ' ')} UTC.` : 'Not synced yet; the background service does it within a minute.'} Agent conversations: ${v.conversations ? 'kept on the server for you alone' : 'only on this computer'}.${wait}`;
}

const digest = (v: object): string => createHash('sha256').update(JSON.stringify({ ...v, at: undefined })).digest('hex');

/** One round. Says whether something was sent; throws with the reason when the server could not be told. */
export async function syncOnce(root: string, home: string, o: { http?: Http; view?: CompanyView; now?: number } = {}): Promise<boolean> {
  const url = hubAddress(home), s = read(home), now = o.now ?? Date.now();
  if (!url || !remoteSession(home, url)) return false;
  await sendWaiting(o.view ?? new CompanyView(home), home);
  if (s.off) return false;
  const due = (key: string, d: string): boolean => { const had = s.sent?.[key]; return !had || had.digest !== d || now - had.at >= AGAIN_MS; };
  const done = (key: string, d: string): void => { const f = read(home); writeJsonAtomic(file(home), { ...f, sent: { ...f.sent, [key]: { at: now, digest: d } } }, 0o600); };
  const report = reportFor(root, defaultReporter(), home), inbox = buildInboxSummary({ root, home }, report.workspace, now, report.repo);
  let sent = false, problem: Error | undefined;
  // Each part goes by itself: one the server refuses does not hold back the others.
  const part = async (fn: () => Promise<boolean>): Promise<void> => { try { if (await fn()) sent = true; } catch (e) { problem ??= e as Error; } };
  await part(async () => {
    const d = digest(report), key = `${url} ${root} report`;
    if (!due(key, d)) return false;
    // A folder that is not one of this person's company repositories is not the company's to know about.
    try { await sendReport(url, report, home, o.http); } catch (e) { if (!(e as Error).message.startsWith('refused: ')) throw e; done(key, d); return false; }
    done(key, d);
    return true;
  });
  await part(async () => {
    const d = digest(inbox), key = `${url} ${root} inbox`;
    if (!due(key, d)) return false;
    await sendInbox(url, inbox, home, o.http);
    done(key, d);
    return true;
  });
  if (s.conversations) await part(async () => await syncTalks(root, home, url, defaultReporter(), { keep: (t) => sendTalk(url, home, t, o.http), drop: (drop) => sendTalk(url, home, { drop }, o.http) }) > 0);
  const f = read(home), said = problem?.message;
  if (f.problem?.said !== said) {
    const { problem: _, ...rest } = f;
    writeJsonAtomic(file(home), said ? { ...rest, problem: { said, since: now } } : rest, 0o600);
  }
  if (problem) throw problem;
  return sent;
}

/** Runs a round each minute, and waits longer each time the server does not answer, up to a quarter of an hour. */
export function syncForServer(root: string, home: string, log: (t: string) => void): () => void {
  let stopped = false, told = '', wait = EVERY_MS, timer: NodeJS.Timeout;
  const round = async (): Promise<void> => {
    try { await syncOnce(root, home); wait = EVERY_MS; told = ''; } catch (e) {
      wait = Math.min(MOST_MS, wait * 2);
      const m = (e as Error).message;
      if (m !== told) { told = m; log(`company server sync: ${m}`); }
    }
    if (!stopped) { timer = setTimeout(() => void round(), wait); timer.unref(); }
  };
  timer = setTimeout(() => void round(), 10_000);
  timer.unref();
  return () => { stopped = true; clearTimeout(timer); };
}
