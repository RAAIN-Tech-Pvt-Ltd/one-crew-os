/**
 * Founder OS, on top of the free business companion (`onecrew biz`): a runway and revenue model runner, a weighted
 * data-room readiness score, investor and launch packs drafted from what the knowledge base already says, and
 * idea-to-business playbooks. Anything not known is written as **missing**, never invented.
 *
 *   onecrew founder model <product> [--months 24]            runway, break-even and customers needed
 *   onecrew founder readiness <product>                      data-room readiness score and what is missing
 *   onecrew founder pack investor|launch <product>           draft the pack into <product>/packs/
 *   onecrew founder playbook [list | show <id> | start <id> <product>]
 *
 * The business folder is found as the free engine finds it (a business/ folder, or a sibling <repo>-business /
 * -internal / -company / -hq repository); pass --biz <dir> to choose.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { workspacePaths } from '../../core/paths.ts';
import { readJson } from '../../core/state.ts';
import { findWorkspaceRoot, loadConfig } from '../../core/workspace.ts';
import { type Ctx, args, command, out, repoRoot, table, today, UsageError, writeJson, writeText } from '../_shared/kit.ts';

interface Inputs {
  cash: number;
  monthlyCosts: number;
  costGrowthPct: number;
  customers: number;
  pricePerMonth: number;
  newCustomersPerMonth: number;
  newCustomerGrowthPct: number;
  churnPct: number;
  paymentFeePct: number;
}

const TEMPLATE: Inputs & { $comment: string } = {
  $comment: 'Inputs for onecrew founder model. Replace every value with a sourced number; the example values are placeholders, not estimates.',
  cash: 0, monthlyCosts: 0, costGrowthPct: 0, customers: 0, pricePerMonth: 0, newCustomersPerMonth: 0, newCustomerGrowthPct: 0, churnPct: 0, paymentFeePct: 5,
};

function bizRoot(p: { str(n: string): string | undefined }): string {
  const given = p.str('biz');
  if (given) return resolve(given);
  const root = repoRoot();
  const chosen = loadConfig(workspacePaths(findWorkspaceRoot(root) ?? root).config).companions?.business;
  if (chosen && existsSync(chosen)) return chosen;
  const name = basename(root);
  const stems = [name, ...name.split('-').map((_, i, a) => a.slice(0, a.length - i).join('-'))].filter((v, i, a) => v && a.indexOf(v) === i);
  const candidates = [join(root, 'business'), ...stems.flatMap((s) => ['business', 'internal', 'company', 'hq', 'strategy'].map((r) => join(dirname(root), `${s}-${r}`)))];
  for (const c of candidates) if (existsSync(join(c, 'products')) || existsSync(join(c, 'product'))) return c;
  throw new Error('there is no business folder with a product yet. Make them: onecrew init --business business --create, then onecrew biz new product <name>. Or pass --biz <dir>');
}

function productDir(biz: string, slug: string | undefined): string {
  if (!slug || !/^[a-z0-9][a-z0-9-]{0,60}$/.test(slug)) throw new UsageError('<product slug> (see onecrew biz)');
  const dir = ['products', 'product'].map((d) => join(biz, d, slug)).find((d) => existsSync(d));
  if (!dir) throw new Error(`no product ${slug} in ${biz}`);
  return dir;
}

function walk(dir: string, outList: string[] = []): string[] {
  if (!existsSync(dir)) return outList;
  for (const n of readdirSync(dir)) {
    if (n.startsWith('.')) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, outList);
    else outList.push(p);
  }
  return outList;
}

function globMatch(pattern: string, rel: string): boolean {
  const re = new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`, 'i');
  return re.test(rel) || re.test(basename(rel));
}

interface Month {
  m: number;
  customers: number;
  revenue: number;
  costs: number;
  net: number;
  cash: number;
}

function simulate(i: Inputs, months: number): Month[] {
  const rows: Month[] = [];
  let cash = i.cash;
  let customers = i.customers;
  let adds = i.newCustomersPerMonth;
  let costs = i.monthlyCosts;
  for (let m = 1; m <= months; m++) {
    customers = Math.max(0, customers * (1 - i.churnPct / 100) + adds);
    const revenue = customers * i.pricePerMonth * (1 - i.paymentFeePct / 100);
    const net = revenue - costs;
    cash += net;
    rows.push({ m, customers: Math.round(customers), revenue: Math.round(revenue), costs: Math.round(costs), net: Math.round(net), cash: Math.round(cash) });
    adds *= 1 + i.newCustomerGrowthPct / 100;
    costs *= 1 + i.costGrowthPct / 100;
  }
  return rows;
}

function readiness(dataDir: string, biz: string, product: string) {
  const list = readJson<{ items: { area: string; item: string; weight: number; scope: string; patterns: string[] }[] }>(join(dataDir, 'dataroom.json'), { items: [] }).items;
  const productFiles = walk(product).map((f) => relative(product, f).split('\\').join('/'));
  const company = existsSync(join(biz, 'company')) ? walk(join(biz, 'company')).map((f) => relative(join(biz, 'company'), f).split('\\').join('/')) : [];
  const rows = list.map((it) => {
    const pool = it.scope === 'company' ? company : it.scope === 'product' ? productFiles : [...productFiles, ...company];
    const found = pool.filter((f) => it.patterns.some((p) => globMatch(p, f)));
    const missingMarks = found.reduce((n, f) => n + (readFileSafe(join(it.scope === 'company' ? join(biz, 'company') : product, f)).match(/\*\*missing\*\*/gi)?.length ?? 0), 0);
    const score = !found.length ? 0 : missingMarks ? it.weight / 2 : it.weight;
    return { ...it, found: found.slice(0, 3), missingMarks, score };
  });
  return { rows, score: Math.round(rows.reduce((s, r) => s + r.score, 0)), max: rows.reduce((s, r) => s + r.weight, 0) };
}

function readFileSafe(f: string): string {
  try {
    return statSync(f).size < 2_000_000 ? readFileSync(f, 'utf8') : '';
  } catch {
    return '';
  }
}

/** The first paragraph after a heading, or the first paragraph of a file; **missing** when absent. */
function firstParagraph(file: string): string {
  const t = readFileSafe(file).replace(/^#.*$/gm, '').replace(/^\|.*\|$/gm, '').trim();
  const para = t.split(/\n\s*\n/).find((x) => x.trim() && !x.startsWith('```'));
  return para ? para.trim().slice(0, 800) : '**missing**';
}

export function activate(ctx: Ctx): void {
  command(ctx, 'model', 'runway, break-even and customers needed, from <product>/finance/model-inputs.json', (argv) => {
    const p = args(argv, [], ['months', 'biz', 'file']);
    const biz = bizRoot(p);
    const product = productDir(biz, p.pos[0]);
    const file = p.str('file') ? resolve(p.str('file')!) : join(product, 'finance', 'model-inputs.json');
    if (!existsSync(file)) {
      writeJson(file, TEMPLATE);
      out(`No inputs yet. Wrote ${relative(biz, file)}: fill in sourced numbers, then run this again.`);
      return 1;
    }
    const i = { ...TEMPLATE, ...readJson<Partial<Inputs>>(file, {}) };
    const months = p.num('months') ?? 24;
    if (!Number.isInteger(months) || months < 1 || months > 120) throw new UsageError('--months 1..120');
    const rows = simulate(i, months);
    const runout = rows.find((r) => r.cash < 0);
    const breakeven = rows.find((r) => r.net >= 0 && r.revenue > 0);
    const unit = i.pricePerMonth * (1 - i.paymentFeePct / 100);
    const needed = unit > 0 ? Math.ceil(i.monthlyCosts / unit) : null;
    const summary = { runwayMonths: runout ? runout.m - 1 : null, breakEvenMonth: breakeven?.m ?? null, customersToCoverCosts: needed, endCash: rows.at(-1)!.cash };
    writeJson(join(product, 'finance', 'model-output.json'), { generated: today(), inputs: file, summary, months: rows });
    if (p.has('json')) {
      out(JSON.stringify({ summary, months: rows }, null, 2));
      return 0;
    }
    out(table([['month', 'customers', 'revenue', 'costs', 'net', 'cash'], ...rows.filter((r) => r.m <= 6 || r.m % 3 === 0).map((r) => [String(r.m), String(r.customers), String(r.revenue), String(r.costs), String(r.net), String(r.cash)])]));
    out(`Runway: ${summary.runwayMonths === null ? `beyond ${months} months` : `${summary.runwayMonths} months`}. Break-even: ${summary.breakEvenMonth ? `month ${summary.breakEvenMonth}` : `not within ${months} months`}. Customers to cover today's costs: ${needed ?? 'n/a (no price)'}.`);
    out(`Written to ${relative(biz, join(product, 'finance', 'model-output.json'))}. The model is only as good as the inputs: source each one.`);
    return 0;
  });

  command(ctx, 'readiness', 'data-room readiness score for a product, and what is missing', (argv) => {
    const p = args(argv, [], ['biz']);
    const biz = bizRoot(p);
    const product = productDir(biz, p.pos[0]);
    const r = readiness(join(ctx.dir, 'data'), biz, product);
    if (p.has('json')) {
      out(JSON.stringify(r, null, 2));
      return 0;
    }
    out(table([['area', 'item', 'points', 'found'], ...r.rows.map((x) => [x.area, x.item, `${x.score}/${x.weight}`, x.found.length ? `${x.found.join(', ')}${x.missingMarks ? ` (${x.missingMarks} **missing**)` : ''}` : 'MISSING'])]));
    out(`Readiness: ${r.score}/${r.max}. Items with **missing** marks count half until they are filled.`);
    return 0;
  });

  command(ctx, 'pack', 'draft an investor or launch pack from what the knowledge base already says', (argv) => {
    const p = args(argv, [], ['biz']);
    const [kind, slug] = p.pos;
    if (kind !== 'investor' && kind !== 'launch') throw new UsageError('pack investor|launch <product>');
    const biz = bizRoot(p);
    const product = productDir(biz, slug);
    const model = readJson<{ summary?: { runwayMonths: number | null; breakEvenMonth: number | null } }>(join(product, 'finance', 'model-output.json'), {});
    const values: Record<string, string> = {
      product: firstLine(join(product, 'README.md')) ?? slug!,
      date: today(),
      productSummary: firstParagraph(existsSync(join(product, 'product.md')) ? join(product, 'product.md') : join(product, 'README.md')),
      pricing: existsSync(join(product, 'pricing.md')) ? firstParagraph(join(product, 'pricing.md')) : '**missing**',
      traction: existsSync(join(product, 'evidence')) ? `${walk(join(product, 'evidence')).length} evidence documents in evidence/` : '**missing**',
      finance: model.summary ? `Runway ${model.summary.runwayMonths ?? 'beyond the modelled period'} months; break-even ${model.summary.breakEvenMonth ? `month ${model.summary.breakEvenMonth}` : 'not in the modelled period'} (onecrew founder model).` : '**missing** (run onecrew founder model)',
      runway: model.summary ? `${model.summary.runwayMonths ?? 'Beyond the modelled period'} months at the modelled plan.` : '**missing**',
    };
    const src = join(ctx.dir, 'data', 'packs', kind);
    const dest = join(product, 'packs', `${kind}-${today()}`);
    const written: string[] = [];
    for (const f of readdirSync(src).sort()) {
      const text = readFileSync(join(src, f), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k: string) => values[k] ?? '**missing**');
      writeText(join(dest, f), text);
      written.push(relative(biz, join(dest, f)));
    }
    out(`Drafted ${written.length} files:\n${written.map((w) => `  ${w}`).join('\n')}\nEvery **missing** needs a sourced answer before it is shared.`);
    return 0;
  });

  command(ctx, 'playbook', 'idea-to-business playbooks: list, show, or start one for a product', (argv) => {
    const p = args(argv, [], ['biz']);
    const [sub = 'list', id, slug] = p.pos;
    const dir = join(ctx.dir, 'data', 'playbooks');
    const ids = readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();
    if (sub === 'list') {
      for (const x of ids) out(`${x.padEnd(24)} ${firstLine(join(dir, `${x}.md`)) ?? ''}`);
      return 0;
    }
    if (!id || !ids.includes(id)) throw new UsageError(`playbook show|start <${ids.join('|')}> [product]`);
    const text = readFileSync(join(dir, `${id}.md`), 'utf8');
    if (sub === 'show') {
      out(text.trimEnd());
      return 0;
    }
    if (sub !== 'start') throw new UsageError('playbook [list | show <id> | start <id> <product>]');
    const biz = bizRoot(p);
    const product = productDir(biz, slug);
    const target = join(product, 'playbooks', `${today()}-${id}.md`);
    if (existsSync(target)) throw new Error(`${relative(biz, target)} already exists`);
    writeText(target, `${text.trimEnd()}\n\nStarted ${today()}.\n`);
    out(`Started: ${relative(biz, target)}. Tick the boxes as you go.`);
    return 0;
  });
}

function firstLine(file: string): string | null {
  const m = /^#\s+(.+)$/m.exec(readFileSafe(file));
  return m ? m[1]!.trim() : null;
}
