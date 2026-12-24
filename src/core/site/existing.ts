/**
 * What a website folder already does for search and AI readers, read from its own files. Setup uses it to say so, to
 * check what is there instead of setting it up again, and to offer only what is missing. Reads only; writes nothing.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface SiteState {
  /** Where files that are served as they are live: `public/`, `static/`, else the folder itself. */
  staticDir: string;
  /** The built output, when there is one. */
  built?: string;
  /** What the site already has, in words a person knows. */
  has: string[];
  /** What it lacks of the four pieces that matter. */
  missing: string[];
  /** The site's public address, when its own files say it. */
  origin?: string;
  /** The facts onecrew wrote earlier (entity.json), so they are not asked for again. */
  facts?: { company?: { name: string }; product?: { name: string; summary: string }; training?: 'allow' | 'disallow' };
}

const STATIC = ['public', 'static'];
const BUILT = ['dist', 'build', 'out', '_site'];
const PIECES = ['robots.txt', 'llms.txt', 'sitemap.xml'] as const;

const read = (file: string): string | null => { try { return readFileSync(file, 'utf8'); } catch { return null; } };
const isDir = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** The https origin one of the site's own files names: its facts, its robots.txt sitemap line, or a canonical link. */
function originOf(places: string[]): string | undefined {
  for (const dir of places) {
    const facts = read(join(dir, 'entity.json'));
    try { const o = (JSON.parse(facts ?? '{}') as { origin?: string }).origin; if (o && /^https:\/\//.test(o)) return o.replace(/\/$/, ''); } catch { /* not onecrew's file */ }
    const robots = read(join(dir, 'robots.txt'))?.match(/^\s*Sitemap:\s*(https:\/\/[^/\s]+)/im)?.[1];
    if (robots) return robots;
    const canonical = read(join(dir, 'index.html'))?.match(/<link[^>]+rel=["']canonical["'][^>]+href=["'](https:\/\/[^/"']+)/i)?.[1];
    if (canonical) return canonical;
  }
  return undefined;
}

/** Whether any page or fragment of the site carries JSON-LD (searched in the places a site keeps its pages, a few levels deep). */
function hasStructuredData(places: string[]): boolean {
  let seen = 0;
  const walk = (dir: string, depth: number): boolean => {
    if (depth > 3 || seen > 400) return false;
    let names: string[];
    try { names = readdirSync(dir); } catch { return false; }
    for (const n of names) {
      if (n === 'node_modules' || n.startsWith('.')) continue;
      const p = join(dir, n);
      if (isDir(p)) { if (walk(p, depth + 1)) return true; continue; }
      if (!/\.(html?|astro|svelte|vue|jsx|tsx|njk|liquid|mdx?)$/i.test(n) && n !== 'visibility-head.html') continue;
      seen++;
      if (/application\/ld\+json/i.test(read(p) ?? '')) return true;
    }
    return false;
  };
  return places.some((d) => isDir(d) && walk(d, 0));
}

export function inspectSite(web: string): SiteState {
  const staticDir = STATIC.map((d) => join(web, d)).find(isDir) ?? web;
  const built = BUILT.map((d) => join(web, d)).find(isDir);
  const places = [...new Set([staticDir, ...(built ? [built] : []), web])];
  const has: string[] = [];
  const missing: string[] = [];
  for (const piece of PIECES) (places.some((d) => existsSync(join(d, piece))) ? has : missing).push(piece);
  (hasStructuredData([...places, join(web, 'src')]) ? has : missing).push('structured data (JSON-LD)');
  const state: SiteState = { staticDir, has, missing };
  if (built) state.built = built;
  const origin = originOf(places);
  if (origin) state.origin = origin;
  try { state.facts = JSON.parse(read(join(staticDir, 'entity.json')) ?? 'null') ?? undefined; } catch { /* not onecrew's file */ }
  return state;
}
