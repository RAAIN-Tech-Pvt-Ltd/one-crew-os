/** A QA run: its cases, each on a screen of its own, with what is kept of them (issue 396). */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findBrowser } from '../browser.ts';
import { selected, type Device } from '../devices.ts';
import type { Seams } from '../delivery/router.ts';
import type { Agent } from './agent.ts';
import { openApi } from './api.ts';
import type { Case } from './cases.ts';
import { Carrier, carryPrompt, type Driver } from './carry.ts';
import { serveMcp } from './mcp.ts';
import { keepFindings } from './findings.ts';
import { openMobile } from './mobile.ts';
import { chosenDevice, missingForPhone, openPhone, type Phone } from './phone.ts';
import { qaDir } from './plan.ts';
import { prepare, type PrepareIO, type Ready } from './prepare.ts';
import { evidenceIn, QaRuns, type CaseRun, type QaRun } from './runs.ts';
import { isLocal, originOf } from './settings.ts';
import { proposeScript } from './propose.ts';
import { readScript, saveScript, scriptPath, scriptText } from './script.ts';
import { tellResults } from './tell.ts';
import { waitSlot } from './slots.ts';
import { missingForWeb, missingText, webTool } from './tools.ts';
import { openWeb, SIZE } from './web.ts';

export interface RunDeps extends PrepareIO {
  home?: string;
  agent: Agent;
  now?: () => number;
  /** Leaves saved scripts aside, so an agent carries out every step. */
  fresh?: boolean;
  /** Shows the browser's window. */
  headed?: boolean;
  /** Called with the run as soon as it is on record. */
  started?: (run: QaRun) => void;
  trigger?: QaRun['trigger'];
  /** The pull request that is tested, and the folder that holds its code: its cases and scripts are read there and nothing is saved there. */
  pull?: number;
  code?: string;
  /** Nobody waits for it, so its results go to the Inbox and out by the delivery rules. */
  unwatched?: boolean;
  /** Replaced in tests. */
  seams?: Seams;
  /** Where the issues of its findings go, as owner/name. */
  repo?: string;
  platform?: NodeJS.Platform;
  /** The environment the settings are for, when the cases do not run on this computer's own app. */
  on?: string;
}

/** Opens the screen a case runs on, or says why there is none. */
async function open(d: RunDeps, c: Case, ready: Ready, runDir: string, phone: Phone | undefined): Promise<Driver> {
  if (c.target === 'api') return openApi(ready, join(runDir, c.id));
  if (phone) return openMobile({ phone, app: ready.project[phone.platform]!.app, ready, case: c, runDir, env: d.env });
  const missing = missingForWeb(d.root, d.home, d.env);
  if (missing.length) throw new Error(missingText(missing));
  return openWeb({ exe: findBrowser(d.env)!, mcp: webTool('@playwright/mcp', d.root, d.home, d.env)!, ready, case: c, runDir, ...(d.headed ? { headed: true } : {}) });
}

async function carryOut(d: RunDeps, runs: QaRuns, run: QaRun, c: Case, r: CaseRun, ready: Ready, phone?: Phone): Promise<void> {
  const now = d.now ?? Date.now, runDir = runs.folder(run.id), save = (): void => runs.write(run);
  mkdirSync(join(runDir, c.id), { recursive: true, mode: 0o700 });
  Object.assign(r, { state: 'running', startedAt: now() });
  save();
  let driver: Driver | undefined, carrier: Carrier | undefined, why: string | undefined;
  const act = async (): Promise<void> => {
    await ready.load(c);
    driver = await open(d, c, ready, runDir, phone);
    carrier = new Carrier({ case: c, run: r, driver, dir: join(runDir, c.id), save, word: () => runs.word(run.id), secrets: ready.secrets });
    const script = d.fresh ? undefined : readScript(d.code ?? d.root, c);
    if (script && 'why' in script) r.notes.push(script.why);
    r.how = 'script';
    if (script && 'steps' in script && await carrier.replay(script)) return;
    r.how = 'agent';
    const mine = carrier, server = await serveMcp(carrier.tools, (name, args) => mine.call(name, args));
    try {
      const a = await d.agent({ prompt: carryPrompt(c), server: server.url, itemId: `qa:${run.id}:${c.id}`, title: `Test: ${c.name}` });
      if (a.account) r.agent = { account: a.account, ...(a.model ? { model: a.model } : {}) };
      why = a.problem;
    } finally { await server.close(); }
  };
  try { await act(); } catch (e) { why = (e as Error).message; }
  if (driver) {
    const refused = driver.refused?.() ?? [];
    if (refused.length) r.refused = refused;
    r.notes.push(...await driver.close().catch((e: Error) => [`the screen did not close cleanly: ${e.message}`]));
  }
  if (carrier) carrier.settle(why); else Object.assign(r, { state: 'blocked', reason: why });
  if (r.state === 'passed' && r.how === 'agent' && !d.pull && !c.source?.startsWith('draft:')) { try { keepScript(d, c, r, ready); } catch (e) { r.notes.push(`not saved as a script: ${(e as Error).message}`); } }
  r.evidence = evidenceIn(runDir, c.id);
  r.endedAt = now();
  save();
  d.log(`${r.state === 'passed' ? 'pass' : r.state === 'failed' ? 'FAIL' : r.state}  ${c.id}${r.reason ? `: ${r.reason}` : ''}`);
}

/** The first script of a case is saved beside it; one that would replace a saved script waits in the Inbox. */
function keepScript(d: RunDeps, c: Case, r: CaseRun, ready: Ready): void {
  const s = scriptText(c, r, ready.project, Object.keys(ready.secrets), SIZE), path = scriptPath(c), file = join(d.root, path);
  if ('why' in s) { r.notes.push(`not saved as a script: ${s.why}`); return; }
  // A script carries the address it was made on, and one that opens a shared place by default is a mistake waiting to happen.
  if (d.on) { r.notes.push(`not saved as a script, because it ran on ${d.on}; a run on this computer saves one`); return; }
  if (!existsSync(file)) { saveScript(d.root, path, s.text); r.notes.push(`saved as ${path}; the next run repeats it without a model`); return; }
  if (readFileSync(file, 'utf8') === s.text) return;
  const item = proposeScript(d.root, c.id, path, s.text, { ...(d.home ? { home: d.home } : {}), now: (d.now ?? Date.now)() });
  r.notes.push(item ? `the change to ${path} waits for you in the Inbox (${item})` : `the change to ${path} was turned down before, so it is not proposed again`);
}

/** Runs the cases, project by project, as many at once as the settings allow on this computer. */
export async function runCases(d: RunDeps, what: string, cases: readonly Case[]): Promise<QaRun> {
  const now = d.now ?? Date.now, runs = new QaRuns(d.root, d.home), run = runs.create(d.on ? `${what} on ${d.on}` : what, cases, d.trigger ?? 'by hand', now(), d.on, d.pull);
  d.started?.(run);
  const of = (c: Case): CaseRun => run.cases.find((x) => x.id === c.id)!;
  const stopped = (): boolean => runs.word(run.id) === 'stop';
  const block = (list: readonly Case[], state: 'blocked' | 'stopped', reason: string): void => { for (const c of list) if (of(c).state === 'waiting') { Object.assign(of(c), { state, reason, endedAt: now() }); d.log(`${state}  ${c.id}: ${reason}`); } runs.write(run); };
  for (const project of new Set(cases.map((c) => c.project))) {
    const only = d.on ? (project ? d.settings.projects[project] : Object.values(d.settings.projects)[0])?.only : undefined;
    block(cases.filter((c) => c.project === project && only && !c.tags.includes(only)), 'blocked', `only cases tagged ${only} may run on ${d.on}`);
    const mine = cases.filter((c) => c.project === project && of(c).state === 'waiting');
    if (!mine.length) continue;
    let ready: Ready;
    try { ready = await prepare(d, project, mine); } catch (e) { block(mine, 'blocked', (e as Error).message); continue; }
    try {
      const slots = join(qaDir(d.root, d.home), 'slots');
      const one = async (c: Case, phone?: Phone): Promise<void> => {
        const free = await waitSlot(slots, 'case', d.settings.concurrency, { stopped });
        if (!free) return block([c], 'stopped', 'a person stopped the run');
        try { await carryOut(d, runs, run, c, of(c), ready, phone); } finally { free(); }
      };
      // The cases of a phone follow each other, and it is this run's alone until the last of them is over.
      const onPhone = async (platform: 'android' | 'ios'): Promise<void> => {
        const its = mine.filter((c) => c.target === platform);
        if (!its.length) return;
        const missing = missingForPhone(platform, d.env, d.platform, selected(d.root, d.home)?.startsWith('ios-device:'));
        if (missing.length) return block(its, 'blocked', missingText(missing));
        let device: Device;
        try { device = await chosenDevice(platform, d); } catch (e) { return block(its, 'blocked', (e as Error).message); }
        const free = await waitSlot(slots, `device-${device.id.replace(/[^\w.-]+/g, '-')}`, 1, { stopped });
        if (!free) return block(its, 'stopped', 'a person stopped the run');
        try {
          const app = ready.project[platform]!, file = 'apk' in app ? app.apk : 'path' in app ? app.path : undefined, port = ready.project.url && isLocal(originOf(ready.project.url)) ? Number(new URL(ready.project.url).port || 80) : undefined;
          const phone = await openPhone(platform, { app: app.app, ...(file ? { file } : {}), ...(app.build ? { build: app.build } : {}) }, { root: d.root, ...(d.home ? { home: d.home } : {}), cwd: d.folder(ready.name) ?? d.root, env: d.env, log: d.log, timeoutMs: Math.max(ready.project.timeoutSec, 60) * 1000, ports: port && port > 1023 ? [port] : [], ...(d.everyMs ? { everyMs: d.everyMs } : {}), ...(d.platform ? { platform: d.platform } : {}) });
          try { for (const c of its) await one(c, phone); } finally { await phone.close(); }
        } catch (e) { block(its, 'blocked', (e as Error).message); } finally { free(); }
      };
      await Promise.all([...mine.filter((c) => c.target === 'web' || c.target === 'api').map((c) => one(c)), onPhone('android'), onPhone('ios')]);
    } finally { await ready.close(); }
  }
  // A run after a fix answers on the issue instead.
  try { if (run.trigger !== 'fix') keepFindings(d.root, run, cases, { ...(d.home ? { home: d.home } : {}), now: now(), ...(d.repo ? { repo: d.repo } : {}) }); } catch (e) { d.log(`the findings were not kept: ${(e as Error).message}`); }
  run.state = stopped() ? 'stopped' : 'done';
  run.endedAt = now();
  runs.write(run);
  if (d.unwatched && run.state === 'done') { try { tellResults(d.root, run, { ...(d.home ? { home: d.home } : {}), now: now(), ...(d.seams ? { seams: d.seams } : {}) }); } catch (e) { d.log(`the results were not sent: ${(e as Error).message}`); } }
  return run;
}
