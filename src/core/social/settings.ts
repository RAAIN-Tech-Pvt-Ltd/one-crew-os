/**
 * The company's rules for its posts, `.onecrew/social.json` in the repository, so a change to them is reviewed like code.
 * A file with a wrong entry is refused whole: a typo never loosens who approves or what may be said.
 */
import { existsSync, readFileSync } from 'node:fs';
import { SECRET_ENV } from '../delivery/services.ts';
import { parseQuiet } from '../schedule/quiet.ts';
import { PLATFORMS, type Platform } from './types.ts';
import { companyFile } from '../company/home.ts';

export interface SocialSettings {
  version: 1;
  /** How many people must approve a post. With two, the plan's owner is never one of them. */
  approvers: 1 | 2;
  /** Words and claims no post may contain. */
  banned: string[];
  /** Names of things that are not public yet, beside the decision register's `unreleased` decisions and the roadmap. */
  unreleased: string[];
  /** The most posts a day on one account of a platform. */
  daily: Partial<Record<Platform, number>>;
  /** Hours in which nothing is published, such as `22:00-07:00`. */
  quiet?: string;
  /**
   * The company's own app on each platform. Its secret is named, never written here; `redirect` replaces the address on
   * this computer for an app that must return to an https one.
   */
  apps?: Partial<Record<Platform, { clientId: string; secretEnv?: string; redirect?: string; /** TikTok: the app passed its audit, so posts may be public. */ audited?: boolean; /** TikTok: send videos to the account's inbox, to be posted by hand. */ draft?: boolean }>>;
  /** Where plans and posts are kept, as `openStorage` reads it. Left out: SQLite on this computer. */
  storage?: string;
}

/** Below every platform's own limit, so a mistake is stopped here first. */
export const DAILY: Record<Platform, number> = { linkedin: 5, x: 10, facebook: 5, instagram: 5, youtube: 3, tiktok: 3 };
export const settingsFile = (root: string): string => companyFile(root, '.onecrew', 'social.json');
const DEFAULTS: SocialSettings = { version: 1, approvers: 1, banned: [], unreleased: [], daily: {} };

const words = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim().length > 1);

export function socialSettings(root: string): SocialSettings {
  const file = settingsFile(root);
  if (!existsSync(file)) return { ...DEFAULTS };
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; } catch (e) { throw new Error(`refused: .onecrew/social.json is not valid JSON: ${(e as Error).message}`); }
  const wrong: string[] = [];
  for (const k of Object.keys(raw)) if (!['version', 'approvers', 'banned', 'unreleased', 'daily', 'quiet', 'apps', 'storage'].includes(k)) wrong.push(`unknown field '${k}'`);
  if (raw.version !== 1) wrong.push('version must be 1');
  if (raw.approvers !== undefined && raw.approvers !== 1 && raw.approvers !== 2) wrong.push('approvers is 1 or 2');
  for (const k of ['banned', 'unreleased']) if (raw[k] !== undefined && !words(raw[k])) wrong.push(`${k} is a list of words or phrases, each two characters or more`);
  if (raw.daily !== undefined) {
    if (typeof raw.daily !== 'object' || raw.daily === null || Array.isArray(raw.daily)) wrong.push('daily names platforms with a number each');
    else for (const [p, n] of Object.entries(raw.daily)) if (!(PLATFORMS as readonly string[]).includes(p) || !Number.isInteger(n) || (n as number) < 0) wrong.push(`daily.${p} must be a platform (${PLATFORMS.join(', ')}) with a whole number`);
  }
  if (raw.quiet !== undefined) { try { parseQuiet(String(raw.quiet)); } catch (e) { wrong.push((e as Error).message); } }
  if (raw.apps !== undefined) {
    if (typeof raw.apps !== 'object' || raw.apps === null || Array.isArray(raw.apps)) wrong.push('apps names platforms');
    else for (const [p, v] of Object.entries(raw.apps as Record<string, Record<string, unknown> | null>)) {
      if (!(PLATFORMS as readonly string[]).includes(p)) { wrong.push(`apps.${p} is not one of ${PLATFORMS.join(', ')}`); continue; }
      for (const k of Object.keys(v ?? {})) if (!['clientId', 'secretEnv', 'redirect', ...(p === 'tiktok' ? ['audited', 'draft'] : [])].includes(k)) wrong.push(`apps.${p}.${k} is not known; an app's secret is never written here`);
      if (typeof v?.clientId !== 'string' || !/^\S{3,300}$/.test(v.clientId)) wrong.push(`apps.${p}.clientId is missing`);
      if (v?.secretEnv !== undefined && !SECRET_ENV.test(String(v.secretEnv))) wrong.push(`apps.${p}.secretEnv is the name the secret is kept under, never the secret itself`);
      if (v?.secretEnv === undefined && p !== 'x') wrong.push(`apps.${p}.secretEnv is missing; ${p} gives every app a secret`);
      for (const k of ['audited', 'draft']) if (v?.[k] !== undefined && typeof v[k] !== 'boolean') wrong.push(`apps.${p}.${k} is true or false`);
      if (v?.redirect !== undefined && !/^(https:\/\/[^\s?#]+|http:\/\/(localhost|127\.0\.0\.1):\d+\/[^\s?#]*)$/.test(String(v.redirect))) wrong.push(`apps.${p}.redirect is an https address, or one on this computer with a port`);
    }
  }
  if (raw.storage !== undefined && typeof raw.storage !== 'string') wrong.push('storage is text, such as postgres:env:DATABASE_URL');
  if (wrong.length) throw new Error(`refused: .onecrew/social.json has wrong entries, so no post is approved or published by it:\n${wrong.map((w) => `- ${w}`).join('\n')}`);
  return { ...DEFAULTS, ...(raw as Partial<SocialSettings>), version: 1 };
}
