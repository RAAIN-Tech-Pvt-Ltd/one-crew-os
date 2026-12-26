/**
 * Jobs that run on our platform: what is sent, sending them, and reading their history on any computer signed in to the
 * account. The jobs live in the repository's schedule file with `runner: platform`; `send` makes the platform hold the
 * same ones for this repository. What leaves this computer is `SENT_FIELDS`, shown before it is sent.
 */
import { deviceId } from '../modules/device.ts';
import { TRUSTED_LICENSE_KEYS } from '../modules/keys.ts';
import { LicenseManager } from '../modules/license-store.ts';
import { PlatformClient } from '../modules/platform-client.ts';
import { platformUrl } from '../modules/platform-address.ts';
import { dataHome } from '../paths.ts';
import { findSecrets } from '../standards/secrets.ts';
import { PLATFORM_RUNNER } from './caps.ts';
import type { Job } from './schedule.ts';

/** Every field of a job the platform receives. Nothing else is sent, whatever the job holds. */
export const SENT_FIELDS = ['id', 'check', 'at', 'agent', 'prompt', 'mode', 'budgetUsd', 'maxFiles', 'timeoutMinutes', 'notify', 'repo', 'model', 'run'] as const;
export type SentJob = Pick<Job, (typeof SENT_FIELDS)[number]>;

/** One run on the platform, as every computer of the account reads it. */
export interface PlatformRun { job: string; repo: string; startedAt: number; ms: number; outcome: 'passed' | 'found' | 'failed' | 'timeout'; tail: string[] }

/** One request to the account's own part of the platform. */
export type PlatformCall = (method: 'GET' | 'PUT', path: string, body?: unknown) => Promise<{ status: number; json: unknown }>;

/** The part of a job the platform receives. */
export function payloadOf(job: Job): SentJob {
  const all = job as unknown as Record<string, unknown>;
  return Object.fromEntries(SENT_FIELDS.filter((k) => all[k] !== undefined).map((k) => [k, all[k]])) as unknown as SentJob;
}

/**
 * Where the platform clones a repository from: `owner/name` for GitHub, the address otherwise. A sign-in written into
 * the address stays here, and a folder on this computer is not an address.
 */
export function cloneAddress(origin: string): string | null {
  const github = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(origin.trim());
  if (github) return github[1]!;
  if (/^[\w.-]+\/[\w.-]+$/.test(origin.trim())) return origin.trim();
  const url = /^https:\/\/(?:[^@/]*@)?([^\s?#]+)$/.exec(origin.trim());
  return url ? `https://${url[1]}` : null;
}

/** The account's part of the platform from this computer, or why it cannot be reached. */
export function platformCall(home = dataHome()): PlatformCall | string {
  const base = platformUrl();
  if (!base) return 'Our platform is not running yet, so nothing can be sent to it. Jobs on this computer or a server you control have no limit: onecrew schedule install, or onecrew schedule serve there.';
  const device = deviceId(home);
  const secret = new LicenseManager({ keyring: TRUSTED_LICENSE_KEYS, deviceId: device, home }).secret();
  if (!secret) return 'Sign in to your account first: onecrew login';
  const client = new PlatformClient(base);
  return (method, path, body) => client.moduleCall(device, secret, 'automations', method, path, body);
}

const said = (r: { status: number; json: unknown }): string => String((r.json as { error?: string } | null)?.error ?? `the platform answered ${r.status}`);

export interface PlatformJobsIo { out: (text: string) => void; call?: PlatformCall | string; home?: string; json?: boolean }

/** The platform's run history for the account, newest first. */
export async function platformRuns(io: PlatformJobsIo): Promise<number> {
  const call = io.call ?? platformCall(io.home);
  if (typeof call === 'string') { io.out(call); return 1; }
  const r = await call('GET', 'runs');
  if (r.status !== 200) { io.out(said(r)); return 1; }
  const runs = (r.json as { runs: PlatformRun[] }).runs;
  if (io.json) { io.out(JSON.stringify(runs, null, 2)); return 0; }
  if (!runs.length) { io.out('Nothing has run on our platform for this account yet.'); return 0; }
  for (const x of runs) io.out(`${new Date(x.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }).padEnd(23)} ${x.job.padEnd(18)} ${x.outcome.padEnd(8)} ${Math.round(x.ms / 1000)}s  ${x.repo}${x.tail.length ? `\n  ${x.tail.at(-1)}` : ''}`);
  return 0;
}

/** Makes the platform hold this repository's platform jobs, after showing what goes. Without `yes` nothing is sent. */
export async function sendJobs(jobs: readonly Job[], origin: string, yes: boolean, io: PlatformJobsIo): Promise<number> {
  const repo = cloneAddress(origin);
  if (!repo) { io.out('The platform clones the repository, so it needs an address it can reach. This one has no https or GitHub origin.'); return 1; }
  const mine = jobs.filter((j) => j.runner === PLATFORM_RUNNER);
  const sent = mine.map((j) => {
    const elsewhere = j.repo ? cloneAddress(j.repo) : repo;
    if (!elsewhere) throw new Error(`${j.id} works on ${j.repo}, which the platform cannot clone`);
    return { job: { ...payloadOf(j), repo: elsewhere }, paused: j.paused === true };
  });
  for (const s of sent) if (findSecrets(JSON.stringify(s.job)).length) { io.out(`${s.job.id} looks like it holds a key or a password, so nothing was sent. Keep it out of the job.`); return 1; }
  io.out(sent.length ? `Our platform would hold these for ${repo}, and nothing else is sent:` : `No job here has --runner ${PLATFORM_RUNNER}, so the platform would hold none for ${repo}.`);
  for (const s of sent) io.out(`  ${JSON.stringify(s.job)}${s.paused ? '  (paused)' : ''}`);
  if (!yes) { io.out('Nothing was sent. Add --yes to send it.'); return 0; }
  const call = io.call ?? platformCall(io.home);
  if (typeof call === 'string') { io.out(call); return 1; }
  const r = await call('PUT', 'jobs', { from: repo, jobs: sent });
  if (r.status !== 200) { io.out(said(r)); return 1; }
  io.out(`Sent. The platform holds ${(r.json as { active: number; cap: number }).active} of ${(r.json as { cap: number }).cap} for your account. What they did: onecrew runs platform`);
  return 0;
}
