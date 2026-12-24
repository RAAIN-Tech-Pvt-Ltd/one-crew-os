/**
 * What is checked before anyone is asked to approve a post: the platform's limits, the company's banned words, anything
 * not public yet, credentials, and that each link answers. Every problem is said at once, in words the writer can act on.
 */
import { SECRET_PATTERNS } from '../secret-patterns.ts';
import { lengthOf, LIMITS, URL_IN_TEXT } from './platforms.ts';
import { platformOf, type Variant } from './types.ts';

export interface Rules { banned: readonly string[]; unreleased: readonly { name: string; where: string }[] }
/** Whether an address answers; 0 when nothing did. */
export type Probe = (url: string) => Promise<number>;

const escaped = (s: string): string => s.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
/** The words as a person would write them: any case, any spacing, and not inside a longer word. */
export const says = (text: string, phrase: string): boolean => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(phrase)}(?![\\p{L}\\p{N}])`, 'iu').test(text);

/** An address the outside world can open: https, a real host name, and not this computer or its network. */
export function publicAddress(url: string): string | undefined {
  let u: URL;
  try { u = new URL(url); } catch { return 'is not an address'; }
  if (u.protocol !== 'https:') return 'must start with https://';
  if (u.username || u.password) return 'holds a sign-in';
  if (!/\.[a-z][a-z0-9-]+$/i.test(u.hostname) || /(^|\.)(localhost|local|internal|lan|home|corp|test|example|invalid)$/i.test(u.hostname)) return 'does not lead to a public site';
  return undefined;
}

export const probe: Probe = async (url) => {
  try { const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'onecrew-link-check' } }); await r.body?.cancel(); return r.status; } catch { return 0; }
};

const linksOf = (text: string): string[] => [...new Set((text.match(URL_IN_TEXT) ?? []).map((u) => u.replace(/[.,;:!?]+$/, '')))];

export async function check(variants: readonly Variant[], rules: Rules, o: { probe?: Probe } = {}): Promise<string[]> {
  const problems: string[] = [];
  const links = new Map<string, string[]>();
  for (const v of variants) {
    const platform = platformOf(v.account), limits = LIMITS[platform];
    const say = (text: string): void => { problems.push(`${v.account}: ${text}`); };
    const all = [v.title ?? '', v.text, ...v.media.map((m) => m.alt)].join('\n');
    if (!v.text.trim()) say('it has no text');
    const n = lengthOf(platform, v.text);
    if (n > limits.text) say(`the text is ${n} characters on ${limits.name}, which takes ${limits.text}`);
    if (limits.title && !v.title?.trim()) say(`${limits.name} needs a title`);
    if (limits.title && v.title && [...v.title].length > limits.title) say(`the title is ${[...v.title].length} characters; ${limits.name} takes ${limits.title}`);
    for (const w of rules.banned) if (says(all, w)) say(`it says "${w}", which the company does not allow (.onecrew/social.json)`);
    for (const u of rules.unreleased) if (says(all, u.name)) say(`it mentions "${u.name}", which is not released yet (${u.where})`);
    for (const [re, kind] of SECRET_PATTERNS) if (re.test(all)) say(`it holds something that looks like ${kind}`);
    if (platform === 'instagram' && linksOf(v.text).length) say('links do not work in an Instagram caption');
    for (const url of linksOf(v.text)) links.set(url, [...(links.get(url) ?? []), v.account]);
  }
  // Asked at once, said in the order they are written.
  const dead = await Promise.all([...links].map(async ([url, on]) => {
    const wrong = publicAddress(url);
    const status = wrong ? 0 : await (o.probe ?? probe)(url);
    // A site that asks for a sign-in or turns a program away still answers a person.
    const why = wrong ?? (status === 0 ? 'does not answer' : status === 404 || status === 410 || status >= 500 ? `answers ${status}` : undefined);
    return why ? [`${on.join(', ')}: the link ${url} ${why}`] : [];
  }));
  return [...problems, ...dead.flat()];
}
