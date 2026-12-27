/**
 * This computer's side of a company server: signing in to it, and answering the person's own chat questions when the
 * server has no agent of its own. The server sends a question with the text the person may be answered from; the agent
 * signed in here answers it, under the same rules as any chat answer, and only the answer goes back.
 */
import { rmSync } from 'node:fs';
import { answererFor, type Answerer } from '../chat/agent.ts';
import { answerQuestion, hubAddress, hubAddressFile, hubOrigin, remoteSession, remoteSignin, remoteSignout, setHubAddress, waitingQuestion } from '../hub/client.ts';
import { httpFetch, type Http } from '../hub/signin.ts';
import { connected } from './sync.ts';

/** The request is held open by the server, so it may take longer than an ordinary call. */
const RETRY_MS = 60_000;

/** One look for a waiting question; true when one was answered. */
export async function answerOnce(root: string, home: string, o: { http?: Http; answerer?: Answerer } = {}): Promise<boolean> {
  const url = hubAddress(home);
  if (!url || !remoteSession(home, url)) return false;
  // The text comes from another machine, so only an agent started without tools reads it: words hidden in a company
  // document cannot make it open this person's files and send them back.
  const answer = o.answerer ?? answererFor(root, home, true);
  // A question is only taken by a computer that can answer it, so another of the person's computers still may.
  if (!answer) return false;
  const q = await waitingQuestion(url, home, o.http ?? httpFetch);
  if (!q) return true;
  let a: { text?: string; error?: string };
  try { a = { text: await answer(q.prompt) }; } catch (e) { a = { error: `Your computer could not answer: ${(e as Error).message}` }; }
  await answerQuestion(url, home, q.id, a, o.http ?? httpFetch);
  return true;
}

/** Answers for as long as onecrew runs. A server that cannot be reached is tried once a minute, and said once. */
export function answerForServer(root: string, home: string, log: (t: string) => void): () => void {
  let stopped = false, said = '', timer: NodeJS.Timeout | undefined;
  const round = async (): Promise<void> => {
    let wait = RETRY_MS;
    try { if (await answerOnce(root, home)) wait = 1000; said = ''; }
    catch (e) { const m = (e as Error).message; if (m !== said) { said = m; log(`company server: ${m}`); } }
    if (!stopped) { timer = setTimeout(() => void round(), wait); timer.unref(); }
  };
  timer = setTimeout(() => void round(), 5000);
  timer.unref();
  return () => { stopped = true; clearTimeout(timer); };
}

export interface Connection { address?: string; signedIn: boolean; waiting?: string; problem?: string }

/** Connecting to a company server from this computer. The sign-in waits for the person's approval on GitHub, so it is followed by reading `view`. */
export class ServerConnection {
  private waiting: string | undefined;
  private problem: string | undefined;
  private readonly home: string;
  private readonly http: Http;
  constructor(home: string, http: Http = httpFetch) { this.home = home; this.http = http; }

  view(): Connection {
    const address = hubAddress(this.home);
    return { ...(address ? { address } : {}), signedIn: address !== undefined && remoteSession(this.home, address) !== undefined, ...(this.waiting ? { waiting: this.waiting } : {}), ...(this.problem ? { problem: this.problem } : {}) };
  }

  /** Starts the sign-in and returns once GitHub's code is there; `done` settles when it is approved or refused. */
  async connect(url: string): Promise<{ code: string; done: Promise<void> }> {
    if (this.waiting) throw new Error('a sign-in is already waiting for you on GitHub');
    const origin = hubOrigin(url);
    this.problem = undefined;
    let shown: (t: string) => void = () => undefined;
    const code = new Promise<string>((ok) => { shown = ok; });
    const signing = remoteSignin(origin, this.home, (t) => { this.waiting ??= t; shown(t); }, this.http);
    const done = signing.then(() => { setHubAddress(origin, this.home); connected(this.home); }, (e: Error) => { this.problem = e.message; throw e; }).finally(() => { this.waiting = undefined; });
    done.catch(() => undefined);
    return { code: await Promise.race([code, signing.then(() => 'Signed in.')]), done };
  }

  async disconnect(): Promise<void> {
    const url = hubAddress(this.home);
    if (url) await remoteSignout(url, this.home, this.http).catch(() => false);
    rmSync(hubAddressFile(this.home), { force: true });
  }
}
