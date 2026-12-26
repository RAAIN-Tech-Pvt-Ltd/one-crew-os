/**
 * Testing and releasing from the company's server while the work stays on the person's computer. The computer shows the
 * server how its workspace stands and does a short list of things when its own person asks for them there. It is off
 * until that person allows it on the computer itself. The server names an action and a few plain values; the commands
 * that run are the ones in the repository on this computer, and nothing the server sends can change them.
 */
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { hubAddress, remoteSession, reportComputer, settleTask } from '../hub/client.ts';
import { httpFetch, type Http } from '../hub/signin.ts';
import * as flow from '../release/flow.ts';
import { repoRoot } from '../repo/api.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';

export const ALLOWS = ['off', 'tests', 'all'] as const;
export type Allows = (typeof ALLOWS)[number];
export const ALLOWED: Record<Allows, string> = {
  off: 'nothing can be started here from the company server',
  tests: 'tests, bug reports and the release steps before production can be started here from the company server',
  all: 'every release step, production too, can be started here from the company server',
};
export interface Task { id: string; action: string; body: Record<string, unknown> }
export type Act = (body: Record<string, unknown>) => unknown;

const TESTS = ['qa-start', 'qa-stop', 'qa-pull', 'qa-rework', 'release-plan', 'inbox-approve'];
const PRODUCTION = ['release-no-go', 'release-rollback', 'release-abandon'];
/** What the server may name at all; the rest of the page is arranged on the computer. */
export const REMOTE = [...TESTS, 'release-step', ...PRODUCTION];

const file = (home: string): string => join(home, 'host', 'runs.json');
interface Kept { allows: Allows; id: string }
const kept = (home: string): Kept => { const k = readRecord<Partial<Kept>>(file(home), {}); return { allows: ALLOWS.includes(k.allows!) ? k.allows! : 'off', id: k.id ?? '' }; };
export const allows = (home: string): Allows => kept(home).allows;
export function setAllows(home: string, to: string): string {
  if (!(ALLOWS as readonly string[]).includes(to)) throw new Error(`choose ${ALLOWS.join(', ')}`);
  writeJsonAtomic(file(home), { allows: to, id: kept(home).id || randomBytes(6).toString('hex') }, 0o600);
  const said = ALLOWED[to as Allows];
  return `${said[0]!.toUpperCase()}${said.slice(1)}.`;
}

/** Whether this task may run here, decided on this computer from its own release and nothing the server says. */
export function refusal(root: string, level: Allows, t: Task): string | undefined {
  if (level === 'off') return 'this computer does not let the company server start anything';
  if (!REMOTE.includes(t.action)) return 'that is only done on the computer itself';
  if (level === 'all' || TESTS.includes(t.action)) return undefined;
  if (t.action === 'release-step') {
    const r = flow.openRelease(repoRoot(root)), asks = flow.stepAsks(repoRoot(root), r), env = flow.config(repoRoot(root)).environments.find((e) => e.name === asks.target);
    if (['cut', 'candidate', 'test'].includes(asks.name) || (['deploy', 'smoke'].includes(asks.name) && env && !flow.needsApproval(env))) return undefined;
  }
  return 'this computer lets the company server start tests and the steps before production only';
}

/** One look: says how this computer stands, and does what its person asked for on the server. True when something was done. */
export async function workOnce(root: string, home: string, o: { view: () => object; actions: Record<string, Act>; log?: (t: string) => void; http?: Http }): Promise<boolean> {
  const url = hubAddress(home), { allows: level, id } = kept(home);
  if (!url || level === 'off' || !remoteSession(home, url)) return false;
  const http = o.http ?? httpFetch;
  const t = await reportComputer(url, home, { id, name: hostname().slice(0, 60), allows: level, view: o.view() }, http);
  if (!t) return false;
  let said: string, ok = true;
  try {
    // Asked again now: the person may have switched it off while the request was held.
    const no = refusal(root, allows(home), t);
    if (no) throw new Error(no);
    const run = Object.hasOwn(o.actions, t.action) ? o.actions[t.action] : undefined;
    if (!run) throw new Error('this version of onecrew does not know that');
    const r = await run(t.body) as { said?: string } | undefined;
    said = r?.said ?? 'Done';
  } catch (e) { ok = false; said = (e as Error).message; }
  o.log?.(`company server asked for ${t.action}: ${ok ? 'done' : `refused or failed, ${said.split('\n')[0]}`}`);
  await settleTask(url, home, { computer: id, id: t.id, ok, said: said.slice(0, 2000) }, http);
  return true;
}

const RETRY_MS = 60_000;
export function workForServer(root: string, home: string, o: { view: () => object; actions: Record<string, Act>; log: (t: string) => void }): () => void {
  let stopped = false, told = '', timer: NodeJS.Timeout | undefined;
  const round = async (): Promise<void> => {
    let wait = 1000;
    // Off is a file that a page changes, so it is looked at often; it costs nothing to ask.
    if (allows(home) === 'off' || !hubAddress(home)) wait = 5000;
    else { try { await workOnce(root, home, o); told = ''; } catch (e) { wait = RETRY_MS; const m = (e as Error).message; if (m !== told) { told = m; o.log(`company server: ${m}`); } } }
    if (!stopped) { timer = setTimeout(() => void round(), wait); timer.unref(); }
  };
  timer = setTimeout(() => void round(), 5000);
  timer.unref();
  return () => { stopped = true; clearTimeout(timer); };
}

// ---- the server's side ----------------------------------------------------------------------------------------------

export interface Asked { id: string; action: string; at: number; by: string; state: 'waiting' | 'running' | 'done' | 'failed'; said?: string; body?: Record<string, unknown> }
interface Computer { id: string; name: string; allows: Allows; at: number; view: object; asked: Asked[] }
/** A computer that has not been heard from this long is off. */
export const AWAY_MS = 45_000;
const LATE_MS = 10 * 60_000;

/** Which computers of each person are connected and what they were asked. Held in memory: a computer says it again within seconds. */
export class Computers {
  private readonly of = new Map<string, Map<string, Computer>>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }

  report(who: string, b: Record<string, unknown>): Computer {
    const id = String(b.id ?? ''), level = b.allows as Allows;
    if (!/^[a-f0-9]{12}$/.test(id) || !ALLOWS.includes(level) || typeof b.view !== 'object' || b.view === null) throw new Error('not a report of a computer');
    const mine = this.of.get(who) ?? new Map<string, Computer>();
    this.of.set(who, mine);
    const c: Computer = { id, name: String(b.name ?? '').replace(/[^\w .-]/g, '').slice(0, 60) || 'computer', allows: level, at: this.now(), view: b.view, asked: mine.get(id)?.asked ?? [] };
    mine.set(id, c);
    // One person has a handful of computers; the longest silent one makes room.
    if (mine.size > 5) mine.delete([...mine.values()].sort((a, z) => a.at - z.at)[0]!.id);
    return c;
  }
  touch(who: string, id: string): void { const c = this.of.get(who)?.get(id); if (c) c.at = this.now(); }

  ask(who: string, id: string, action: string, body: Record<string, unknown>): Asked {
    const c = this.pick(who, id);
    if (!c || this.now() - c.at > AWAY_MS) throw new Error('your computer is not connected. Open OneCrew OS there and allow this server on its Company server page');
    if (!REMOTE.includes(action)) throw new Error('that is only done on the computer itself');
    if (c.asked.filter((a) => a.state === 'waiting' || a.state === 'running').length >= 5) throw new Error('your computer still has five things to do');
    const { computer: _c, confirm: _y, ...rest } = body;
    const a: Asked = { id: randomBytes(6).toString('hex'), action, at: this.now(), by: who, state: 'waiting', body: rest };
    c.asked = [a, ...c.asked].slice(0, 20);
    return a;
  }
  take(who: string, id: string): Task | undefined {
    const c = this.of.get(who)?.get(id), a = c?.asked.findLast((x) => x.state === 'waiting');
    if (!a) return undefined;
    a.state = 'running';
    return { id: a.id, action: a.action, body: a.body ?? {} };
  }
  settle(who: string, b: Record<string, unknown>): void {
    const a = this.of.get(who)?.get(String(b.computer ?? ''))?.asked.find((x) => x.id === b.id && x.state === 'running');
    if (a) Object.assign(a, { state: b.ok === true ? 'done' : 'failed', said: String(b.said ?? '').slice(0, 2000) });
  }
  private pick(who: string, id: string): Computer | undefined { const mine = this.of.get(who); return id ? mine?.get(id) : [...(mine?.values() ?? [])].sort((a, z) => z.at - a.at)[0]; }

  view(who: string, id: string): object {
    const all = [...(this.of.get(who)?.values() ?? [])].sort((a, z) => z.at - a.at), c = this.pick(who, id), now = this.now();
    for (const a of c?.asked ?? []) if ((a.state === 'waiting' || a.state === 'running') && now - a.at > LATE_MS) Object.assign(a, { state: 'failed', said: 'the computer did not answer' });
    const computers = all.map((x) => ({ id: x.id, name: x.name, on: now - x.at <= AWAY_MS }));
    if (!c) return { remote: { computers }, repository: false };
    return { ...c.view, remote: { computers, id: c.id, name: c.name, on: now - c.at <= AWAY_MS, allows: c.allows, asked: c.asked.map(({ body: _b, by: _w, ...a }) => a) } };
  }
}
