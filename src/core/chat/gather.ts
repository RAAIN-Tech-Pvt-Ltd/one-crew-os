/**
 * What a question may be answered from, decided for the person who asks before any model sees it. Passages come from the
 * search index of the repositories that person's teams grant (`scopeFor`, ADR 0008); the company's records are read
 * here and each is included only when that person could open it: their own entry, the directory everyone sees, the
 * decisions they proposed or may answer, the work map of a repository they may read, and the reports of their scopes.
 * The model gets this text and nothing else, so what is not gathered cannot be told.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aboutPerson } from '../company/about.ts';
import { authorityFor, effective, list } from '../company/decisions.ts';
import { employees, hasRegistry, verified, type Resolved } from '../company/people.ts';
import { tree } from '../company/scopes.ts';
import { reachOf, viewFor } from '../hub/view.ts';
import { build, chunk, query, search, withhold } from '../knowledge/index.ts';
import { originRepo, scopeFor, type Corpus } from '../knowledge/scope.ts';
import { briefings } from '../roles/service.ts';
import { storeFor } from '../work/brief.ts';
import { openItems } from '../work/store.ts';

export interface Evidence { ref: string; text: string }
export interface Gathered {
  /** The employee it was limited for; absent on a computer with no employee registry. */
  who?: string;
  evidence: Evidence[];
  /** What could not be read, worded for the person. */
  notes: string[];
  /** How many of the first entries are passages of documents and code, ahead of the records. */
  passages: number;
}
export interface GatherOptions {
  home: string;
  now?: number;
  /** Copies of the company's other repositories, on a company server. Each is searched only for people granted it. */
  repos?: readonly Corpus[];
  /** Where a hub keeps workspace reports. */
  reports?: string;
}

const PASSAGES = 8;
const LONGEST = 2_400;
/** All the evidence together, so a question costs the same however large the company is. */
const MOST = 48_000;

const seesAll = (p: Resolved | undefined): boolean => !p || p.authority === 'company_owner' || p.authority === 'system_administrator';

/** The whole passage a search result points at; its short extract when the file has changed since. */
function passage(root: string, path: string, line: number, extract: string): string {
  const file = join(root, path);
  if (!existsSync(file)) return extract;
  const found = chunk(path, readFileSync(file, 'utf8')).find((c) => c.line === line);
  return found ? withhold(found.body).text.slice(0, LONGEST) : extract;
}

/** Records that share a word with the question first; with none in common, only the summary line is kept. */
function matching(question: string, rows: string[], most: number): string[] {
  const words = query(question).split(' OR ').map((w) => w.replaceAll('"', '')).filter(Boolean);
  const score = (row: string): number => { const t = row.toLowerCase(); return words.filter((w) => t.includes(w)).length; };
  return rows.map((row, i) => ({ row, i, s: score(row) })).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, most).map((x) => x.row);
}

export function gather(root: string, who: string | undefined, question: string, o: GatherOptions): Gathered {
  const now = o.now ?? Date.now();
  const person = hasRegistry(root) ? verified(root, who)! : undefined;
  const all = seesAll(person);
  const evidence: Evidence[] = [];
  const notes: string[] = [];
  const add = (ref: string, rows: string[]): void => { if (rows.length) evidence.push({ ref, text: withhold(rows.join('\n')).text }); };

  const corpora: Corpus[] = [];
  try { corpora.push(...scopeFor(root, person?.employee.id, { home: o.home, now: new Date(now) }).corpora); } catch (e) { notes.push((e as Error).message.replace(/^refused: /, '')); }
  const mine = new Set(Object.keys(person?.access ?? {}).map((r) => r.toLowerCase()));
  for (const c of o.repos ?? []) if ((!person || (c.repo && mine.has(c.repo.toLowerCase()))) && !corpora.some((x) => x.root === c.root || (c.repo && x.repo?.toLowerCase() === c.repo.toLowerCase()))) corpora.push(c);
  const hits = corpora.flatMap((c) => {
    try { build(c.root, { home: o.home }); return search(c.root, question, { home: o.home, limit: PASSAGES }).map((h) => ({ ...h, c })); }
    catch (e) { notes.push(`${c.label} could not be read: ${(e as Error).message.split('\n')[0]}`); return []; }
  }).sort((a, b) => a.score - b.score).slice(0, PASSAGES);

  if (person) {
    add('your record', aboutPerson(root, person));
  }
  const reach = person ? reachOf(tree(root), person) : 'all';
  const people = employees(root).filter((e) => e.status === 'active');
  // The directory is what colleagues know of each other; authority is told only to those who manage it. Never an email address.
  add('employee directory', matching(question, people.map((e) => `${e.id}: ${e.position}, ${e.department}${e.manager ? `, reports to ${e.manager}` : ''}${all || person?.authority === 'auditor' || (reach !== 'all' && reach.has(`department:${e.department}`)) ? `, authority ${e.authority}` : ''}`), 40));
  const t = tree(root);
  add('company structure', [...t.departments.map((u) => ['department', u] as const), ...t.products.map((u) => ['product', u] as const), ...t.projects.map((u) => ['project', u] as const)]
    .filter(([kind, u]) => reach === 'all' || kind !== 'project' || reach.has(`project:${u.id}`))
    .map(([kind, u]) => `${kind} ${u.id}: ${u.name}${u.parent ? `, part of ${u.parent}` : ''}${u.lead ? `, led by ${u.lead}` : ''}${u.repos?.length ? `, repositories ${u.repos.join(', ')}` : ''}`));
  add('decision register', matching(question, list(root).filter((d) => all || person!.authority === 'auditor' || d.proposedBy === person!.employee.id || (authorityFor(root, d.action) ?? []).includes(person!.authority))
    .map((d) => `${d.id} (${d.action}, ${effective(root, d)}): ${d.title}. Proposed by ${d.proposedBy} ${d.proposedAt.slice(0, 10)}${d.approval ? `; approved by ${d.approval.by}: ${d.approval.reason}` : ''}${d.rejection ? `; rejected by ${d.rejection.by}: ${d.rejection.reason}` : ''}`), 25));
  const here = originRepo(root);
  if (all || (here && mine.has(here.toLowerCase()))) {
    try { add('work map', matching(question, openItems(storeFor(root, null).load()).map((i) => `${i.id} [${i.status}, P${i.priority}]: ${i.title}${i.due ? `, due ${i.due}` : ''}`), 30)); } catch { /* no work map here */ }
  }
  // Briefings gather findings from every scope, so they are for those who see every scope.
  if (all) add('briefings', briefings({ root, home: o.home }, 5).map((b) => `${b.title}: ${(b.text ?? []).join(" ")}`.slice(0, 1_500)));
  if (o.reports && person) {
    const v = viewFor(root, o.reports, person.employee.id, now);
    add('workspace reports', v.records.map((p) => `${p.scope}, ${p.report.workspace} (${p.report.repo ?? 'no repository'}) sent ${p.report.at}${p.stale ? ', stale' : ''}: projects ${p.report.projects.map((x) => x.name).join(', ') || 'none'}; ${p.report.runs.total} agent runs, ${p.report.runs.groups.failed} failed, ${p.report.runs.groups.active} active; last check ${p.report.check ? (p.report.check.ok ? 'passed' : `failed ${p.report.check.failed}`) : 'not reported'}`));
  }
  // The passages go first in the limit: they hold the written answer, and the records are short.
  const passages = hits.map((h) => ({ ref: `${corpora.length > 1 ? `${h.c.label}: ` : ''}${h.path}:${h.line}`, text: `${h.title}\n${passage(h.c.root, h.path, h.line, h.snippet)}` }));
  return { ...(person ? { who: person.employee.id } : {}), evidence: fit([...passages, ...evidence]), notes, passages: passages.length };
}

/** As much as one question may carry, in the order given. */
export function fit(all: readonly Evidence[]): Evidence[] {
  let left = MOST;
  const kept: Evidence[] = [];
  for (const e of all) { if (left <= 0) break; kept.push({ ref: e.ref, text: e.text.slice(0, left) }); left -= e.text.length; }
  return kept;
}
