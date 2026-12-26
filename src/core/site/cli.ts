import { readNamed } from '../named-file.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AI_HISTORY_FILE, aiTrend, aiVisits, leadReport, mergeAiHistory, readAiHistory, readSubmissions, type Bucket } from './attribution.ts';
import { applyScaffold, builtPages, planScaffold, sitemapXml, type EntityFacts } from './scaffold.ts';
import { checkVisibility } from './visibility.ts';

export const SITE_HELP = `onecrew site check <built-folder> --origin <https://host> [--entities Organization,Product]   visibility for search and AI readers: titles, canonicals, sitemap, robots.txt, llms.txt, JSON-LD and links; exits 1 on any problem
onecrew site scaffold <static-folder> --origin <https://host> --company "<name>" --product "<name>" --summary "<one line>" --training allow|disallow [--company-url <https://...>] [--same-as <https://...>]... [--built <built-folder>] [--yes]   write the missing robots.txt, llms.txt, entity facts, head snippet, form attribution script and sitemap; without --yes it only lists them; never overwrites
onecrew site sitemap <built-folder> --origin <https://host> [--yes]   write sitemap.xml from the built pages (noindex pages left out); run it after each build
onecrew site leads <submissions.jsonl|.json|.csv> [--origin <https://host>]   where form submissions came from: ai, search, social, campaign, referral, direct
onecrew site ai-visits <access.log>... [--save] [--days <n>] [--file <path>]   AI crawlers and visitors from AI services in a web server log, by day, service and page; --save adds them to the history in .onecrew/site/ai-visits.json and shows the change
onecrew site ai-visits --history [--days <n>] [--file <path>]   the last n days (7) of the saved history against the n days before, by service and page
Everything runs on this computer from your own files; nothing is sent to an analytics service.`;

const flag = (a: string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
const flags = (a: string[], n: string): string[] => a.flatMap((x, i) => (x === `--${n}` && a[i + 1] ? [a[i + 1]!] : []));
const BARE = new Set(['--yes', '--save', '--history']);
const positional = (a: string[]): string[] => { const out: string[] = []; for (let i = 0; i < a.length; i++) { if (a[i]!.startsWith('--')) { if (!BARE.has(a[i]!)) i++; } else out.push(a[i]!); } return out; };

export function siteCommand(args: string[], root: string, out: (t: string) => void): number {
  const [sub, ...pos] = positional(args);
  const at = (p: string | undefined): string | undefined => (p ? resolve(root, p) : undefined);
  try {
    if (sub === 'check') {
      const dir = at(pos[0]); const origin = flag(args, 'origin');
      if (!dir || !origin) { out(SITE_HELP); return 2; }
      if (!existsSync(dir)) { out(`${dir} does not exist; build the site first`); return 1; }
      const entities = flag(args, 'entities')?.split(',').map((x) => x.trim()).filter(Boolean);
      const problems = checkVisibility(dir, new URL(origin).origin, entities ? { entities } : {});
      for (const p of problems) out(p);
      out(problems.length ? `${problems.length} visibility problem(s). .docs/features/site-visibility.md says how to fix each.` : 'Visibility check passed.');
      return problems.length ? 1 : 0;
    }
    if (sub === 'scaffold') {
      const dir = at(pos[0]); const origin = flag(args, 'origin'); const training = flag(args, 'training');
      if (!dir || !origin || !flag(args, 'company') || !flag(args, 'product') || !flag(args, 'summary') || (training !== 'allow' && training !== 'disallow')) { out(SITE_HELP); return 2; }
      const facts: EntityFacts = {
        origin, training,
        company: { name: flag(args, 'company')!, ...(flag(args, 'company-url') ? { url: flag(args, 'company-url')! } : {}), ...(flags(args, 'same-as').length ? { sameAs: flags(args, 'same-as') } : {}) },
        product: { name: flag(args, 'product')!, summary: flag(args, 'summary')! },
      };
      return scaffoldOut(dir, facts, at(flag(args, 'built')), args.includes('--yes'), out);
    }
    if (sub === 'sitemap') {
      const dir = at(pos[0]); const origin = flag(args, 'origin');
      if (!dir || !origin) { out(SITE_HELP); return 2; }
      const pages = builtPages(dir);
      if (!pages.length) { out(`no .html pages in ${dir}`); return 1; }
      if (!args.includes('--yes')) { out(`would write ${join(dir, 'sitemap.xml')} with ${pages.length} pages. Run again with --yes to write it.`); return 0; }
      writeFileSync(join(dir, 'sitemap.xml'), sitemapXml({ origin: new URL(origin).origin }, pages));
      out(`wrote ${join(dir, 'sitemap.xml')} with ${pages.length} pages`);
      return 0;
    }
    if (sub === 'leads') {
      const file = at(pos[0]);
      if (!file) { out(SITE_HELP); return 2; }
      const r = leadReport(readSubmissions(readNamed(file)), flag(args, 'origin'));
      out(`${r.total} submissions: ${(Object.entries(r.buckets) as [Bucket, number][]).map(([b, n]) => `${b} ${n}`).join(', ')}`);
      for (const s of r.sources.slice(0, 20)) out(`  ${s.bucket.padEnd(9)} ${s.source.padEnd(28)} ${s.count}`);
      if (r.landing.length) { out('Landing pages:'); for (const l of r.landing.slice(0, 20)) out(`  ${l.page.padEnd(36)} ${l.count}`); }
      return 0;
    }
    if (sub === 'ai-visits') {
      const files = pos.flatMap((p) => at(p) ?? []);
      const save = args.includes('--save'); const history = args.includes('--history');
      const span = Number(flag(args, 'days') ?? 7);
      if ((!files.length && !history) || (history && files.length) || !Number.isInteger(span) || span < 1) { out(SITE_HELP); return 2; }
      const file = at(flag(args, 'file')) ?? join(root, AI_HISTORY_FILE);
      if (history) return showTrend(readAiHistory(existsSync(file) ? readFileSync(file, 'utf8') : undefined), span, file, out);
      const rows = aiVisits(files.map(readNamed).join('\n'));
      if (!save) {
        if (!rows.length) { out('No AI crawler or AI-service visit in these logs.'); return 0; }
        for (const r of rows) out(`${r.day}  ${r.service.padEnd(24)} ${r.kind.padEnd(8)} ${r.path.padEnd(36)} ${r.count}`);
        return 0;
      }
      const m = mergeAiHistory(readAiHistory(existsSync(file) ? readFileSync(file, 'utf8') : undefined), rows);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(m.history, null, 2)}\n`);
      out(`Saved to ${file}: ${m.added.length} new day(s), ${m.updated.length} updated${m.kept.length ? `, ${m.kept.length} kept as saved because this run saw less of them (${m.kept.join(', ')}); give the rotated log too` : ''}.`);
      return showTrend(m.history, span, file, out);
    }
  } catch (e) { out((e as Error).message); return 1; }
  out(SITE_HELP);
  return 2;
}

function showTrend(history: ReturnType<typeof readAiHistory>, span: number, file: string, out: (t: string) => void): number {
  const t = aiTrend(history, span);
  if (!t) { out(`No saved AI visits in ${file}. Run onecrew site ai-visits <access.log> --save first.`); return 0; }
  out(`AI readers ${t.from} to ${t.to}, against the ${span} day(s) before:`);
  for (const s of t.services) out(`  ${s.service.padEnd(24)} ${s.kind.padEnd(8)} ${String(s.recent).padStart(6)}  (before ${s.before})`);
  if (t.pages.length) { out('Pages read most:'); for (const p of t.pages.slice(0, 10)) out(`  ${p.path.padEnd(36)} ${p.count}`); }
  return 0;
}

/** Shows or writes the scaffold. Shared by `onecrew site scaffold` and setup. */
export function scaffoldOut(dir: string, facts: EntityFacts, built: string | undefined, yes: boolean, out: (t: string) => void, have: string[] = []): number {
  const plan = planScaffold(dir, facts, built, have);
  for (const k of plan.kept) out(`kept ${k}: it already exists; compare it with what the scaffold would write and merge by hand`);
  if (!plan.write.length) { out('Nothing is missing.'); return 0; }
  if (!yes) { for (const w of plan.write) out(`would write ${join(dir, w.file)}`); out('Run again with --yes to write them.'); return 0; }
  const written = applyScaffold(dir, plan);
  out(`wrote ${written.map((w) => join(dir, w)).join(', ')}`);
  if (written.includes('visibility-head.html')) out('Include visibility-head.html in the <head> of your home page, and onecrew-attribution.js on pages with forms.');
  if (!plan.write.some((w) => w.file === 'sitemap.xml')) out('After each build, run: onecrew site sitemap <built-folder> --origin ' + facts.origin);
  return 0;
}
