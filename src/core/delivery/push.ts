/**
 * The push delivery target (issue 262): each message goes to the hub this computer is signed in to, which notifies the
 * person's paired phones. Only a title and the role or job that sent it leave this computer; the severity, the Inbox item
 * and any link stay here. The router delivers one message at a time and waits for the answer, so the hub is called from a
 * short child process (sync-io.ts); a failure is retried by the router like any other target's.
 */
import { remoteSession } from '../hub/client.ts';
import type { Message, Target } from './router.ts';
import { postSync as httpPost } from './sync-io.ts';

/** What the hub is sent for one message, or for a digest of several. */
export function pushNote(m: Message | undefined, text: string): { title: string; source: string } {
  if (m) return { title: m.title, source: m.source };
  return { title: text.split('\n')[0]!.replace(/:$/, ''), source: 'OneCrew OS' };
}

export type PostSync = (url: string, session: string, body: unknown) => { status: number; error?: string; phones?: number };

/** Posts JSON with the hub session and waits for the answer; the session goes to the child on standard input. */
export const postSync: PostSync = (url, session, body) => {
  const r = httpPost(url, { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${session}` }, JSON.stringify(body));
  let b: { error?: unknown; phones?: unknown } = {};
  try { b = JSON.parse(r.text) as typeof b; } catch { /* no JSON */ }
  const error = typeof b.error === 'string' ? b.error : r.error;
  return { status: r.status, ...(error ? { error } : {}), ...(typeof b.phones === 'number' ? { phones: b.phones } : {}) };
};

/** Sends one notification through the hub; throws so the router retries, with what to do when only the person can fix it. */
export function sendPushNote(target: Target, m: Message | undefined, text: string, home: string, post: PostSync = postSync): void {
  const origin = `https://${target.hub}`;
  const session = remoteSession(home, origin);
  if (!session) throw new Error(`sign in to ${origin} first: onecrew hub signin --hub ${origin}`);
  const r = post(`${origin}/api/push`, session, pushNote(m, text));
  if (r.status === 401) throw new Error(`your session on ${origin} ended; sign in again with onecrew hub signin --hub ${origin}`);
  if (r.status !== 200) throw new Error(r.error ? `the hub did not notify your phones: ${r.error}` : `the hub answered ${r.status}`);
  if (!r.phones) throw new Error(`no phone of yours has notifications on: on the phone, open ${origin}/inbox/alerts and switch them on`);
}
