/**
 * The business companion: a markdown knowledge base, one folder per product plus company-wide documents.
 *
 *   <business>/products/<slug>/README.md, status.md, product.md, market.md, pricing.md, ...
 *   <business>/products/<slug>/decisions/NNNN-title.md   numbered business decisions
 *   <business>/products/<slug>/research/YYYY-MM-DD-*.md  dated research, never edited afterwards
 *   <business>/products/<slug>/finance/                   models (e.g. projection.py) and their outputs
 *   <business>/products/<slug>/fundraising/data-room.md   a checklist table with a State column
 *   <business>/products/<slug>/evidence/, templates/, market-entry/ ...
 *   <business>/company/                                   company-wide documents
 *
 * Every document opens with a header table (Owner, Status, Last reviewed). Numbers are sourced or labeled,
 * and anything not yet known is written as **missing**, never invented.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';

export interface BizLayout {
  root: string;
  productsDir: string;
  companyDir: string | null;
}

export function bizLayout(root: string): BizLayout {
  const abs = resolve(root);
  const productsDir = ['products', 'product'].map((d) => join(abs, d)).find((d) => isDir(d)) ?? join(abs, 'products');
  const company = join(abs, 'company');
  return { root: abs, productsDir, companyDir: isDir(company) ? company : null };
}

// ---- parsing ------------------------------------------------------------------------------------------------------

export interface DocHeader {
  title?: string;
  owner?: string;
  status?: string;
  reviewed?: string;
  reviewedKey?: string;
}

const REVIEWED_KEYS = ['Last reviewed', 'Last assessed', 'Research date', 'Researched', 'Last updated'];

export function parseHeader(md: string): DocHeader {
  const h: DocHeader = {};
  const title = /^#\s+(.+)$/m.exec(md);
  if (title?.[1]) h.title = title[1].trim();
  const head = md.split(/\r?\n/).slice(0, 40);
  for (const line of head) {
    const row = /^\|\s*\*\*(.+?)\*\*\s*\|\s*(.*?)\s*\|\s*$/.exec(line);
    if (!row) continue;
    const key = (row[1] ?? '').trim();
    const value = stripMd(row[2] ?? '');
    if (key === 'Owner') h.owner = value;
    else if (key === 'Status') h.status = value;
    else if (REVIEWED_KEYS.includes(key)) { h.reviewed = value; h.reviewedKey = key; }
  }
  // Decision records: **Status:** Accepted by ... · **Date:** 2026-11-27
  const status = /\*\*Status:\*\*\s*([^·\n]+)/.exec(md);
  if (!h.status && status?.[1]) h.status = stripMd(status[1]).trim();
  const date = /\*\*Date:\*\*\s*(\d{4}-\d{2}-\d{2})/.exec(md);
  if (!h.reviewed && date?.[1]) { h.reviewed = date[1]; h.reviewedKey = 'Date'; }
  return h;
}

export function firstDate(text: string | undefined): string | null {
  const m = text ? /(\d{4}-\d{2}-\d{2})/.exec(text) : null;
  return m?.[1] ?? null;
}

export function stripMd(text: string): string {
  return text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '').trim();
}

export interface Table {
  header: string[];
  rows: string[][];
}

/** Every markdown table in a document. */
export function parseTables(md: string): Table[] {
  const tables: Table[] = [];
  const lines = md.split(/\r?\n/);
  for (let i = 0; i < lines.length - 1; i++) {
    const head = lines[i] ?? '';
    const sep = lines[i + 1] ?? '';
    if (!/^\s*\|.*\|\s*$/.test(head) || !/^\s*\|[\s:|-]+\|\s*$/.test(sep)) continue;
    const t: Table = { header: cells(head), rows: [] };
    let j = i + 2;
    while (j < lines.length && /^\s*\|.*\|\s*$/.test(lines[j] ?? '')) { t.rows.push(cells(lines[j] ?? '')); j++; }
    tables.push(t);
    i = j - 1;
  }
  return tables;
}

function cells(line: string): string[] {
  return line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
}

// ---- products -----------------------------------------------------------------------------------------------------

export type DecisionState = 'accepted' | 'proposed' | 'superseded' | 'other';

export interface DecisionInfo {
  number: string;
  file: string;
  title: string;
  status: string;
  state: DecisionState;
  date: string | null;
}

export function decisionState(status: string): DecisionState {
  const s = status.toLowerCase();
  if (s.startsWith('superseded')) return 'superseded';
  if (s.startsWith('accepted')) return 'accepted';
  if (s.startsWith('proposed')) return 'proposed';
  return 'other';
}

export function listDecisions(productDir: string): DecisionInfo[] {
  const dir = join(productDir, 'decisions');
  if (!isDir(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^\d{4}-.+\.md$/.test(f))
    .sort()
    .map((f) => {
      const md = readFileSync(join(dir, f), 'utf8');
      const h = parseHeader(md);
      const title = (h.title ?? f).replace(/^\d{4}:\s*/, '');
      const status = h.status ?? 'missing';
      return { number: f.slice(0, 4), file: join(dir, f), title, status, state: decisionState(status), date: firstDate(md.slice(0, 400)) };
    });
}

export interface DataRoomRow {
  area: string;
  item: string;
  state: string;
  ready: boolean;
}

const READY = /^(ready|published|done|signed|collected|complete|approved|current|live)\b/i;

export function readDataRoom(productDir: string): DataRoomRow[] {
  const file = join(productDir, 'fundraising', 'data-room.md');
  if (!existsSync(file)) return [];
  const out: DataRoomRow[] = [];
  for (const t of parseTables(readFileSync(file, 'utf8'))) {
    const lower = t.header.map((h) => h.toLowerCase());
    const si = lower.indexOf('state');
    const ii = lower.indexOf('item');
    if (si < 0 || ii < 0) continue;
    const ai = lower.indexOf('area');
    for (const r of t.rows) {
      const state = stripMd(r[si] ?? '');
      out.push({ area: stripMd(ai >= 0 ? r[ai] ?? '' : ''), item: stripMd(r[ii] ?? ''), state, ready: READY.test(state) });
    }
  }
  return out;
}

export interface StaleDoc {
  file: string;
  date: string;
  days: number;
}

export interface ProductSummary {
  slug: string;
  dir: string;
  name: string;
  stage: string;
  docs: number;
  decisions: DecisionInfo[];
  research: string[];
  models: string[];
  templates: string[];
  dataRoom: DataRoomRow[];
  stale: StaleDoc[];
  missing: { file: string; count: number }[];
}

export function listProducts(layout: BizLayout, today: Date, staleDays: number): ProductSummary[] {
  if (!isDir(layout.productsDir)) return [];
  return readdirSync(layout.productsDir)
    .filter((d) => isDir(join(layout.productsDir, d)) && !d.startsWith('.'))
    .sort()
    .map((slug) => summarizeProduct(join(layout.productsDir, slug), today, staleDays));
}

export function summarizeProduct(dir: string, today: Date, staleDays: number): ProductSummary {
  const slug = basename(dir);
  const readme = readIf(join(dir, 'README.md'));
  const name = parseHeader(readme).title ?? slug;
  const stageLine = /\*\*Stage:\*\*\s*(.+)/.exec(readme)?.[1] ?? readIf(join(dir, 'status.md')).split(/\r?\n/).find((l) => /^\*\*.+\*\*/.test(l)) ?? '';
  const stage = firstSentence(stripMd(stageLine)) || 'missing';
  const docs = walk(dir, (f) => f.endsWith('.md'));
  const stale: StaleDoc[] = [];
  const missing: { file: string; count: number }[] = [];
  for (const f of docs) {
    const md = readFileSync(f, 'utf8');
    const h = parseHeader(md);
    const date = firstDate(h.reviewed);
    if (date && !f.includes(`${join('research', '')}`) && !/[\\/]decisions[\\/]/.test(f)) {
      const days = Math.floor((today.getTime() - Date.parse(date)) / 86400000);
      if (days > staleDays) stale.push({ file: f, date, days });
    }
    const count = (md.match(/\*\*missing\*\*/gi) ?? []).length;
    if (count) missing.push({ file: f, count });
  }
  const list = (sub: string, test: (f: string) => boolean) => (isDir(join(dir, sub)) ? readdirSync(join(dir, sub)).filter(test).sort() : []);
  return {
    slug, dir, name, stage, docs: docs.length,
    decisions: listDecisions(dir),
    research: list('research', (f) => f.endsWith('.md') && f !== 'README.md'),
    models: list('finance', (f) => ['.py', '.mjs', '.js', '.ts'].includes(extname(f))),
    templates: list('templates', (f) => f.endsWith('.md')),
    dataRoom: readDataRoom(dir),
    stale, missing,
  };
}

function firstSentence(text: string): string {
  const cut = text.search(/\.\s|\.$/);
  return (cut > 0 ? text.slice(0, cut + 1) : text).slice(0, 160);
}

// ---- checks -------------------------------------------------------------------------------------------------------

export interface Finding {
  file: string;
  rule: string;
  severity: 'error' | 'warn' | 'info';
  message: string;
}

const UPPERCASE_OK = new Set(['README.md', 'CONTRIBUTING.md', 'CHANGELOG.md', 'LICENSE', 'LICENSE.md', 'SECURITY.md']);
const SIGNATURE = /co-authored-by:.*(claude|anthropic|openai|copilot)|generated with \[?(claude|chatgpt)|🤖/i;

/** The repository's own writing rules, checked deterministically. */
export function lintBusiness(layout: BizLayout, today: Date, staleDays: number): Finding[] {
  const findings: Finding[] = [];
  const files = walk(layout.root, () => true);
  for (const f of files) {
    const rel = relative(layout.root, f);
    const name = basename(f);
    const isMd = f.endsWith('.md');
    if (!UPPERCASE_OK.has(name) && !/^[a-z0-9][a-z0-9._-]*$/.test(name)) {
      findings.push({ file: rel, rule: 'kebab-case', severity: 'warn', message: `file name '${name}' is not lowercase kebab-case` });
    }
    if (!isMd) continue;
    const md = readFileSync(f, 'utf8');
    if (SIGNATURE.test(md)) findings.push({ file: rel, rule: 'no-agent-signature', severity: 'error', message: 'carries an agent signature' });
    const inDecisions = /(^|[\\/])decisions[\\/]\d{4}-/.test(rel);
    const inResearch = /(^|[\\/])research[\\/]/.test(rel);
    const inTemplates = /(^|[\\/])templates[\\/]/.test(rel);
    const exempt = UPPERCASE_OK.has(name) || inTemplates || rel.startsWith('.claude') || rel.startsWith('archive');
    if (inDecisions) {
      if (!/\*\*Status:\*\*/.test(md)) findings.push({ file: rel, rule: 'decision-status', severity: 'error', message: 'decision record has no **Status:** line' });
    } else if (!exempt) {
      const h = parseHeader(md);
      const lacks = [!h.owner && 'Owner', !h.status && 'Status', !h.reviewed && 'Last reviewed'].filter(Boolean);
      if (lacks.length) findings.push({ file: rel, rule: 'header', severity: 'warn', message: `header table lacks ${lacks.join(', ')}` });
      const date = firstDate(h.reviewed);
      if (date && !inResearch) {
        const days = Math.floor((today.getTime() - Date.parse(date)) / 86400000);
        if (days > staleDays) findings.push({ file: rel, rule: 'stale', severity: 'info', message: `${h.reviewedKey ?? 'reviewed'} ${date}, ${days} days ago` });
      }
    }
    if (inResearch && name !== 'README.md' && !/^\d{4}-\d{2}-\d{2}-/.test(name)) {
      findings.push({ file: rel, rule: 'research-dated', severity: 'warn', message: 'research files are named YYYY-MM-DD-title.md' });
    }
    if (/^##\s+Related Documents\s*$/im.test(md)) findings.push({ file: rel, rule: 'no-boilerplate', severity: 'info', message: 'has a "Related Documents" section' });
    const words = md.split(/\s+/).filter(Boolean).length;
    if (words > 1500 && !UPPERCASE_OK.has(name)) findings.push({ file: rel, rule: 'length', severity: 'info', message: `${words} words (aim for under about 1,500)` });
    for (const link of md.matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
      const target = link[1] ?? '';
      if (/^[a-z]+:/i.test(target) || target.startsWith('mailto:')) continue;
      if (!existsSync(resolve(dirname(f), decodeURIComponent(target)))) {
        findings.push({ file: rel, rule: 'broken-link', severity: 'error', message: `link target '${target}' does not exist` });
      }
    }
  }
  if (isDir(layout.productsDir)) {
    for (const slug of readdirSync(layout.productsDir)) {
      const pdir = join(layout.productsDir, slug);
      if (!isDir(pdir)) continue;
      const index = readIf(join(pdir, 'decisions', 'README.md'));
      for (const d of listDecisions(pdir)) {
        if (!index.includes(basename(d.file))) {
          findings.push({ file: relative(layout.root, d.file), rule: 'decision-index', severity: 'warn', message: 'decision is not listed in decisions/README.md' });
        }
      }
    }
  }
  return findings;
}

// ---- creating -----------------------------------------------------------------------------------------------------

export function kebab(text: string): string {
  return text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'untitled';
}

export function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function productDir(layout: BizLayout, slug: string): string {
  const dir = join(layout.productsDir, slug);
  if (!isDir(dir)) throw new Error(`no product '${slug}' in ${layout.productsDir}`);
  return dir;
}

/** The minimum a product folder needs: README.md, status.md and decisions/README.md, with honest content. */
export function scaffoldProduct(layout: BizLayout, slug: string, opts: { name?: string; owner?: string; today: Date }): string[] {
  if (slug !== kebab(slug)) throw new Error(`product slug '${slug}' must be lowercase kebab-case (try '${kebab(slug)}')`);
  const dir = join(layout.productsDir, slug);
  if (existsSync(dir)) throw new Error(`${dir} already exists`);
  const name = opts.name ?? slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  const owner = opts.owner ?? '**missing**';
  const date = isoDate(opts.today);
  const files: Record<string, string> = {
    'README.md': `# ${name}\n\n**What it is:** **missing**\n\n**Stage:** idea; nothing built and nothing validated ([status](status.md)).\n\n## Read in this order\n\n| Question | Document |\n| --- | --- |\n| Where does it actually stand? | [status.md](status.md) |\n| What have we decided, and why? | [decisions/](decisions/README.md) |\n`,
    'status.md': `# ${name}: Status\n\n| | |\n| --- | --- |\n| **Owner** | ${owner} |\n| **Status** | Current |\n| **Last reviewed** | ${date} |\n\n**Nothing is built and nothing is validated.**\n\n## What exists\n\nNothing yet.\n\n## Owner decisions\n\nNone recorded ([decisions](decisions/README.md)).\n`,
    'decisions/README.md': `# ${name}: Decisions\n\nBusiness and strategy decisions, one file each, numbered \`NNNN-short-title.md\`. Each record gives the context, the decision, the alternatives rejected, the consequences, and a status of **Proposed**, **Accepted** or **Superseded by NNNN**. An accepted decision is never rewritten; a new record supersedes it.\n\n| # | Decision | Status | Date |\n| --- | --- | --- | --- |\n`,
  };
  const created: string[] = [];
  for (const [rel, text] of Object.entries(files)) {
    const f = join(dir, rel);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, text);
    created.push(f);
  }
  const index = join(layout.productsDir, 'README.md');
  if (existsSync(index)) {
    const added = appendTableRow(readFileSync(index, 'utf8'), `| [${name}](${slug}/README.md) | **missing** | Idea | ${opts.owner ?? '**missing**'} |`);
    if (added) { writeFileSync(index, added); created.push(index); }
  }
  return created;
}

/** A numbered decision record with **missing** sections, listed in the product's decision index. */
export function newDecision(layout: BizLayout, slug: string, title: string, today: Date): { file: string; number: string } {
  const pdir = productDir(layout, slug);
  const ddir = join(pdir, 'decisions');
  mkdirSync(ddir, { recursive: true });
  const last = listDecisions(pdir).map((d) => Number(d.number)).reduce((a, b) => Math.max(a, b), 0);
  const number = String(last + 1).padStart(4, '0');
  const file = join(ddir, `${number}-${kebab(title)}.md`);
  const date = isoDate(today);
  writeFileSync(file, `# ${number}: ${title}\n\n**Status:** Proposed · **Date:** ${date}\n\n## Context\n\n**missing**\n\n## Decision\n\n**missing**\n\n## Alternatives rejected\n\n**missing**\n\n## Consequences\n\n**missing**\n`);
  const indexFile = join(ddir, 'README.md');
  const index = existsSync(indexFile) ? readFileSync(indexFile, 'utf8') : `# Decisions\n\n| # | Decision | Status | Date |\n| --- | --- | --- | --- |\n`;
  const updated = appendTableRow(index, `| [${number}](${basename(file)}) | ${title} | Proposed | ${date} |`, '| #');
  writeFileSync(indexFile, updated ?? index);
  return { file, number };
}

/** A dated research record. Research files are not edited later; a newer dated file supersedes them. */
export function newResearch(layout: BizLayout, slug: string, title: string, today: Date, owner?: string): string {
  const pdir = productDir(layout, slug);
  const rdir = join(pdir, 'research');
  mkdirSync(rdir, { recursive: true });
  const date = isoDate(today);
  const file = join(rdir, `${date}-${kebab(title)}.md`);
  if (existsSync(file)) throw new Error(`${file} already exists`);
  writeFileSync(file, `# ${title}\n\n| | |\n| --- | --- |\n| **Owner** | ${owner ?? '**missing**'} |\n| **Status** | Draft |\n| **Researched** | ${date} |\n| **Sources** | **missing** |\n\n## Question\n\n**missing**\n\n## Findings\n\nEach finding names its source (a link and a retrieval date) and is labeled **[S]** sourced, **[A]** assumption or **[D]** derived.\n\n**missing**\n`);
  return file;
}

export interface Filled {
  text: string;
  missing: string[];
}

/** Fills `{{Key}}` placeholders in a template (outreach emails, pilot plans). Unfilled ones are reported, never guessed. */
export function fillTemplate(template: string, values: Record<string, string>): Filled {
  const missing = new Set<string>();
  const text = template.replace(/\{\{([^}]+)\}\}/g, (whole, key: string) => {
    const k = key.trim();
    if (k in values) return values[k] as string;
    missing.add(k);
    return whole;
  });
  return { text, missing: [...missing] };
}

/** Appends a row to the last markdown table (optionally the one whose header starts with `headerStart`). */
export function appendTableRow(md: string, row: string, headerStart?: string): string | null {
  const lines = md.split('\n');
  let lastRow = -1;
  let inTable = false;
  let matching = headerStart === undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const isRow = /^\s*\|.*\|\s*$/.test(line);
    if (isRow && !inTable) {
      inTable = true;
      matching = headerStart === undefined || line.trim().startsWith(headerStart);
    }
    if (!isRow) inTable = false;
    if (isRow && matching) lastRow = i;
  }
  if (lastRow < 0) return null;
  lines.splice(lastRow + 1, 0, row);
  return lines.join('\n');
}

// ---- files --------------------------------------------------------------------------------------------------------

const WALK_SKIP = new Set(['.git', 'node_modules', '.vscode', '.idea']);

export function walk(dir: string, keep: (f: string) => boolean): string[] {
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const n of names.sort()) {
    if (WALK_SKIP.has(n)) continue;
    const p = join(dir, n);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) out.push(...walk(p, keep));
    else if (keep(p)) out.push(p);
  }
  return out;
}

function readIf(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
