/**
 * How many automations a person may have on our platform's runner. Local and custom-server automations are never
 * counted: they cost us nothing. Everyone has the same number; a signed license can raise it, never lower it.
 */
import type { LicenseCheck } from '../modules/license.ts';
import { resting, type Job, type ScheduleFile } from './schedule.ts';

export const PLATFORM_RUNNER = 'platform';
export const PLATFORM_AUTOMATIONS = 10;
export const PACK_SIZE = 5;
/** What a license can grant: `automation-cap:25` is a higher number, `automation-pack:2` adds two packs to it. */
const INCLUDED = /^automation-cap:(\d{1,4})$/;
const PACKS = /^automation-pack:(\d{1,4})$/;

/** How many automations may run on the platform. A lapsed or invalid license adds nothing; offline grace still counts. */
export function platformCap(check: LicenseCheck | undefined): number {
  return capOf(check && (check.state === 'valid' || check.state === 'grace') ? check.claims?.ent ?? [] : []);
}

/** The same, from what an account may use, which is how the platform itself knows it. */
export function capOf(ent: readonly string[]): number {
  const packs = ent.reduce((n, e) => n + Number(PACKS.exec(e)?.[1] ?? 0), 0);
  return Math.max(PLATFORM_AUTOMATIONS, ...ent.map((e) => Number(INCLUDED.exec(e)?.[1] ?? 0))) + packs * PACK_SIZE;
}

/** The jobs that run on the platform. Paused ones are not counted: they use no server time. */
export const onPlatform = (jobs: readonly Job[]): Job[] => jobs.filter((j) => j.runner === PLATFORM_RUNNER && !resting(j, new Date()));

/** Throws, naming the limit and what is used, when the schedule has more platform automations than allowed. */
export function assertWithinCap(schedule: ScheduleFile, check: LicenseCheck | undefined): void {
  const cap = platformCap(check);
  const used = onPlatform(schedule.jobs).length;
  if (used <= cap) return;
  throw new Error(`${used} automations are set to run on our platform; the limit is ${cap}. Automations that run on this computer or a server you control have no limit: use --runner <name> for them.`);
}
