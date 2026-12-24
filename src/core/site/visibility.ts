/**
 * Visibility checks for a built site (issue 163): what search engines and AI readers need to find, read and name it.
 * Free and local: it reads the built files only. Each problem names the file and what to fix; .docs/features/site-visibility.md
 * explains every check and its sources. The product's own site check uses this module, and so does `onecrew site check`.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** AI-training crawlers: a site decides each one explicitly, apart from search indexing. */
export const TRAINING_CRAWLERS: string[] = ['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot'];
/** Search crawlers: a site decides them by name or through the catch-all group. */
export const SEARCH_CRAWLERS: string[] = ['Googlebot', 'Bingbot'];

const walk = (d: string, out: string[] = []): string[] => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p, out); else out.push(p); } return out; };
const rel = (dist: string, p: string): string => relative(dist, p).split('\\').join('/');

/** The file a site address or a relative link points at, or undefined when it is not on this site. */
export function fileFor(dist: string, origin: string, href: string, from = join(dist, 'index.html')): string | undefined {
  let path: string;
  if (/^https?:/.test(href)) { if (!href.startsWith(`${origin}/`) && href !== origin) return undefined; path = join(dist, decodeURI(href.slice(origin.length).split('#')[0]!.split('?')[0]!)); }
  else path = href.split('#')[0] ? resolve(dirname(from), decodeURI(href.split('#')[0]!.split('?')[0]!)) : from;
  return existsSync(path) && statSync(path).isDirectory() ? join(path, 'index.html') : path;
}

/** Every internal link, stylesheet, script and alternate that does not resolve, and every anchor that is missing. */
export function brokenLinks(dist: string): string[] {
  dist = resolve(dist);
  const html = walk(dist).filter((p) => p.endsWith('.html'));
  const ids = new Map(html.map((p) => [p, new Set([...readFileSync(p, 'utf8').matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!))]));
  const out: string[] = [];
  for (const p of html) {
    for (const m of readFileSync(p, 'utf8').matchAll(/<(?:a|link|script)\b[^>]*?(?:href|src)="([^"]*)"/g)) {
      const href = m[1]!.replace(/&amp;/g, '&');
      if (/^(https?:|mailto:|data:)/.test(href) || href === '') continue;
      const file = fileFor(dist, '', href, p)!;
      if (!existsSync(file)) { out.push(`${rel(dist, p)}: broken link ${href}`); continue; }
      const hash = href.split('#')[1];
      if (hash && file.endsWith('.html') && !ids.get(file)?.has(hash)) out.push(`${rel(dist, p)}: broken anchor ${href}`);
    }
  }
  return out;
}

/** robots.txt as groups: the user agents named together and the rules that follow them. */
function robotsGroups(text: string): { agents: string[]; rules: string[] }[] {
  const groups: { agents: string[]; rules: string[] }[] = []; let cur: { agents: string[]; rules: string[] } | null = null; let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1]!; const value = m[2]!;
    if (/^user-agent$/i.test(key)) { if (!lastWasAgent || !cur) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(value.trim()); lastWasAgent = true; }
    else { if (cur && /^(allow|disallow)$/i.test(key)) cur.rules.push(`${key.toLowerCase()}: ${value.trim()}`); lastWasAgent = false; }
  }
  return groups;
}

const TYPE_NEEDS: Record<string, string[]> = { Organization: ['name', 'url'], SoftwareApplication: ['name'], Product: ['name'], WebSite: ['name', 'url'], FAQPage: ['mainEntity'] };

/** What is wrong with one JSON-LD block: it must parse, name schema.org and a type, and carry what its type needs. */
export function jsonLdProblems(text: string): string[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let data: any;
  try { data = JSON.parse(text); } catch (e) { return [`JSON-LD does not parse: ${(e as Error).message.slice(0, 80)}`]; }
  const out: string[] = [];
  const nodes: Record<string, unknown>[] = Array.isArray(data) ? data : data['@graph'] ? data['@graph'] : [data];
  const ctx = Array.isArray(data) ? data[0]?.['@context'] : data['@context'];
  if (!/schema\.org/.test(String(ctx ?? ''))) out.push('JSON-LD has no schema.org @context');
  for (const n of nodes) {
    const type = n?.['@type'];
    if (!type) { out.push('a JSON-LD node has no @type'); continue; }
    for (const k of TYPE_NEEDS[String(type)] ?? []) if (n[k] === undefined || n[k] === '' || (Array.isArray(n[k]) && !n[k].length)) out.push(`JSON-LD ${type} has no ${k}`);
    if (n.url && !/^https:\/\//.test(String(n.url))) out.push(`JSON-LD ${type} url is not an https address`);
  }
  return out;
}

/**
 * The visibility problems of a built site at `origin` (https://host): titles and descriptions present and unique, a
 * canonical on every indexable page, sitemap entries that are real pages, robots.txt deciding search and each training
 * crawler with a sitemap line, llms.txt in its format with links that resolve, valid JSON-LD, and internal links that
 * resolve. `entities` names JSON-LD types the home page must state.
 */
export function checkVisibility(dist: string, origin: string, o: { entities?: string[] } = {}): string[] {
  dist = resolve(dist);
  const problems: string[] = [];
  const fail = (m: string): number => problems.push(m);
  const all = walk(dist);
  const html = all.filter((p) => p.endsWith('.html'));
  const indexable = html.filter((p) => !/<meta name="robots" content="[^"]*noindex/.test(readFileSync(p, 'utf8')));
  const seen = { title: new Map<string, string[]>(), description: new Map<string, string[]>() };
  for (const p of indexable) {
    const text = readFileSync(p, 'utf8'); const r = rel(dist, p);
    const title = text.match(/<title>([^<]*)<\/title>/)?.[1]?.trim();
    const desc = text.match(/<meta name="description" content="([^"]*)"/)?.[1]?.trim();
    if (!title) fail(`${r}: no <title>`); else seen.title.set(title, [...(seen.title.get(title) ?? []), r]);
    if (!desc) fail(`${r}: no meta description`); else seen.description.set(desc, [...(seen.description.get(desc) ?? []), r]);
    const canonical = text.match(/<link rel="canonical" href="([^"]*)"/)?.[1];
    const expected = r === 'index.html' ? `${origin}/` : `${origin}/${r}`;
    if (!canonical) fail(`${r}: no canonical link; add <link rel="canonical" href="${expected}">`);
    else if (canonical !== expected) fail(`${r}: canonical ${canonical} is not this page (${expected})`);
    for (const m of text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) for (const x of jsonLdProblems(m[1]!.replace(/\\u003c/g, '<'))) fail(`${r}: ${x}`);
  }
  for (const [kind, m] of Object.entries(seen)) for (const [v, pages] of m) if (pages.length > 1) fail(`the same ${kind} on ${pages.join(', ')}: "${v.slice(0, 60)}"`);

  const sitemap = join(dist, 'sitemap.xml');
  if (!existsSync(sitemap)) fail('no sitemap.xml');
  else {
    const locs = [...readFileSync(sitemap, 'utf8').matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]!.trim());
    if (!locs.length) fail('sitemap.xml lists no pages');
    for (const l of locs) { const f = fileFor(dist, origin, l); if (!f) fail(`sitemap.xml: ${l} is not on ${origin}`); else if (!existsSync(f)) fail(`sitemap.xml: ${l} is not a page of the site`); }
  }

  const robots = join(dist, 'robots.txt');
  if (!existsSync(robots)) fail('no robots.txt');
  else {
    const text = readFileSync(robots, 'utf8');
    const groups = robotsGroups(text);
    const named = (a: string): boolean => groups.some((g) => g.agents.some((x) => x.toLowerCase() === a.toLowerCase()) && g.rules.length);
    for (const a of TRAINING_CRAWLERS) if (!named(a)) fail(`robots.txt: the training crawler ${a} is not decided; name it in an Allow or Disallow group`);
    if (!SEARCH_CRAWLERS.some(named) && !named('*')) fail('robots.txt: search crawlers are not decided; add a group for them or for *');
    if (!/^sitemap:\s*https:\/\/\S+/im.test(text)) fail('robots.txt: no Sitemap line');
  }

  const llms = join(dist, 'llms.txt');
  if (!existsSync(llms)) fail('no llms.txt');
  else {
    const text = readFileSync(llms, 'utf8');
    if (!/^# \S/.test(text)) fail('llms.txt: does not start with "# <name>"');
    if (!/^> \S/m.test(text)) fail('llms.txt: no "> " summary line');
    const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!);
    if (!links.length) fail('llms.txt: lists no pages');
    for (const l of links) { const f = fileFor(dist, origin, l); if (f && !existsSync(f)) fail(`llms.txt: ${l} is not a page of the site`); }
  }

  if (o.entities?.length) {
    const home = join(dist, 'index.html');
    const types = existsSync(home) ? [...readFileSync(home, 'utf8').matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((m) => { try { const d = JSON.parse(m[1]!.replace(/\\u003c/g, '<')); return ((d['@graph'] ?? (Array.isArray(d) ? d : [d])) as { '@type'?: string }[]).map((n) => n['@type']); } catch { return []; } }) : [];
    for (const t of o.entities) if (!types.includes(t)) fail(`index.html: no JSON-LD ${t}; the entity facts are not stated on the home page`);
  }

  problems.push(...brokenLinks(dist));
  return problems;
}
