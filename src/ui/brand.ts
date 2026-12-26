/**
 * The product's name on its terminal screens: the product, the company, and the plan on this machine.
 * The company is configuration (brand.json beside the package), not something the engine knows.
 */
import { markCell } from './mark.ts';
import { readFileSync } from 'node:fs';
import { TRUSTED_LICENSE_KEYS } from '../core/modules/keys.ts';
import { deviceId } from '../core/modules/device.ts';
import { LicenseManager } from '../core/modules/license-store.ts';
import { dataHome } from '../core/paths.ts';

export const PRODUCT = 'OneCrew OS';

interface Brand { company: string; site: string; upgrade: string; feedback: string; sentence: string }

function readBrand(): Brand {
  try {
    const b = JSON.parse(readFileSync(new URL('../../brand.json', import.meta.url), 'utf8')) as Partial<Brand>;
    return { company: b.company ?? '', site: b.site ?? '', upgrade: /^https:\/\//.test(b.upgrade ?? '') ? b.upgrade! : '', feedback: /^https:\/\//.test(b.feedback ?? '') ? b.feedback! : '', sentence: b.sentence ?? '' };
  } catch {
    // A build without the file shows no company rather than a wrong one.
    return { company: '', site: '', upgrade: '', feedback: '', sentence: '' };
  }
}

export const { company: COMPANY, site: COMPANY_SITE, upgrade: UPGRADE_URL, feedback: FEEDBACK_URL, sentence: SENTENCE } = readBrand();

/** The first half of the product's sentence: what fits on one row of a screen. */
export const TAGLINE = SENTENCE.split(':')[0]!;

/** The plan text with its upgrade link, for terminals that can open one (OSC 8). */
export const linkUpgrade = (text: string): string => (UPGRADE_URL ? `\u001b]8;;${UPGRADE_URL}\u001b\\${text}\u001b]8;;\u001b\\` : text);

/** The plan on this machine. Without a subscription, everything that is not a paid module is on. */
export function planLabel(home: string = dataHome()): string {
  try {
    const c = new LicenseManager({ keyring: TRUSTED_LICENSE_KEYS, deviceId: deviceId(home), home }).check();
    return c.claims?.ent.length && c.state !== 'invalid' ? `${c.claims.plan} plan${c.state === 'valid' ? '' : ` (${c.state})`}` : 'Free and open source';
  } catch {
    return 'plan unknown (see: onecrew license)';
  }
}

export const siteUrl = (site: string = COMPANY_SITE): string => (/^https?:\/\//i.test(site) ? site : `https://${site}`);

/** The text with the company's site made a link the terminal can open (OSC 8). Terminals without it show plain text. */
export const linkSite = (text: string): string => (COMPANY_SITE ? text.replace(COMPANY_SITE, `\u001b]8;;${siteUrl()}\u001b\\\u001b[4m${COMPANY_SITE}\u001b[24m\u001b]8;;\u001b\\`) : text);

export const companyLine = (): string => (COMPANY ? `by ${COMPANY}${COMPANY_SITE ? ` (${COMPANY_SITE})` : ''}` : '');

/** The opening lines of a screen that scrolls. Nothing at all for output that is not a terminal, or under NO_COLOR. */
export function banner(width: number, version: string, o: { tty: boolean; env?: NodeJS.ProcessEnv; plan?: string }): string[] {
  const env = o.env ?? process.env;
  if (!o.tty || env.NO_COLOR) return [];
  if (width < 60) return [[`${PRODUCT} v${version}`, COMPANY].filter(Boolean).join(' · ')];
  // The logo's mark in text cells stands beside the three lines.
  return [`${PRODUCT} v${version}   ${o.plan ?? planLabel()}`, TAGLINE, linkSite(companyLine())].map((text, i) => { const m = markCell(i); return `${m.ansi ?? m.t} ${text}`.trimEnd(); });
}

/** What `help about` answers: the version, the plan, and who makes it. */
export const aboutLines = (version: string): string[] => [`${PRODUCT} v${version}   ${planLabel()}`, SENTENCE, companyLine(), 'A newer version, and what it changes: upgrade --check'].filter(Boolean);
