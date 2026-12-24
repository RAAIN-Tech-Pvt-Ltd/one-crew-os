/**
 * The facts a post may use: passages of the company's own documents, the newest release notes and finished work. They
 * are read as the plan's owner, so a post never draws on a document its owner may not open, and anything that looks like
 * a credential is taken out before a model sees it. Sensitive work items are left out: their work does not leave here.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { list as decisions, effective } from '../company/decisions.ts';
import { hasRegistry } from '../company/people.ts';
import { build, chunk, search, withhold } from '../knowledge/index.ts';
import { scopeFor } from '../knowledge/scope.ts';
import { findStandardsRoot } from '../standards/checks.ts';
import { loadOptions } from '../standards/options.ts';
import { storeFor } from '../work/brief.ts';
import { socialSettings } from './settings.ts';
import type { Plan, Used } from './types.ts';

export interface Fact extends Used { text: string }
/** Folders a search leaves out: the work map, plans and records are for the team. A plan may still name one of their files. */
const INTERNAL = /^\.(?!docs\/)[^/]+\//;
const MAX_PASSAGE = 2_000, MAX_DOCUMENT = 6_000, HITS = 6;

const passage = (root: string, path: string, line: number): string => {
  const cut = chunk(path, readFileSync(join(root, path), 'utf8'));
  return (cut.find((c) => c.line === line) ?? cut[0])?.body ?? '';
};

/** The newest section of the changelog that says something, without its heading's own history. */
function releaseNotes(root: string): Fact | undefined {
  const file = ['CHANGELOG.md', 'changelog.md', 'docs/CHANGELOG.md'].find((f) => existsSync(join(root, f)));
  if (!file) return undefined;
  const cut = chunk(file, readFileSync(join(root, file), 'utf8')).find((c) => c.title.includes(' > ') || /\d+\.\d+/.test(c.title));
  if (!cut || /unreleased/i.test(cut.title)) return undefined;
  return { ref: `${file}:${cut.line}`, title: cut.title, text: cut.body.slice(0, MAX_DOCUMENT) };
}

/** What the plan names, in its order. `since` is when its last post was made, for the finished work. */
export function factsFor(root: string, plan: Plan, o: { home?: string; now: number; since?: number }): { facts: Fact[]; missing: string[] } {
  const scope = scopeFor(root, hasRegistry(root) ? plan.owner : undefined, { ...(o.home ? { home: o.home } : {}), now: new Date(o.now) });
  const facts: Fact[] = [], missing: string[] = [];
  const mine = scope.corpora.some((c) => c.root === root);
  for (const s of plan.sources) {
    if (s.kind === 'search') {
      const hits = scope.corpora.flatMap((c) => { build(c.root, o.home ? { home: o.home } : {}); return search(c.root, s.query, { ...(o.home ? { home: o.home } : {}), limit: HITS * 3 }).filter((h) => h.kind === 'prose' && !INTERNAL.test(h.path)).map((h) => ({ h, c })); });
      hits.sort((a, b) => a.h.score - b.h.score);
      if (!hits.length) missing.push(`no document answers "${s.query}"`);
      for (const { h, c } of hits.slice(0, HITS)) facts.push({ ref: `${c.root === root ? '' : `${c.label}: `}${h.path}:${h.line}`, title: h.title, text: passage(c.root, h.path, h.line).slice(0, MAX_PASSAGE) });
    } else if (s.kind === 'document') {
      const file = join(root, s.path);
      if (!mine || !existsSync(file) || !statSync(file).isFile()) { missing.push(`${s.path} was not found`); continue; }
      facts.push({ ref: s.path, title: s.path, text: readFileSync(file, 'utf8').slice(0, MAX_DOCUMENT) });
    } else if (s.kind === 'releases') {
      const notes = mine ? releaseNotes(root) : undefined;
      if (notes) facts.push(notes); else missing.push('the changelog has no released version yet');
    } else {
      const std = findStandardsRoot(root);
      const q = storeFor(std ?? root, std ? loadOptions(std) : null).load();
      const done = Object.values(q.items).filter((i) => i.status === 'done' && !i.sensitive && (i.doneAt ?? 0) > (o.since ?? plan.createdAt - 30 * 86_400_000) && (!s.label || i.labels.includes(s.label)));
      if (!done.length) missing.push(`no work was finished${s.label ? ` with the label ${s.label}` : ''} since the last post`);
      for (const i of done.sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0)).slice(0, 10)) facts.push({ ref: i.id, title: i.title, text: i.title });
    }
  }
  const seen = new Set<string>();
  return { facts: facts.filter((f) => !seen.has(f.ref) && seen.add(f.ref)).map((f) => ({ ...f, title: withhold(f.title).text, text: withhold(f.text).text })), missing };
}

const PLANNED = /\b(planned|upcoming|unreleased|not (yet )?released|next|later|in progress|coming)\b/i;

/** The names a roadmap lists under a heading for what is not out yet: bold text, or an item of two words or more. */
export function roadmapNames(text: string): string[] {
  const out: string[] = [];
  let planned = false;
  for (const line of text.split(/\r?\n/)) {
    const h = /^#{1,6}\s+(.+)/.exec(line);
    if (h) { planned = PLANNED.test(h[1]!); continue; }
    const item = planned && /^\s*(?:[-*+]|\d+\.)\s+(\[[ xX]\]\s*)?(.+)/.exec(line);
    if (!item || /x/i.test(item[1] ?? '')) continue;
    const bold = /\*\*(.+?)\*\*/.exec(item[2]!)?.[1];
    const name = (bold ?? item[2]!.split(/[:;,.(]|\s[-–]\s/)[0]!).replace(/[*_`[\]]/g, '').replace(/[:.]$/, '').trim();
    if (name.length >= 3 && name.length <= 60 && (bold || /\s/.test(name))) out.push(name);
  }
  return out;
}

/** Everything that is not public yet: `unreleased` decisions still standing, the roadmap, and the company's own list. */
export function unreleasedNames(root: string): { name: string; where: string }[] {
  const out = decisions(root).filter((d) => d.action === 'unreleased' && ['proposed', 'approved', 'stale'].includes(effective(root, d))).map((d) => ({ name: d.title, where: `decision ${d.id}` }));
  for (const dir of ['', 'docs', '.docs']) {
    const at = join(root, dir);
    if (!existsSync(at)) continue;
    for (const f of readdirSync(at).filter((x) => /^roadmap\.md$/i.test(x))) out.push(...roadmapNames(readFileSync(join(at, f), 'utf8')).map((name) => ({ name, where: dir ? `${dir}/${f}` : f })));
  }
  out.push(...socialSettings(root).unreleased.map((name) => ({ name, where: '.onecrew/social.json' })));
  return out;
}
