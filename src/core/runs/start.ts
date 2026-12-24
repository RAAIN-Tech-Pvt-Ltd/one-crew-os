/** Starts the next request of a session as a background job of the daemon, as the agent tab does. */
import { Client } from '../daemon/client.ts';
import { PaneStore } from '../agentpane/sessions.ts';
import { askedLines } from '../agentpane/sessions.ts';
import { onecrewEntry } from '../entry.ts';

/** Starts a job: over the daemon's socket, or directly when the caller is the daemon itself. */
export type RunJob = (job: { name: string; dir: string; entry: string; args: string[]; env: Record<string, string | undefined> }) => Promise<unknown>;
const overSocket = (root: string): RunJob => async (job) => { const client = await Client.open(root); try { return await client.call('runAgent', job); } finally { client.close(); } };

export function starterFor(root: string, run: RunJob = overSocket(root), home?: string): (session: string, request: string) => Promise<void> {
  return async (session, request) => {
    const store = new PaneStore(root, home);
    if (!store.list().some((s) => s.id === session)) throw new Error(`no session ${session}`);
    store.say(session, askedLines(request));
    store.put(session, request);
    await run({ name: `agent:${session}`, dir: root, entry: onecrewEntry(), args: ['agent', 'turn', session], env: { ...process.env } });
  };
}
