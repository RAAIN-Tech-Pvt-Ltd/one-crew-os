/**
 * What a question may be answered from, decided for the person who asks before any model sees it. Passages come from the
 * search index of the repositories that person's teams grant (`scopeFor`); the company's records are read
 * here and each is included only when that person could open it: their own entry, the directory everyone sees, the
 * decisions they proposed or may answer, the work map of a repository they may read, and the reports of their scopes.
 * The model gets this text and nothing else, so what is not gathered cannot be told.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aboutPerson } from '../company/about.ts';
import { authorityFor, effective, list } from '../company/decisions.ts';
import { departmentName } from '../company/departments.ts';
import { employees, hasRegistry, verified, type Resolved } from '../company/people.ts';
import { tree } from '../company/scopes.ts';
import { reachOf, viewFor } from '../hub/view.ts';
import { build, chunk, query, search, sources, withhold } from '../knowledge/index.ts';
import { originRepo, scopeFor, type Corpus } from '../knowledge/scope.ts';
import { briefings } from '../roles/service.ts';
import { storeFor } from '../work/brief.ts';
import { openItems } from '../work/store.ts';

export interface Evidence { ref: string; text: string; /** Where a person opens it. */ url?: string }
export interface Gathered {
  /** The employee it was limited for; absent on a computer with no employee registry. */
  who?: string;
  evidence: Evidence[];
  /** What could not be read, worded for the person. */
  notes: string[];
  /** How many of the first entries are passages of documents and code, ahead of the records. */
  passages: number;
  /** The repositories on GitHub this person may read, for their issues. */
  github: string[];
  login?: string;
  all: boolean;
  /** How many repositories were searched. */
  searched: number;
}
export interface GatherOptions {
  home: string;
  now?: number;
  /** Copies of the company's other repositories, on a company server. Each is searched only for people granted it. */
  repos?: readonly Corpus[];
  /** On a company server: its own repository holds the company's documents, opened one by one by the company's rules. */
  server?: boolean;
  /** Where a hub keeps workspace reports. */
  reports?: string;
}

const PASSAGES = 12;
const LONGEST = 2_400;
/** All the evidence together, so a question costs the same however large the company is. */
const MOST = 100_000;
/** How long an index counts as fresh: asking again soon must not wait for git in every repository. */
const FRESH_MS = 60_000;
const builtAt = new Map<string, number>();
function refresh(root: string, home: string): void {
  const key = `${home}\n${root}`, at = builtAt.get(key) ?? 0;
  if (Date.now() - at < FRESH_MS) return;
  build(root, { home });
  builtAt.set(key, Date.now());
}

/** Whether GitHub has this commit, so a link to it opens: a commit made here and not pushed is known to this computer alone. */
const pushed = new Map<string, boolean>();
function onGitHub(root: string, commit: string): boolean {
  if (!/^[0-9a-f]{7,40}$/.test(commit)) return false;
  const key = `${root}\n${commit}`, known = pushed.get(key);
  if (known) return true;
  const r = spawnSync('git', ['-C', root, 'branch', '-r', '--contains', commit], { encoding: 'utf8', windowsHide: true, timeout: 5_000 });
  const yes = r.status === 0 && r.stdout.trim() !== '';
  if (yes) pushed.set(key, true);
  return yes;
}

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

const granted = (person: Resolved | undefined): Set<string> => new Set(Object.keys(person?.access ?? {}).map((r) => r.toLowerCase()));
/** The repositories this person may search here. */
function corporaOf(root: string, person: Resolved | undefined, o: GatherOptions, notes: string[]): Corpus[] {
  const corpora: Corpus[] = [];
  try { corpora.push(...scopeFor(root, person?.employee.id, { home: o.home, now: new Date(o.now ?? Date.now()), ...(o.server ? { server: true } : {}) }).corpora); } catch (e) { notes.push((e as Error).message.replace(/^refused: /, '')); }
  const mine = granted(person), own = o.server ? originRepo(root)?.toLowerCase() : undefined;
  // A copy of the company's own repository goes by its rules, never by GitHub's grants.
  for (const c of o.repos ?? []) if ((!own || c.repo?.toLowerCase() !== own) && ((!person || (c.repo && mine.has(c.repo.toLowerCase()))) && !corpora.some((x) => x.root === c.root || (c.repo && x.repo?.toLowerCase() === c.repo.toLowerCase())))) corpora.push(c);
  return corpora;
}
const labelled = (many: boolean, c: Corpus, path: string, line: number): string => `${many ? `${c.label}: ` : ''}${path}:${line}`;

/** The words at a place named `path:line`, as they are now; nothing when it is gone or this person may not read it. */
export function readAgain(root: string, who: string | undefined, ref: string, o: GatherOptions): string | undefined {
  const person = hasRegistry(root) ? verified(root, who)! : undefined, [, name, line] = /^(.+):(\d+)$/.exec(ref) ?? [];
  if (!name) return undefined;
  for (const c of corporaOf(root, person, o, [])) {
    const path = name.startsWith(`${c.label}: `) ? name.slice(c.label.length + 2) : name;
    // Only what the index may hold is read, so a file left out of the search is not opened this way either.
    if (!sources(c.root).includes(path) || c.may?.(path) === false) continue;
    const text = passage(c.root, path, Number(line), '') || withhold(readFileSync(join(c.root, path), 'utf8').split('\n').slice(Number(line) - 1).join('\n')).text;
    return text.slice(0, 20_000);
  }
  return undefined;
}

export function gather(root: string, who: string | undefined, question: string, o: GatherOptions): Gathered {
  const now = o.now ?? Date.now();
  const person = hasRegistry(root) ? verified(root, who)! : undefined;
  const all = seesAll(person);
  const evidence: Evidence[] = [];
  const notes: string[] = [];
  const add = (ref: string, rows: string[], url?: string): void => { if (rows.length) evidence.push({ ref, ...(url ? { url } : {}), text: withhold(rows.join('\n')).text }); };

  const corpora = corporaOf(root, person, o, notes), mine = granted(person);
  const hits = corpora.flatMap((c) => {
    try { refresh(c.root, o.home); return search(c.root, question, { home: o.home, limit: PASSAGES, ...(c.may ? { may: c.may } : {}) }).map((h) => ({ ...h, c })); }
    catch (e) { notes.push(`${c.label} could not be read: ${(e as Error).message.split('\n')[0]}`); return []; }
  }).sort((a, b) => a.score - b.score).slice(0, PASSAGES);

  if (person) {
    add('your record', aboutPerson(root, person), '/people');
  }
  const reach = person ? reachOf(tree(root), person) : 'all';
  const people = employees(root).filter((e) => e.status === 'active');
  // The directory is what colleagues know of each other; authority is told only to those who manage it. Never an email address.
  add('employee directory', matching(question, people.map((e) => `${e.id}: ${e.position}, ${departmentName(root, e.department)}${e.manager ? `, reports to ${e.manager}` : ''}${all || person?.authority === 'auditor' || (reach !== 'all' && reach.has(`department:${e.department}`)) ? `, authority ${e.authority}` : ''}`), 40), '/people');
  const t = tree(root);
  add('company structure', [...t.departments.map((u) => ['department', u] as const), ...t.products.map((u) => ['product', u] as const), ...t.projects.map((u) => ['project', u] as const)]
    .filter(([kind, u]) => reach === 'all' || kind !== 'project' || reach.has(`project:${u.id}`))
    .map(([kind, u]) => `${kind} ${u.id}: ${u.name}${u.parent ? `, part of ${u.parent}` : ''}${u.lead ? `, led by ${u.lead}` : ''}${u.repos?.length ? `, repositories ${u.repos.join(', ')}` : ''}`), '/people');
  add('decision register', matching(question, list(root).filter((d) => all || person!.authority === 'auditor' || d.proposedBy === person!.employee.id || (authorityFor(root, d.action) ?? []).includes(person!.authority))
    .map((d) => `${d.id} (${d.action}, ${effective(root, d)}): ${d.title}. Proposed by ${d.proposedBy} ${d.proposedAt.slice(0, 10)}${d.approval ? `; approved by ${d.approval.by}: ${d.approval.reason}` : ''}${d.rejection ? `; rejected by ${d.rejection.by}: ${d.rejection.reason}` : ''}`), 25), '/decisions');
  const here = originRepo(root);
  if (all || (here && mine.has(here.toLowerCase()))) {
    try { add('work map', matching(question, openItems(storeFor(root, null).load()).map((i) => `${i.id} [${i.status}, P${i.priority}]: ${i.title}${i.due ? `, due ${i.due}` : ''}`), 30), '/work'); } catch { /* no work map here */ }
  }
  // Briefings gather findings from every scope, so they are for those who see every scope.
  if (all) add('briefings', briefings({ root, home: o.home }, 5).map((b) => `${b.title}: ${(b.text ?? []).join(" ")}`.slice(0, 1_500)), '/briefings');
  if (o.reports && person) {
    const v = viewFor(root, o.reports, person.employee.id, now);
    add('workspace reports', v.records.map((p) => `${p.scope}, ${p.report.workspace} (${p.report.repo ?? 'no repository'}) sent ${p.report.at}${p.stale ? ', stale' : ''}: projects ${p.report.projects.map((x) => x.name).join(', ') || 'none'}; ${p.report.runs.total} agent runs, ${p.report.runs.groups.failed} failed, ${p.report.runs.groups.active} active; last check ${p.report.check ? (p.report.check.ok ? 'passed' : `failed ${p.report.check.failed}`) : 'not reported'}`), '/projects');
  }
  // The passages go first in the limit: they hold the written answer, and the records are short.
  const passages = hits.map((h) => ({ ref: labelled(corpora.length > 1, h.c, h.path, h.line), ...(h.c.may && o.server ? { url: `/documents?path=${encodeURIComponent(h.path)}` } : h.c.repo && onGitHub(h.c.root, h.commit) ? { url: `https://github.com/${h.c.repo}/blob/${h.commit}/${h.path.split('/').map(encodeURIComponent).join('/')}${h.path.endsWith('.md') ? '?plain=1' : ''}#L${h.line}` } : {}), text: `${h.title}\n${passage(h.c.root, h.path, h.line, h.snippet)}` }));
  const theirs = [...new Map([...corpora.flatMap((c) => c.repo ?? []), ...Object.keys(person?.access ?? {})].map((r) => [r.toLowerCase(), r])).entries()].flatMap(([k, r]) => (!person || mine.has(k) ? [r] : []));
  return { ...(person ? { who: person.employee.id, ...(person.employee.login ? { login: person.employee.login } : {}) } : {}), github: theirs, all, evidence: fit([...passages, ...evidence]), notes, passages: passages.length, searched: corpora.length };
}

/** As much as one question may carry, in the order given. */
export function fit(all: readonly Evidence[]): Evidence[] {
  let left = MOST;
  const kept: Evidence[] = [];
  for (const e of all) { if (left <= 0) break; kept.push({ ...e, text: e.text.slice(0, left) }); left -= e.text.length; }
  return kept;
}
