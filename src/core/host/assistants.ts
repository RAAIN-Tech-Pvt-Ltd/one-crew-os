/**
 * Role assistants on a company server. Most are read by the engine itself: they read the company's records and what the
 * server's GitHub sign-in reaches, start no coding agent and spend nothing. One that works through a coding agent is given
 * only what was fetched for it: the agent the server's chat uses, with its tools off and no folder.
 *
 * Each runs as its own short program, one at a time, at the times its pack says. It is placed on the runner
 * `company-server`, so a computer that serves the same schedule does not run it a second time.
 */
import { readSchedule } from '../schedule/file.ts';
import { SOCIAL_JOB } from '../social/tick.ts';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { onecrewEntry } from '../entry.ts';
import { chatAccounts } from '../chat/agent.ts';
import { readSettings, type Pack } from '../roles/pack.ts';
import { makeReady, type Answers } from '../roles/ready.ts';
import { connectRunner, packsAt, placeRole, setConnection, scheduleRole, switchRole, type Where } from '../roles/service.ts';
import { isDue, nextSlot, parseCadence } from '../schedule/schedule.ts';
import { readJson, writeJsonAtomic } from '../state.ts';

export const SERVER_RUNNER = 'company-server';
const EVENTS = 'events', EVENTS_MS = 15 * 60_000;
/** Whether the engine reads for this one itself. */
export const byEngine = (p: Pick<Pack, 'runner'>): boolean => p.runner.startsWith('builtin:');

export type RunCrew = (args: string[], w: Where) => Promise<{ ok: boolean; out: string }>;
export const runCrew: RunCrew = (args, w) => new Promise((done) => {
  execFile(process.execPath, [onecrewEntry(), ...args], { cwd: w.root, encoding: 'utf8', windowsHide: true, timeout: 15 * 60_000, env: { ...process.env, ...(w.home ? { ONECREW_HOME: w.home } : {}) } },
    (e, out, err) => done({ ok: !e, out: (out.trim() || err.trim() || e?.message || '').slice(-2000) }));
});

/** An agent takes minutes: a page is answered after this long, and the run goes on. */
export const PATIENCE_MS = 25_000;

/** Runs one now and says what it found, or that it is still at work. `server`: an agent gets only what was fetched for it. */
export async function runNow(w: Where, name: string, run: RunCrew = runCrew, o: { server?: boolean; patienceMs?: number; log?: (t: string) => void } = {}): Promise<string> {
  const pack = packsAt(w).packs.find((p) => p.name === name);
  if (!pack) throw new Error(`no role '${name}'`);
  const going = run(['role', 'run', name, '--trigger', 'manual', ...(o.server && !byEngine(pack) ? ['--evidence-only'] : [])], w);
  let timer: NodeJS.Timeout | undefined;
  const r = await Promise.race([going, new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), o.patienceMs ?? PATIENCE_MS); })]);
  clearTimeout(timer);
  if (!r) {
    void going.then((late) => { if (!late.ok) o.log?.(`the assistant ${name} did not finish: ${late.out.split('\n').at(-1)}`); });
    return `${pack.title} is at work. What it finds comes to the Inbox, and Spending shows how the run ended.`;
  }
  if (!r.ok) throw new Error(r.out || `${pack.title} did not finish`);
  return r.out || `${pack.title} has run.`;
}

interface State { lastRun: Record<string, number>; firstSeen: Record<string, number> }

export class Assistants {
  private readonly w: Where & { home: string };
  private readonly now: () => number;
  private readonly run: RunCrew;
  private readonly log: (t: string) => void;
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  constructor(o: { root: string; home: string; now?: () => number; run?: RunCrew; log?: (t: string) => void }) {
    this.w = { root: o.root, home: o.home };
    this.now = o.now ?? Date.now;
    this.run = o.run ?? runCrew;
    this.log = o.log ?? (() => {});
  }

  private file(): string { return join(this.w.home, 'host', 'assistants.json'); }
  private state(): State { const s = readJson<Partial<State>>(this.file(), {}); return { lastRun: s.lastRun ?? {}, firstSeen: s.firstSeen ?? {} }; }
  private mark(id: string, field: keyof State): void { const s = this.state(); writeJsonAtomic(this.file(), { ...s, [field]: { ...s[field], [id]: this.now() } }); }

  /** The assistants that are on and placed here. */
  here(): Pack[] {
    const s = readSettings(this.w.root);
    return packsAt(this.w).packs.filter((p) => s.enabled.includes(p.name) && s.placement?.[p.name] === SERVER_RUNNER);
  }
  next(p: Pack): number | undefined { return p.cadence ? nextSlot(parseCadence(p.cadence), new Date(this.now())).getTime() : undefined; }

  /** Whether an agent that runs without tools is set up here. */
  agentHere(): boolean { return chatAccounts(this.w.root, this.w.home, true).length > 0; }

  /** Everything one form asks: what it uses is connected, what the person said is saved, and it is switched on here. */
  ready(name: string, a: Answers): string {
    const pack = packsAt(this.w).packs.find((p) => p.name === name);
    if (!pack) throw new Error(`no role '${name}'`);
    return [...makeReady(this.w.root, pack, a), this.turn(name, true)].join(' ');
  }

  turn(name: string, on: boolean): string {
    const pack = packsAt(this.w).packs.find((p) => p.name === name);
    if (!pack) throw new Error(`no role '${name}'`);
    if (!on) {
      switchRole(this.w, name, false);
      if (readSettings(this.w.root).placement?.[name] === SERVER_RUNNER) placeRole(this.w, name, 'here');
      return `${pack.title} is off; its findings stay in the Inbox.`;
    }
    if (!byEngine(pack) && !this.agentHere()) throw new Error(`${pack.title} works through a coding agent, and none is signed in on this server: sign one in under Settings, Server, Chat agent`);
    // The server is the runner, so what is connected for the company is what it has.
    for (const c of readSettings(this.w.root).connections) connectRunner(this.w.root, SERVER_RUNNER, c, true);
    switchRole(this.w, name, true);
    placeRole(this.w, name, SERVER_RUNNER);
    this.mark(name, 'firstSeen');
    return `${pack.title} is on and runs on this server.`;
  }

  /** A new time counts from now on: one that already passed today does not start a run at once. */
  schedule(name: string, at: string): string {
    const said = scheduleRole(this.w, name, at);
    this.mark(name, 'lastRun');
    return said;
  }

  connect(name: string, on: boolean): string {
    const said = setConnection(this.w.root, name, on);
    connectRunner(this.w.root, SERVER_RUNNER, name, on);
    if (on && said.includes('not built')) return said;
    return on ? `${name} is connected for the assistants here.` : `${name} is disconnected; assistants that need it stop until it is back.`;
  }

  async runNow(name: string): Promise<string> {
    const said = await runNow(this.w, name, this.run, { server: true, log: this.log });
    this.mark(name, 'lastRun');
    return said;
  }

  /** Starts what is due, one after another. A run is marked before it starts, so a failure waits for its next time. */
  async tick(): Promise<string[]> {
    if (this.busy) return [];
    this.busy = true;
    const ran: string[] = [];
    const go = async (id: string, args: string[]): Promise<void> => {
      this.mark(id, 'lastRun');
      ran.push(id);
      const r = await this.run(args, this.w);
      if (!r.ok) this.log(`the assistant ${id} did not finish: ${r.out.split('\n').at(-1)}`);
    };
    try {
      const on = this.here();
      for (const p of on) {
        if (!p.cadence) continue;
        const s = this.state();
        if (s.firstSeen[p.name] === undefined) { this.mark(p.name, 'firstSeen'); continue; }
        if (isDue(parseCadence(p.cadence), new Date(this.now()), s.lastRun[p.name], s.firstSeen[p.name]!)) await go(p.name, ['role', 'run', p.name, '--trigger', 'schedule', ...(byEngine(p) ? [] : ['--evidence-only'])]);
      }
      // The schedule's own job for posts is there while there is a plan or an open post; on a server nothing else runs it.
      if (readSchedule(this.w.root).jobs.some((j) => j.id === SOCIAL_JOB) && this.now() - (this.state().lastRun[SOCIAL_JOB] ?? 0) >= EVENTS_MS) await go(SOCIAL_JOB, ['social', 'tick']);
      if (on.length && this.now() - (this.state().lastRun[EVENTS] ?? 0) >= EVENTS_MS) await go(EVENTS, ['role', 'watch', '--runner', SERVER_RUNNER]);
    } catch (e) { this.log(`the assistants could not be started: ${(e as Error).message}`); } finally { this.busy = false; }
    return ran;
  }
  start(): void { this.timer = setInterval(() => { void this.tick(); }, 60_000); this.timer.unref(); }
  stop(): void { clearInterval(this.timer); }
}
