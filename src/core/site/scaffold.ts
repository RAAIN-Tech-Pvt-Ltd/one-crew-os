/**
 * Writes the visibility pieces a site is missing (issue 163): robots.txt with a decision per crawler category, llms.txt,
 * the company and product facts once (entity.json), the JSON-LD and social tags generated from them for the site's
 * layout to include, the first-party form attribution script, and a sitemap from the built pages. Uses the site's own
 * files and build, never a service. An existing file is never overwritten: the person merges by hand.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { SEARCH_CRAWLERS, TRAINING_CRAWLERS } from './visibility.ts';
import { ATTRIBUTION_SCRIPT } from './attribution.ts';

export interface EntityFacts {
  /** The site's https origin, such as https://example.com. */
  origin: string;
  company: { name: string; url?: string; sameAs?: string[] };
  product: { name: string; summary: string };
  /** Whether AI companies may use the site to train models. A choice, never defaulted to allow. */
  training: 'allow' | 'disallow';
}

export function checkFacts(f: EntityFacts): string[] {
  const out: string[] = [];
  try { const u = new URL(f.origin); if (u.protocol !== 'https:' || u.origin !== f.origin.replace(/\/$/, '')) out.push(`${f.origin} is not an https origin such as https://example.com`); } catch { out.push(`${f.origin} is not an address`); }
  if (!f.company.name.trim()) out.push('the company name is empty');
  if (!f.product.name.trim()) out.push('the product name is empty');
  if (!f.product.summary.trim()) out.push('the one-line summary is empty');
  for (const u of [f.company.url, ...(f.company.sameAs ?? [])]) if (u && !/^https:\/\/\S+$/.test(u)) out.push(`${u} is not an https address`);
  return out;
}

const origin = (f: EntityFacts): string => f.origin.replace(/\/$/, '');
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export function robotsTxt(f: EntityFacts): string {
  return [
    ...SEARCH_CRAWLERS.map((a) => `User-agent: ${a}`), 'Allow: /', '',
    ...TRAINING_CRAWLERS.map((a) => `User-agent: ${a}`), f.training === 'allow' ? 'Allow: /' : 'Disallow: /', '',
    'User-agent: *', 'Allow: /', '',
    `Sitemap: ${origin(f)}/sitemap.xml`, '',
  ].join('\n');
}

export function llmsTxt(f: EntityFacts, pages: { path: string; title: string }[] = []): string {
  const list = pages.length ? pages : [{ path: '', title: 'Home' }];
  return `# ${f.product.name}\n\n> ${f.product.name}: ${f.product.summary}. A product of ${f.company.name}.\n\n## Pages\n\n${list.map((p) => `- [${p.title}](${origin(f)}/${p.path === 'index.html' ? '' : p.path})`).join('\n')}\n`;
}

/** The organization and the product as schema.org JSON-LD. */
export function entityJsonLd(f: EntityFacts): Record<string, unknown> {
  const orgId = `${f.company.url ?? origin(f)}/#organization`;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'Organization', '@id': orgId, name: f.company.name, url: f.company.url ?? `${origin(f)}/`, ...(f.company.sameAs?.length ? { sameAs: f.company.sameAs } : {}) },
      { '@type': 'Product', name: f.product.name, description: `${f.product.name}: ${f.product.summary}.`, url: `${origin(f)}/`, brand: { '@id': orgId } },
    ],
  };
}

/** What the site's page layout includes in <head> on the home page: the JSON-LD and the social card tags. */
export function headSnippet(f: EntityFacts): string {
  return [
    `<script type="application/ld+json">${JSON.stringify(entityJsonLd(f)).replace(/</g, '\\u003c')}</script>`,
    `<meta property="og:site_name" content="${esc(f.product.name)}">`,
    `<meta property="og:image:alt" content="${esc(`${f.product.name} by ${f.company.name}`)}">`,
    '',
  ].join('\n');
}

const walk = (d: string, out: string[] = []): string[] => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p, out); else out.push(p); } return out; };

/** The built pages a sitemap lists: every .html page except those marked noindex. */
export function builtPages(built: string): { path: string; title: string }[] {
  return walk(built).filter((p) => p.endsWith('.html')).map((p) => ({ p, text: readFileSync(p, 'utf8') }))
    .filter((x) => !/<meta name="robots" content="[^"]*noindex/.test(x.text))
    .map((x) => ({ path: relative(built, x.p).split('\\').join('/'), title: x.text.match(/<title>([^<]*)<\/title>/)?.[1]?.trim() ?? relative(built, x.p) }))
    .sort((a, b) => (a.path === 'index.html' ? -1 : b.path === 'index.html' ? 1 : a.path.localeCompare(b.path)));
}

export function sitemapXml(f: Pick<EntityFacts, 'origin'>, pages: { path: string }[]): string {
  const o = f.origin.replace(/\/$/, '');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map((p) => `  <url><loc>${o}/${p.path === 'index.html' ? '' : p.path}</loc></url>`).join('\n')}\n</urlset>\n`;
}

export interface ScaffoldPlan { write: { file: string; text: string }[]; kept: string[] }

/**
 * What the scaffold would write into the site's static folder `dir`, with `built` (the built output) used for the page
 * list when given. Files that already exist are kept, never replaced; `have` names files the site already has elsewhere
 * (its built output, its root), which are kept as well.
 */
export function planScaffold(dir: string, f: EntityFacts, built?: string, have: string[] = []): ScaffoldPlan {
  const bad = checkFacts(f);
  if (bad.length) throw new Error(bad.join('; '));
  const pages = built && existsSync(built) ? builtPages(built) : [];
  const files: [string, string][] = [
    ['robots.txt', robotsTxt(f)],
    ['llms.txt', llmsTxt(f, pages)],
    ['entity.json', `${JSON.stringify({ origin: origin(f), company: f.company, product: f.product, training: f.training }, null, 2)}\n`],
    ['visibility-head.html', headSnippet(f)],
    ['onecrew-attribution.js', ATTRIBUTION_SCRIPT],
    ...(pages.length ? [['sitemap.xml', sitemapXml(f, pages)] as [string, string]] : []),
  ];
  const plan: ScaffoldPlan = { write: [], kept: [] };
  for (const [name, text] of files) { if (existsSync(join(dir, name)) || have.includes(name)) plan.kept.push(name); else plan.write.push({ file: name, text }); }
  return plan;
}

/** Writes the plan; a file that appeared in the meantime is still not overwritten. */
export function applyScaffold(dir: string, plan: ScaffoldPlan): string[] {
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  for (const w of plan.write) { try { writeFileSync(join(dir, w.file), w.text, { flag: 'wx' }); written.push(w.file); } catch { /* it exists now: leave it */ } }
  return written;
}
