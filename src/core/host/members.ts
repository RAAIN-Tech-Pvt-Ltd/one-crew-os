/**
 * People's own unattended work on a company server. Coding happens on each person's computer; someone who wants jobs to
 * run while it is off gives the server their own coding agent and their own GitHub sign-in. Each such person has a
 * system account of their own on the server: their sign-ins, jobs and copies of repositories sit in a home only that
 * account can open, and their agent runs as that account. So one person's agent cannot read another's sign-in, the
 * company's records or the chat's own agent, and the bill goes to the person whose account it is.
 *
 * It needs a server that can start programs as another account (Linux, started as root, as the image is). Elsewhere it
 * is refused, because without that separation an agent could read everything the server holds.
 */
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, chownSync, existsSync, mkdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { aboutPerson } from '../company/about.ts';
import { resolve } from '../company/people.ts';
import { preferences } from '../company/preferences.ts';
import { WHOSE_FILE } from '../company/whose-work.ts';
import { editArgs, type JobPlan } from '../schedule/book.ts';
import type { Change } from '../schedule/change.ts';
import type { RunRecord } from '../schedule/check-run.ts';
import type { Job } from '../schedule/schedule.ts';
import type { Made } from '../schedule/shared.ts';
import { onecrewEntry } from '../entry.ts';
import { TAKE_TOKEN } from './github-app.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';

export interface Member { id: string; uid: number; by: string; at: string }
const FIRST_UID = 20_000;
const JOB_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const MEMBER_AGENTS = ['claude', 'codex'] as const;
export type MemberAgent = (typeof MEMBER_AGENTS)[number];

const file = (home: string): string => join(home, 'host', 'members.json');
export const members = (home: string): Member[] => readRecord<Member[]>(file(home), []);
/** Beside the server's own data, not in it: that folder is closed to every other account. */
const homeOf = (people: string, m: Member): string => join(people, String(m.uid));
const systemName = (m: Member): string => `crew${m.uid}`;

export function whyNotSeparate(platform: NodeJS.Platform = process.platform, uid = process.getuid?.()): string | null {
  if (platform !== 'linux') return 'this server cannot give each person an account of their own (it needs Linux), so agents do not run on it';
  if (uid !== 0) return 'the server is not started as root, so it cannot give each person an account of their own; agents do not run on it';
  return null;
}

/**
 * GitHub's own sign-in, run for a page. Git is told to use it first, because otherwise it stops to ask that once the
 * person has approved. Its prompts are off: with them it waits for Enter before it asks GitHub whether they approved.
 */
export const githubLogin = (scopes?: string): string => `gh auth setup-git --hostname github.com --force && GH_PROMPT_DISABLED=1 gh auth login --hostname github.com --git-protocol https --web${scopes ? ` --scopes ${scopes}` : ''}`;

export interface Launch { command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string }
export interface MemberJob { id: string; at: string; repo: string; agent: string; model?: string; mode: string; paused: boolean; prompt: string; lastRun?: number }
export interface MemberView { allowed: boolean; why?: string; github: boolean; agents: { id: MemberAgent; connected: boolean }[]; jobs: MemberJob[]; running: boolean }

export class Members {
  private readonly o: { root: string; home: string; people: string; why?: () => string | null; log?: (t: string) => void };
  private readonly serving = new Map<string, { child: ChildProcess; since: number }>();
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  constructor(o: { root: string; home: string; /** Where members' homes are. */ people: string; /** Replaced in tests. */ why?: () => string | null; log?: (t: string) => void }) { this.o = o; }

  why(): string | null { return (this.o.why ?? whyNotSeparate)(); }

  /** Lets a person run their own jobs here, or stops it. Stopping keeps their files, so allowing them again carries on. */
  allow(id: string, on: boolean, by: string): void {
    const no = this.why();
    if (on && no) throw new Error(no);
    if (on && resolve(this.o.root, id)?.employee.status !== 'active') throw new Error(`${id} is not an active employee`);
    const all = members(this.o.home), known = readRecord<Record<string, number>>(join(this.o.home, 'host', 'uids.json'), {});
    if (on && !all.some((m) => m.id === id)) {
      // An account number is never given to a second person: files of the first would become theirs.
      const uid = known[id] ?? Math.max(FIRST_UID - 1, ...Object.values(known)) + 1;
      writeJsonAtomic(join(this.o.home, 'host', 'uids.json'), { ...known, [id]: uid }, 0o600);
      const m: Member = { id, uid, by, at: new Date().toISOString() };
      this.prepare(m);
      writeJsonAtomic(file(this.o.home), [...all, m], 0o600);
    } else if (!on) {
      writeJsonAtomic(file(this.o.home), all.filter((m) => m.id !== id), 0o600);
      this.end(id);
    }
  }

  /** The member, while they still work here and are still allowed. */
  member(id: string): Member {
    const no = this.why();
    if (no) throw new Error(no);
    const m = members(this.o.home).find((x) => x.id === id);
    if (!m || resolve(this.o.root, id)?.employee.status !== 'active') throw new Error('Running your own jobs on this server is not switched on for you. A company owner or administrator turns it on under Settings, Server, People\'s jobs.');
    return m;
  }

  private prepare(m: Member): void {
    const dir = homeOf(this.o.people, m);
    // The account list is the container's, so a new container is told again who has which number.
    if (spawnSync('id', ['-u', systemName(m)]).status !== 0) {
      const r = spawnSync('useradd', ['--uid', String(m.uid), '--home-dir', dir, '--no-create-home', '--shell', '/bin/bash', systemName(m)], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`an account could not be made for ${m.id}: ${(r.stderr ?? r.error?.message ?? '').trim()}`);
    }
    mkdirSync(this.o.people, { recursive: true });
    chmodSync(this.o.people, 0o711);
    if (!existsSync(dir)) { mkdirSync(dir, { mode: 0o700 }); chownSync(dir, m.uid, m.uid); }
    if (!existsSync(join(dir, 'jobs', '.git'))) {
      const start = this.launch(m, 'sh', ['-c', 'mkdir -p jobs && cd jobs && git init -q -b main && git -c user.name=onecrew -c user.email=onecrew@localhost commit -q --allow-empty -m "Start"'], dir);
      const r = spawnSync(start.command, start.args, { cwd: start.cwd, env: start.env, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`the job folder could not be made for ${m.id}: ${r.stderr.trim()}`);
    }
  }

  /** A program started as the member: their account, their home, and none of the server's own environment. */
  launch(m: Member, command: string, args: string[], cwd = join(homeOf(this.o.people, m), 'jobs')): Launch {
    const home = homeOf(this.o.people, m);
    return {
      command: 'setpriv', cwd,
      args: [`--reuid=${m.uid}`, `--regid=${m.uid}`, '--clear-groups', '--no-new-privs', '--', command, ...args],
      env: {
        PATH: [join(home, '.local', 'bin'), ...(process.env.PATH ?? '').split(delimiter)].join(delimiter), LANG: process.env.LANG ?? 'C.UTF-8', TERM: 'xterm-256color',
        HOME: home, USER: systemName(m), LOGNAME: systemName(m), SHELL: '/bin/bash', ONECREW_HOME: join(home, 'onecrew'), ONECREW_SHARED_DIR: 'off',
        GIT_TERMINAL_PROMPT: '0',
      },
    };
  }

  private run(m: Member, command: string, args: string[]): { ok: boolean; out: string } {
    const l = this.launch(m, command, args);
    const r = spawnSync(l.command, l.args, { cwd: l.cwd, env: l.env, encoding: 'utf8', timeout: 60_000 });
    return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.status === 0 ? '' : r.stderr ?? ''}`.trim() };
  }
  private crew(m: Member, args: string[]): string {
    const r = this.run(m, process.execPath, [onecrewEntry(), ...args]);
    if (!r.ok) throw new Error(r.out.split('\n').slice(-4).join('\n') || 'it did not work');
    return r.out;
  }

  /** The command that signs this member in to their agent or to GitHub, run for them in a terminal on the page. */
  signIn(id: string, what: string): Launch {
    const m = this.member(id);
    if (what === 'github') return this.launch(m, 'sh', ['-c', githubLogin()]);
    if (what === 'claude') return this.launch(m, 'claude', ['auth', 'login']);
    if (what === 'codex') return this.launch(m, 'codex', ['login', '--device-auth']);
    throw new Error(`there is no sign-in for '${what}' here`);
  }

  /** Gives this member's own `gh` and git a token of theirs, read from the input. */
  takeGitHub(id: string, token: string): void {
    const l = this.launch(this.member(id), 'sh', ['-c', TAKE_TOKEN]);
    const r = spawnSync(l.command, l.args, { cwd: l.cwd, env: l.env, input: `${token}\n`, encoding: 'utf8', timeout: 60_000 });
    if (r.status !== 0) throw new Error(`GitHub's sign-in could not be kept for ${id}: ${(r.stderr || r.error?.message || '').trim().split('\n')[0]}`);
  }

  private connected(m: Member, agent: MemberAgent): boolean {
    const r = agent === 'claude' ? this.run(m, 'claude', ['auth', 'status', '--json']) : this.run(m, 'codex', ['login', 'status']);
    if (agent === 'codex') return r.ok;
    try { return (JSON.parse(r.out) as { loggedIn?: boolean }).loggedIn === true; } catch { return false; }
  }

  view(id: string): MemberView {
    const none = { github: false, agents: [], jobs: [], running: false };
    let m: Member;
    try { m = this.member(id); } catch (e) { return { allowed: false, why: (e as Error).message, ...none }; }
    const s = JSON.parse(this.crew(m, ['schedule', 'list', '--json'])) as { jobs: { id: string; at: string; repo?: string; agent?: string; model?: string; mode?: string; paused?: boolean; prompt?: string }[]; lastRun: Record<string, number> };
    return {
      allowed: true, running: this.serving.has(id), github: this.run(m, 'gh', ['auth', 'status', '--hostname', 'github.com', '--active']).ok,
      agents: MEMBER_AGENTS.map((a) => ({ id: a, connected: this.connected(m, a) })),
      jobs: s.jobs.map((j) => ({ id: j.id, at: j.at, repo: j.repo ?? '', agent: j.agent ?? '', ...(j.model ? { model: j.model } : {}), mode: j.mode ?? 'report', paused: j.paused === true, prompt: j.prompt ?? '', ...(s.lastRun[j.id] ? { lastRun: s.lastRun[j.id] } : {}) })),
    };
  }

  /** Their jobs as the schedule holds them, and when each last ran. */
  jobs(id: string): { jobs: Job[]; lastRun: Record<string, number> } { return JSON.parse(this.crew(this.member(id), ['schedule', 'list', '--json'])) as { jobs: Job[]; lastRun: Record<string, number> }; }
  changes(id: string): Change[] { return JSON.parse(this.crew(this.member(id), ['schedule', 'changes', '--json'])) as Change[]; }

  /** What a job of theirs may be: their own agent, on a repository their teams grant, leaving a report or a draft pull request. */
  private check(m: Member, j: Partial<JobPlan>): void {
    const access = resolve(this.o.root, m.id)!.access;
    if (j.agent !== undefined && !(MEMBER_AGENTS as readonly string[]).includes(j.agent)) throw new Error(`the agent is ${MEMBER_AGENTS.join(' or ')}`);
    if (j.agent !== undefined && !this.connected(m, j.agent as MemberAgent)) throw new Error(`connect your own ${j.agent} account first`);
    if (j.repo !== undefined && !Object.keys(access).some((r) => r.toLowerCase() === j.repo!.toLowerCase())) throw new Error(`${j.repo} is not a repository your teams give you`);
    if (j.mode !== undefined && j.mode !== 'report' && j.mode !== 'propose') throw new Error('a job here reports, or opens a draft pull request');
    if (j.budget !== undefined && !(j.budget > 0)) throw new Error('give a budget in US dollars for each run');
    if (j.model && !/^[\w][\w.:/@[\]-]{0,99}$/.test(j.model)) throw new Error(`'${j.model}' is not a model name`);
    if ((j.task !== undefined && (!j.task.trim() || j.task.startsWith('--'))) || j.at?.startsWith('--') || j.title?.startsWith('--')) throw new Error('say what the job does and when');
  }
  /** Changes a job of theirs. One that is running ends as it was. */
  editJob(id: string, job: string, p: Partial<JobPlan>, seen?: string): void {
    const m = this.member(id);
    if (!JOB_ID.test(job)) throw new Error('not a job name');
    this.check(m, p);
    if (p.agent) this.crew(m, ['account', 'add', p.agent, '--here']);
    this.crew(m, ['schedule', 'edit', job, ...editArgs({ ...p, ...(p.agent ? { account: p.agent } : {}) }, seen)]);
  }
  copyJob(id: string, job: string, to: string): void { if (!JOB_ID.test(job) || !JOB_ID.test(to)) throw new Error('not a job name'); this.crew(this.member(id), ['schedule', 'copy', job, to]); }
  undoJob(id: string, job: string): string { if (!JOB_ID.test(job)) throw new Error('not a job name'); return this.crew(this.member(id), ['schedule', 'undo', job]); }

  /** Adds a job: their agent, on a repository their own teams grant, delivered as a report or a draft pull request. */
  addJob(id: string, j: { id: string; at: string; repo: string; agent: string; prompt: string; budget: string; mode: string; model?: string; title?: string; missed?: string; made?: Made }): string {
    const m = this.member(id);
    if (!JOB_ID.test(j.id)) throw new Error('a job name is lowercase letters, digits and hyphens');
    this.check(m, { agent: j.agent, repo: j.repo, mode: j.mode, budget: Number(j.budget), ...(j.model ? { model: j.model } : {}), task: j.prompt, at: j.at, ...(j.title ? { title: j.title } : {}) });
    // The account is recorded for the scheduler: the sign-in in this member's own home, used as it is.
    this.crew(m, ['account', 'add', j.agent, '--here']);
    this.crew(m, ['schedule', 'add', j.id, '--agent', j.agent, '--account', j.agent, ...(j.model ? ['--model', j.model] : []), '--prompt', j.prompt, '--repo', j.repo, '--budget', String(Number(j.budget)), '--mode', j.mode, '--at', j.at, ...(j.title ? ['--title', j.title] : []), ...(j.missed ? ['--missed', j.missed] : []), ...(j.made ? ['--made-from', JSON.stringify(j.made)] : [])]);
    this.tend();
    return `${j.id} runs ${j.at} with your own ${j.agent} account${j.model ? ` and ${j.model}` : ''}.`;
  }

  changeJob(id: string, job: string, what: string, until?: string): string {
    const m = this.member(id);
    if (!JOB_ID.test(job)) throw new Error('not a job name');
    if (what === 'run') {
      const l = this.launch(m, process.execPath, [onecrewEntry(), 'schedule', 'run', job]);
      spawn(l.command, l.args, { cwd: l.cwd, env: l.env, stdio: 'ignore', detached: true }).on('error', (e) => this.o.log?.(`${id}: ${e.message}`)).unref();
      return `${job} is started.`;
    }
    if (what !== 'pause' && what !== 'resume' && what !== 'remove') throw new Error('a job is run, paused, resumed or removed');
    if (until !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new Error('choose a day');
    return this.crew(m, ['schedule', what, job, ...(until && what === 'pause' ? ['--until', until] : [])]);
  }

  /** The runs of this person's jobs, as the scheduler keeps them. */
  async runs(id: string): Promise<RunRecord[]> {
    const m = this.member(id), l = this.launch(m, process.execPath, [onecrewEntry(), 'schedule', 'history', '50', '--json']);
    const out = await new Promise<string>((ok, no) => { execFile(l.command, l.args, { cwd: l.cwd, env: l.env, encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }, (e, t) => (e ? no(e) : ok(t))); });
    const all: unknown = JSON.parse(out);
    return (Array.isArray(all) ? all as RunRecord[] : []).filter((r) => typeof r?.job === 'string' && typeof r.startedAt === 'number' && Array.isArray(r.tail));
  }

  /** Tells this person's agents whose work they do. It is written as the person, so a link in their home leads nowhere the server could write. */
  tellWhose(m: Member): void {
    const p = resolve(this.o.root, m.id);
    if (!p) return;
    const own = preferences(this.o.home, m.id).agents, text = [...aboutPerson(this.o.root, p), ...(own ? [`How they want you to work: ${own}`] : [])].join('\n');
    if (this.told.get(m.id) === text) return;
    const l = this.launch(m, 'sh', ['-c', `mkdir -p "$ONECREW_HOME" && cat > "$ONECREW_HOME/${WHOSE_FILE}"`]);
    if (spawnSync(l.command, l.args, { cwd: l.cwd, env: l.env, input: `${text}\n`, encoding: 'utf8', timeout: 20_000 }).status === 0) this.told.set(m.id, text);
  }
  private readonly told = new Map<string, string>();

  history(id: string): string { return this.crew(this.member(id), ['schedule', 'history']); }

  /** Keeps one scheduler running for each member who has jobs, and ends those of people who left or were switched off. */
  tend(): void {
    if (this.stopped || this.why()) return;
    const now = members(this.o.home);
    for (const id of [...this.serving.keys()]) if (!now.some((m) => m.id === id) || resolve(this.o.root, id)?.employee.status !== 'active') this.end(id);
    for (const m of now) {
      if (this.serving.has(m.id)) this.tellWhose(m);
      if (this.serving.has(m.id) || resolve(this.o.root, m.id)?.employee.status !== 'active') continue;
      try {
        this.prepare(m);
        this.tellWhose(m);
        const l = this.launch(m, process.execPath, [onecrewEntry(), 'schedule', 'serve', '--runner', systemName(m)]);
        const child = spawn(l.command, l.args, { cwd: l.cwd, env: l.env, stdio: 'ignore', detached: true });
        this.serving.set(m.id, { child, since: Date.now() });
        child.on('error', (e) => this.o.log?.(`${m.id}'s jobs could not start: ${e.message}`));
        // The next round starts it again, so one that keeps failing is tried once a minute.
        child.on('close', (code) => { if (this.serving.get(m.id)?.child === child) { this.serving.delete(m.id); this.o.log?.(`${m.id}'s jobs stopped (${code})`); } });
      } catch (e) { this.o.log?.(`${m.id}'s jobs could not start: ${(e as Error).message}`); }
    }
  }

  start(): void { this.tend(); this.timer = setInterval(() => this.tend(), 60_000); this.timer.unref(); }
  private end(id: string): void {
    const s = this.serving.get(id);
    this.serving.delete(id);
    // The whole group: an agent it started must not outlive the permission.
    if (s?.child.pid) { try { process.kill(-s.child.pid, 'SIGTERM'); } catch { /* already gone */ } }
  }
  stop(): void { this.stopped = true; clearInterval(this.timer); for (const id of [...this.serving.keys()]) this.end(id); }
}
