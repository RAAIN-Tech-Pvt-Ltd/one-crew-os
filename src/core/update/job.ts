/**
 * Moving this copy to another version, the same from a terminal, the web page and the company server. The work is done by
 * a process of its own, because it restarts the ones that asked for it; it writes how far it is into `update-job.json`.
 * A version that does not start is replaced by the one before it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { VERSION } from '../daemon/supervisor.ts';
import { onecrewEntry } from '../entry.ts';
import { detectInstall, type InstallMethod } from '../install-method.ts';
import { NPM_PACKAGE, SOURCE } from '../npm-package.ts';
import { dataHome } from '../paths.ts';
import { INSTALL } from '../product-packages.ts';
import { readJson, writeJsonAtomic } from '../state.ts';
import { compareVersions, isVersion, known, type Known } from './releases.ts';
import { choose, fetchVersion, folderOf, readCurrent, type ServerSeams } from './server-version.ts';

export interface UpdateJob {
  from: string;
  to: string;
  state: 'running' | 'done' | 'failed' | 'went-back';
  /** What it is doing now, or how it ended. */
  step: string;
  log: string[];
  at: number;
  pid?: number;
  by?: string;
  /** The commit a git copy was on, to return to exactly that. */
  ref?: string;
}

export interface Installed {
  method: InstallMethod | 'server';
  /** Whether OneCrew OS can move this copy itself. When it cannot, `why` says it and `command` is what does. */
  canApply: boolean;
  why?: string;
  command: string;
}

export interface Seams extends ServerSeams { home?: string; env?: NodeJS.ProcessEnv; product?: string; run?: typeof spawnSync }

const PRODUCT = dirname(dirname(onecrewEntry()));
const jobFile = (home: string): string => join(home, 'update-job.json');
const alive = (pid: number | undefined): boolean => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const DEAD_MS = 20 * 60_000;

export function readJob(home: string = dataHome()): UpdateJob | undefined {
  const j = readJson<UpdateJob | undefined>(jobFile(home), undefined);
  // A computer that was switched off half way leaves a job that no process is doing.
  if (j?.state === 'running' && !alive(j.pid) && Date.now() - j.at > (j.pid ? 5_000 : 30_000)) return { ...j, state: 'failed', step: 'the update was interrupted; run onecrew upgrade again' };
  if (j?.state === 'running' && Date.now() - j.at > DEAD_MS) return { ...j, state: 'failed', step: 'the update did not finish in 20 minutes; run onecrew upgrade again' };
  return j;
}
const save = (home: string, j: UpdateJob): void => writeJsonAtomic(jobFile(home), j);

const same = (url: string): boolean => {
  const plain = (u: string): string => u.trim().toLowerCase().replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/').replace(/\/$/, '');
  return plain(url) === plain(SOURCE);
};

/** How this copy got here, and whether it can be moved from inside. */
export function installed(s: Seams = {}): Installed {
  const env = s.env ?? process.env, product = s.product ?? PRODUCT, run = s.run ?? spawnSync;
  if (env.ONECREW_APP_DIR) return { method: 'server', canApply: true, command: 'onecrew upgrade' };
  const git = (...a: string[]): string => run('git', ['-C', product, ...a], { encoding: 'utf8', windowsHide: true }).stdout?.trim() ?? '';
  const how = detectInstall(product, existsSync(join(product, '.git')));
  if (how.method === 'git') {
    if (!same(git('config', '--get', 'remote.origin.url'))) return { method: 'git', canApply: false, why: 'This copy follows another repository than the public one, so it is updated by pulling.', command: 'git pull --ff-only' };
    // npm writes into the lock file by itself, so a change there is nobody's work.
    if (git('status', '--porcelain', '--untracked-files=no', '--', '.', ':!package-lock.json')) return { method: 'git', canApply: false, why: `Files of the product were changed in ${product}. Put them aside first.`, command: `git -C "${product}" stash` };
    return { method: 'git', canApply: true, command: 'onecrew upgrade' };
  }
  if (how.method === 'npm') {
    const holder = resolve(product, '..', '..', '..');
    if (existsSync(join(holder, 'package.json'))) return { method: 'npm', canApply: false, why: `It is a package of the project in ${holder}, so that project decides its version.`, command: `npm install -D ${NPM_PACKAGE}@latest` };
    return { method: 'npm', canApply: true, command: 'onecrew upgrade' };
  }
  return { method: how.method, canApply: false, why: how.note ?? `It was installed with ${how.method}, which keeps track of the version.`, command: how.command };
}

export interface UpdateView extends Known { installed: Installed; job?: UpdateJob; /** The version to go back to, when it is still possible. */ back?: string }

export function updateView(s: Seams & { version?: string } = {}): UpdateView {
  const home = s.home ?? dataHome(), env = s.env ?? process.env, version = s.version ?? VERSION, how = installed(s), job = readJob(home);
  const c = env.ONECREW_APP_DIR ? readCurrent(env.ONECREW_APP_DIR) : undefined;
  const before = c ? c.previous : job?.state === 'done' ? job.from : undefined;
  const there = !c || before === c.image || (before !== undefined && existsSync(folderOf(env.ONECREW_APP_DIR!, before)));
  return { ...known({ home, version, ...(s.env ? { env } : {}) }), installed: how, ...(job ? { job } : {}), ...(how.canApply && before && before !== version && there ? { back: before } : {}) };
}

/** The version asked for, checked; without one, the newest. */
export function target(v: UpdateView, asked?: string): string {
  if (!v.installed.canApply) throw new Error(`${v.installed.why} ${v.installed.command ? `Run: ${v.installed.command}` : ''}`.trim());
  if (asked) {
    const to = asked.replace(/^v/, '');
    if (!isVersion(to)) throw new Error(`"${asked}" is not a version, such as 1.2.0`);
    if (to === v.version) throw new Error(`this copy is on ${to} already`);
    return to;
  }
  const to = v.newer[0]?.version;
  if (!to) throw new Error(v.problem ?? `${v.version} is the newest version`);
  return to;
}

/** Starts the move in a process that outlives whoever asked. */
export function startUpdate(to: string, o: { by?: string } & Seams = {}): UpdateJob {
  const home = o.home ?? dataHome(), now = readJob(home);
  if (now?.state === 'running') throw new Error(`an update to ${now.to} is running already: ${now.step}`);
  const job: UpdateJob = { from: VERSION, to, state: 'running', step: 'starting', log: [], at: Date.now(), ...(o.by ? { by: o.by } : {}) };
  save(home, job);
  const child = spawn(process.execPath, [onecrewEntry(), 'upgrade', '--run'], { cwd: home, detached: true, windowsHide: true, stdio: 'ignore', env: { ...(o.env ?? process.env) } });
  child.on('error', (e) => save(home, { ...job, state: 'failed', step: `the update could not be started: ${e.message}` }));
  child.unref();
  return job;
}

/** The line that says what went wrong: the one that names an error, else the last. */
const lastLine = (t: string): string => { const l = t.split('\n').map((x) => x.trim()).filter(Boolean); return (l.find((x) => /^(\w*Error|fatal|npm error)\b.*:?/.test(x)) ?? l.at(-1) ?? '').slice(0, 300); };

/** Does the job in the file: puts the version in place, tries it, and lets the new code restart what runs. */
export async function runUpdate(s: Seams = {}): Promise<UpdateJob> {
  const home = s.home ?? dataHome(), env = s.env ?? process.env, product = s.product ?? PRODUCT, run = s.run ?? spawnSync;
  let job = readJson<UpdateJob | undefined>(jobFile(home), undefined);
  if (job?.state !== 'running') throw new Error('no update was asked for');
  const say = (step: string): void => { job = { ...job!, step, log: [...job!.log, step].slice(-60) }; save(home, job); };
  const end = (state: UpdateJob['state'], step: string): UpdateJob => { say(step); job = { ...job!, state }; save(home, job); return job; };
  job = { ...job, pid: process.pid };
  const { from, to } = job;
  const call = (cmd: string, args: string[], what: string, shell = false): string => {
    const r = run(cmd, args, { cwd: product, encoding: 'utf8', windowsHide: true, shell, timeout: 10 * 60_000 });
    if (r.status !== 0) throw new Error(`${what}: ${lastLine(r.stderr ?? '') || r.error?.message || `it ended with ${r.status}`}`);
    return (r.stdout ?? '').trim();
  };
  const entry = join(product, 'bin', 'onecrew.js');
  const tried = (version: string): void => {
    const said = call(process.execPath, [entry, '--version'], `${version} does not start`);
    if (said !== version) throw new Error(`the copy says it is ${said || 'nothing'} and not ${version}`);
  };

  try {
    if (env.ONECREW_APP_DIR) {
      const dir = env.ONECREW_APP_DIR, image = (JSON.parse(readFileSync(join(s.imageDir ?? env.ONECREW_IMAGE_DIR ?? '/app', 'package.json'), 'utf8')) as { version: string }).version;
      say(`downloading ${to}`);
      if (to !== image) await fetchVersion(dir, to, { ...s, say });
      choose(dir, to, from, image);
      // The server sees the choice, ends, and its starter begins the chosen version, which closes this job.
      say('restarting the server');
      return job;
    }
    const how = installed(s);
    if (!how.canApply) throw new Error(`${how.why} Run: ${how.command}`);
    if (how.method === 'npm') {
      say(`installing ${to}`);
      try { call('npm', ['install', '-g', `${NPM_PACKAGE}@${to}`, '--no-audit', '--no-fund'], 'npm could not install it', true); tried(to); } catch (e) {
        say(`${(e as Error).message}; putting ${from} back`);
        call('npm', ['install', '-g', `${NPM_PACKAGE}@${from}`, '--no-audit', '--no-fund'], 'npm could not put the earlier version back', true);
        return end('went-back', `${to} was not installed, and you are still on ${from}. ${(e as Error).message}`);
      }
    } else {
      const git = (what: string, ...a: string[]): string => call('git', a, what);
      const go = (what: string, where: string): void => { git(what, 'checkout', '-q', '--', 'package-lock.json'); git(what, 'checkout', '-q', where); };
      const ref = run('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: product, encoding: 'utf8', windowsHide: true }).stdout?.trim() || git('git could not read this copy', 'rev-parse', 'HEAD');
      const commit = git('git could not read this copy', 'rev-parse', 'HEAD');
      job = { ...job, ref };
      say(`downloading ${to}`);
      const shallow = git('git could not read this copy', 'rev-parse', '--is-shallow-repository') === 'true';
      git(`there is no release ${to}, or GitHub could not be reached`, 'fetch', '-q', ...(shallow ? ['--depth', '1'] : []), 'origin', `refs/tags/v${to}:refs/tags/v${to}`);
      try {
        say(`installing ${to}`);
        go('git could not switch to it', `v${to}`);
        call(INSTALL, [], 'npm could not install its packages', true);
        tried(to);
      } catch (e) {
        say(`${(e as Error).message}; putting ${from} back`);
        go('git could not go back', ref);
        if (git('git could not read this copy', 'rev-parse', 'HEAD') !== commit) go('git could not go back', commit);
        call(INSTALL, [], 'npm could not put the packages back', true);
        return end('went-back', `${to} was not installed, and you are still on ${from}. ${(e as Error).message}`);
      }
    }
    say('restarting OneCrew OS and refreshing your projects');
    const after = run(process.execPath, [entry, 'upgrade', '--finish'], { cwd: home, encoding: 'utf8', windowsHide: true, timeout: 10 * 60_000, env });
    for (const line of (after.stdout ?? '').split('\n').map((l) => l.trim()).filter(Boolean)) say(line);
    return end('done', after.status === 0 ? `you are on ${to}` : `you are on ${to}, but restarting did not finish: run onecrew upgrade --finish. ${lastLine(after.stderr ?? '')}`);
  } catch (e) { return end('failed', (e as Error).message); }
}

/** Closes the job of a server that has started again: it answers as the new version, or the starter went back. */
export function settle(dir: string, home: string = dataHome(), version: string = VERSION): void {
  const job = readJson<UpdateJob | undefined>(jobFile(home), undefined);
  if (job?.state !== 'running' || (job.step !== 'restarting the server')) return;
  if (version === job.to) save(home, { ...job, state: 'done', step: `the server is on ${version}` });
  else save(home, { ...job, state: 'went-back', step: `${job.to} did not start, and the server is still on ${version}: ${readCurrent(dir)?.failed?.why ?? 'no reason was kept'}` });
}

/** Follows a job to its end and says each step once. */
export async function follow(out: (t: string) => void, home: string = dataHome()): Promise<UpdateJob> {
  let said = 0;
  for (;;) {
    const j = readJob(home)!;
    for (; said < j.log.length; said++) out(`   ${j.log[said]}`);
    if (j.state !== 'running') return j;
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** "2 versions behind" is what a person wants to know before the notes of each. */
export const behind = (v: Known): string => (v.newer.length ? `${v.newer[0]!.version} is available (this is ${v.version}${v.newer.length > 1 ? `, ${v.newer.length} versions behind` : ''})` : `${v.version} is the newest version`);
export const isOlder = (to: string, from: string): boolean => compareVersions(to, from) < 0;
