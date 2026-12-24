/**
 * What has to be true before a case runs (issue 395): its services run, the app answers, the test data is loaded, and the
 * test accounts are known. Whatever is missing stops the run with its reason, and what the run started it stops again.
 */
import { spawn } from 'node:child_process';
import { discoverServices } from '../services/discover.ts';
import { askHealth, waitHealthy } from '../services/health.ts';
import type { ServiceControl } from '../repo/commands.ts';
import type { Case } from './cases.ts';
import { openGate, type Gate } from './gate.ts';
import { originOf, projectOf, type QaProject, type QaSettings } from './settings.ts';

export interface PrepareIO {
  root: string;
  settings: QaSettings;
  /** The folder of a project of this workspace, for its own commands. */
  folder: (project: string) => string | undefined;
  services?: ServiceControl;
  env: NodeJS.ProcessEnv;
  log: (t: string) => void;
  /** How often an app that does not answer yet is asked again. */
  everyMs?: number;
}
export interface Ready {
  name: string;
  project: QaProject;
  origins: string[];
  gate?: Gate;
  /** The test accounts, as names a case can use and the values behind them. They stay in memory and in the browser's own secrets file. */
  secrets: Record<string, string>;
  /** Loads a case's test data; the same data is loaded again for each case that names it. */
  load: (c: Case) => Promise<void>;
  close: () => Promise<void>;
}

/** `user.password` of the settings is `USER_PASSWORD` to whoever carries out the case. */
export const secretName = (who: string, field: string): string => `${who}_${field}`.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();

export function readAccounts(p: QaProject, env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}, missing: string[] = [];
  for (const [who, fields] of Object.entries(p.accounts)) for (const [field, name] of Object.entries(fields)) { const v = env[name]; if (v) out[secretName(who, field)] = v; else missing.push(name); }
  if (missing.length) throw new Error(`the test accounts need ${missing.join(', ')} in the environment`);
  return out;
}

/** Runs a command of the project's own, and gives its last words when it fails. */
export const command = (run: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<void> => new Promise((ok, no) => {
  const child = spawn(run, { cwd, env, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d: Buffer) => { said = (said + d.toString()).slice(-2000); });
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  child.on('error', (e) => { clearTimeout(timer); no(e); });
  child.on('close', (code) => { clearTimeout(timer); if (code === 0) ok(); else no(new Error(said.trim().split('\n').slice(-3).join(' ') || `it ended with ${code}`)); });
});

/** Gets one project ready for its cases. */
export async function prepare(io: PrepareIO, project: string | undefined, cases: readonly Case[]): Promise<Ready> {
  const { name, project: p } = projectOf(io.settings, project);
  const secrets = readAccounts(p, io.env);
  const cwd = io.folder(name) ?? io.root;
  for (const c of cases) if (c.data && !p.data[c.data]) throw new Error(`${c.id} needs the data '${c.data}', and .onecrew/qa.json has no command for it under projects.${name}${p.on ? `.environments.${p.on}` : ''}.data`);
  const web = cases.some((c) => c.target === 'web' || c.target === 'api');
  for (const t of ['android', 'ios'] as const) if (cases.some((c) => c.target === t) && !p[t]) throw new Error(`.onecrew/qa.json does not name the ${t === 'ios' ? 'iOS' : 'Android'} app of ${name}: add projects.${name}.${t}.app`);
  if (web && !p.url) throw new Error(`.onecrew/qa.json does not say where ${name} answers: add projects.${name}.url, such as http://localhost:3000`);

  // What runs somewhere else is running there already; starting it here would test nothing.
  const needs = p.on ? [] : [...new Set(cases.flatMap((c) => c.needs))];
  let started: string[] = [], gate: Gate | undefined;
  const close = async (): Promise<void> => { await gate?.close(); if (started.length) { await io.services?.stop(started); io.log(`stopped what the run started: ${started.join(', ')}`); started = []; } };
  try {
    if (needs.length) {
      if (!io.services) throw new Error(`the cases need ${needs.join(', ')} running, and there is no workspace here to start them from`);
      const running = await io.services.running(), missing = needs.filter((n) => !running.includes(n));
      if (missing.length) { io.log(`starting ${missing.join(', ')}`); started = missing; await io.services.start(missing); }
    }
    const declared = p.on ? [] : discoverServices(cwd).filter((s) => s.port !== undefined);
    // An app on a phone talks to the same address, so it is waited for as well.
    if (p.url) {
      const a = await waitHealthy(() => askHealth({ url: p.url, ...(p.health ? { healthPath: p.health } : {}) }), { timeoutMs: p.timeoutSec * 1000, ...(io.everyMs ? { everyMs: io.everyMs } : {}) });
      if (a.health !== 'ok') throw new Error(`${name} did not get ready in ${p.timeoutSec} seconds: ${a.why}`);
      io.log(a.why);
    }
    const origins = [...new Set([...(p.url ? [originOf(p.url)] : []), ...declared.map((s) => `http://localhost:${s.port}`), ...p.allowedOrigins])];
    if (web) gate = await openGate(origins);
    return {
      name, project: p, origins, secrets, close, ...(gate ? { gate } : {}),
      load: async (c) => {
        if (!c.data) return;
        try { await command(p.data[c.data]!, cwd, io.env, p.timeoutSec * 1000); } catch (e) { throw new Error(`the test data '${c.data}' did not load: ${(e as Error).message}`); }
      },
    };
  } catch (e) { await close(); throw e; }
}
