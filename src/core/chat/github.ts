/**
 * What GitHub holds beside the files, for a question: the issues, pull requests, project boards, releases and checks of
 * the repositories the person who asks may read, and of no other. Issues are kept per repository in the closed data
 * folder and only what changed is read again, so every issue can be counted and searched and not only a page of them.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Gh } from '../host/github-work.ts';
import { query, withhold } from '../knowledge/index.ts';
import type { Evidence } from './gather.ts';

export interface GitHubSource {
  gh: Gh;
  /** The repositories this person may read. */
  repos: string[];
  /** Their GitHub username, for "my issues". */
  login?: string;
  /** Sees every repository of the company, so also the notes on a board that belong to none. */
  all?: boolean;
}
export interface GitHubFound { evidence: Evidence[]; /** The first entries are issues and pull requests in full, the rest lists and counts. */ full: number; notes: string[]; items: number }

interface Item { n: number; pr: boolean; title: string; open: boolean; merged?: boolean; draft?: boolean; by: string; labels: string[]; to: string[]; milestone?: string; type?: string; at: string; made: string; ended?: string; body: string }
interface Kept { version: 1; whole: number; seen: string; items: Item[] }
type Row = Record<string, any>;

const FRESH_MS = 60_000, WHOLE_MS = 24 * 3_600_000, BOARD_MS = 5 * 60_000, PATIENCE_MS = 25_000;
const PAGES = 50, REPOS = 60, FULL = 8, LISTS = 8, LIST_CHARS = 9_000, BODY = 4_000;
/** Words that ask about issues in general and are found in many that have nothing to do with the question. */
const COMMON = new Set('open closed close issue issues pull request requests pr prs github board boards project projects repository repositories repo repos status now most matter matters important list show tell many much who whom whose has have had them they their all any every each which what when where why how latest recent recently today week month work working done doing next still about give need needs should'.split(' '));
const text = (v: unknown, n = 300): string => String(v ?? '').replace(/\r/g, '').slice(0, n);
const line = (v: unknown, n = 200): string => text(v, n).replace(/\s+/g, ' ').trim();

const itemOf = (x: Row): Item => ({
  n: Number(x.number), pr: x.pull_request !== undefined && x.pull_request !== null, title: withhold(line(x.title, 300)).text, open: x.state === 'open', ...(x.pull_request?.merged_at ? { merged: true } : {}), ...(x.draft === true ? { draft: true } : {}),
  by: line(x.user?.login, 60), labels: (Array.isArray(x.labels) ? x.labels : []).map((l: Row) => line(l?.name ?? l, 60)).slice(0, 12), to: (Array.isArray(x.assignees) ? x.assignees : []).map((a: Row) => line(a?.login, 60)).slice(0, 8),
  ...(x.milestone?.title ? { milestone: line(x.milestone.title, 80) } : {}), ...(x.type?.name ? { type: line(x.type.name, 40) } : {}), at: text(x.updated_at, 20), made: text(x.created_at, 20), ...(x.closed_at ? { ended: text(x.closed_at, 20) } : {}), body: withhold(text(x.body, BODY)).text,
});

interface State { kept: Kept; at: number; reading?: Promise<void>; problem?: string }
const states = new Map<string, State>();
const fileOf = (home: string, repo: string): string => join(home, 'chat', 'github', `${repo.toLowerCase().replace('/', '__').replace(/[^\w.-]/g, '_')}.json`);

function load(file: string): Kept {
  try { const k = JSON.parse(readFileSync(file, 'utf8')) as Kept; if (k.version === 1 && Array.isArray(k.items)) return k; } catch { /* none yet */ }
  return { version: 1, whole: 0, seen: '', items: [] };
}

/** Reads what changed in a repository's issues, or all of them once a day, because GitHub does not say what was moved away. */
async function refresh(s: State, file: string, gh: Gh, repo: string, now: number): Promise<void> {
  const whole = !s.kept.seen || now - s.kept.whole > WHOLE_MS, by = new Map(whole ? [] : s.kept.items.map((i) => [i.n, i])), begun = new Date(now - 60_000).toISOString();
  // Oldest first, so an issue that changes meanwhile moves to a page still to come and none is missed.
  const get = async (page: number): Promise<Row[]> => { const r = await gh('GET', `repos/${repo}/issues?state=all&sort=updated&direction=asc&per_page=100&page=${page}${whole ? '' : `&since=${encodeURIComponent(s.kept.seen)}`}`); return Array.isArray(r) ? r : []; };
  for (let page = 1, many = 1; page <= PAGES; page += many, many = 5) {
    const got = await Promise.all(Array.from({ length: many }, (_, k) => get(page + k)));
    for (const r of got.flat()) { const i = itemOf(r); by.set(i.n, i); }
    // The first reading of a large repository is usable before it ends.
    if (!s.kept.seen) s.kept.items = [...by.values()];
    if (got.at(-1)!.length < 100) break;
  }
  s.kept = { version: 1, whole: whole ? now : s.kept.whole, seen: begun, items: [...by.values()].sort((a, b) => b.at.localeCompare(a.at)) };
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.new`, JSON.stringify(s.kept), { mode: 0o600 });
  renameSync(`${file}.new`, file);
}

function follow(home: string, src: GitHubSource, repo: string, now: number): State {
  const file = fileOf(home, repo);
  let s = states.get(file);
  if (!s || (s.kept.seen && !existsSync(file))) states.set(file, s = { kept: load(file), at: 0 });
  if (!s.reading && now - s.at > FRESH_MS) {
    const mine = s;
    mine.reading = refresh(mine, file, src.gh, repo, now).then(() => { mine.at = now; delete mine.problem; }, (e: Error) => { mine.problem = e.message.split('\n')[0]!.slice(0, 200); }).finally(() => { delete mine.reading; });
  }
  return s;
}

interface Board { title: string; url: string; /** By `owner/repo#n` in lower case. */ on: Map<string, string>; notes: string[] }
const boards = new Map<string, { at: number; value: Promise<Board[]> }>();
const VALUES = 'fieldValues(first:15){nodes{... on ProjectV2ItemFieldSingleSelectValue{v:name field{... on ProjectV2FieldCommon{name}}} ... on ProjectV2ItemFieldIterationValue{v:title field{... on ProjectV2FieldCommon{name}}} ... on ProjectV2ItemFieldDateValue{v:date field{... on ProjectV2FieldCommon{name}}} ... on ProjectV2ItemFieldNumberValue{w:number field{... on ProjectV2FieldCommon{name}}}}}';
const ITEMS = `nodes{${VALUES} content{__typename ... on Issue{number repository{nameWithOwner}} ... on PullRequest{number repository{nameWithOwner}} ... on DraftIssue{title}}} pageInfo{hasNextPage endCursor}`;

async function readBoards(gh: Gh, owner: string): Promise<Board[]> {
  const ask = async (q: string): Promise<Row> => { const r = await gh('POST', 'graphql', { query: q }) as Row; if (!r.data && r.errors) throw new Error(line(r.errors[0]?.message)); return r.data ?? {}; };
  const top = `projectsV2(first:20,query:"is:open"){nodes{id title url items(first:100){${ITEMS}}}}`, name = JSON.stringify(owner);
  const found = await ask(`query{organization(login:${name}){${top}}}`).then((d) => d.organization, () => undefined) ?? (await ask(`query{user(login:${name}){${top}}}`)).user;
  return Promise.all(((found?.projectsV2?.nodes ?? []) as Row[]).filter(Boolean).map(async (p) => {
    const rows: Row[] = [...(p.items?.nodes ?? [])];
    for (let page = p.items?.pageInfo, n = 0; page?.hasNextPage && n < 20; n++) {
      const more = (await ask(`query{node(id:${JSON.stringify(p.id)}){... on ProjectV2{items(first:100,after:${JSON.stringify(page.endCursor)}){${ITEMS}}}}}`)).node?.items;
      rows.push(...(more?.nodes ?? [])); page = more?.pageInfo;
    }
    const b: Board = { title: line(p.title, 100), url: text(p.url), on: new Map(), notes: [] };
    for (const r of rows) {
      const said = ((r?.fieldValues?.nodes ?? []) as Row[]).filter((v) => v?.field?.name && (v.v ?? v.w) !== undefined).map((v) => `${line(v.field.name, 40)} ${line(v.v ?? v.w, 60)}`).join(', '), c = r?.content;
      if (c?.repository) b.on.set(`${c.repository.nameWithOwner}#${c.number}`.toLowerCase(), said); else if (c?.title) b.notes.push(`${withhold(line(c.title)).text}${said ? ` [${said}]` : ''}`);
    }
    return b;
  }));
}
function boardsOf(gh: Gh, owner: string, now: number): Promise<Board[]> {
  const key = owner.toLowerCase(), have = boards.get(key);
  if (have && now - have.at < BOARD_MS) return have.value;
  const value = readBoards(gh, owner);
  boards.set(key, { at: now, value });
  value.catch(() => boards.delete(key));
  // A large board takes a while to read, so the last reading answers when the new one is not there soon.
  return have ? Promise.race([value, new Promise<Board[]>((ok, no) => { setTimeout(() => { have.value.then(ok, no); }, 4_000).unref(); })]) : value;
}

const most = (of: string[], n = 10): string => { const c = new Map<string, number>(); for (const x of of) c.set(x, (c.get(x) ?? 0) + 1); return [...c].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} ${v}`).join(', '); };
const within = <T>(p: Promise<T>, ms: number): Promise<T | undefined> => { let t: NodeJS.Timeout | undefined; return Promise.race([p, new Promise<undefined>((ok) => { t = setTimeout(() => ok(undefined), ms); })]).finally(() => clearTimeout(t)); };

/** What the question is about, from everything on GitHub this person may read. */
export async function searchGitHub(src: GitHubSource, question: string, o: { home: string; now?: number; patience?: number }): Promise<GitHubFound> {
  const now = o.now ?? Date.now(), started = Date.now(), left = (): number => Math.max(0, (o.patience ?? PATIENCE_MS) - (Date.now() - started)), notes: string[] = [];
  const repos = src.repos.slice(0, REPOS), mine = new Set(repos.map((r) => r.toLowerCase()));
  if (!repos.length) return { evidence: [], full: 0, notes, items: 0 };
  if (src.repos.length > REPOS) notes.push(`GitHub issues: only the first ${REPOS} of ${src.repos.length} repositories were read`);
  const read = repos.map((repo) => ({ repo, s: follow(o.home, src, repo, now) }));
  const owners = [...new Set(repos.map((r) => r.split('/')[0]!))];
  const [shown] = await Promise.all([
    within(Promise.all(owners.map((w) => boardsOf(src.gh, w, now).catch((e: Error) => { notes.push(`GitHub project boards of ${w}: ${/scope|read:project/i.test(e.message) ? 'this sign-in may not read them. Allow it with: gh auth refresh -s read:project' : e.message.split('\n')[0]!.slice(0, 160)}`); return [] as Board[]; }))), left()),
    within(Promise.all(read.map((r) => r.s.reading)), left()),
  ]);
  if (!shown) notes.push('GitHub project boards did not answer in time');
  const open = (shown ?? []).flat();
  for (const r of read) if (r.s.reading) notes.push(`${r.repo}: its issues are still being read. Ask again in a minute for all of them`); else if (r.s.problem) notes.push(`${r.repo}: its issues could not be read: ${r.s.problem}`);

  const on = (repo: string, n: number): string => open.flatMap((b) => { const v = b.on.get(`${repo}#${n}`.toLowerCase()); return v === undefined ? [] : [`${b.title}${v ? `: ${v}` : ''}`]; }).join('; ');
  const all = read.flatMap(({ repo, s }) => s.kept.items.map((i) => ({ repo, i, board: on(repo, i.n) })));
  const words = [...new Set(query(question).split(' OR ').map((w) => w.replaceAll('"', '')).filter((w) => w.length > 1 && !COMMON.has(w)).map((w) => (w.length > 3 ? w.replace(/(?<!s)s$/, '') : w)))], low = question.toLowerCase();
  const hay = all.map((x) => ({ title: x.i.title.toLowerCase(), rest: `${x.i.labels.join(' ')} ${x.i.to.join(' ')} ${x.i.by} ${x.i.milestone ?? ''} ${x.i.type ?? ''} ${x.board}`.toLowerCase(), body: x.i.body.toLowerCase() }));
  const weight = new Map(words.map((w) => [w, Math.log(1 + all.length / (1 + hay.filter((h) => h.title.includes(w) || h.body.includes(w)).length))]));
  /** A number the question names, alone or with its repository. */
  const named = (repo: string, n: number): boolean => new RegExp(`(?:${repo.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:/issues/|/pull/|#)|(?:^|[^\\w/])(?:#|issue |pr |pull request ))${n}(?!\\d)`).test(low);
  const ranked = all.map((x, k) => ({ ...x, score: (named(x.repo, x.i.n) ? 100 : 0) + words.reduce((n, w) => n + weight.get(w)! * ((hay[k]!.title.includes(w) ? 3 : 0) + (hay[k]!.rest.includes(w) ? 1.5 : 0) + (hay[k]!.body.includes(w) ? 1 : 0)), 0) * (x.i.open ? 1.15 : 1) })).sort((a, b) => b.score - a.score || b.i.at.localeCompare(a.i.at));

  const state = (i: Item): string => `${i.open ? (i.draft ? 'draft' : 'open') : i.merged ? 'merged' : 'closed'} ${i.pr ? 'pull request' : i.type?.toLowerCase() ?? 'issue'}`;
  const facts = (x: { i: Item; board: string }): string => [state(x.i), x.i.labels.length && `labels ${x.i.labels.join(', ')}`, x.i.to.length ? `assigned to ${x.i.to.join(', ')}` : x.i.open && 'nobody assigned', x.i.milestone && `milestone ${x.i.milestone}`, x.board && `board ${x.board}`, x.i.ended ? `ended ${x.i.ended.slice(0, 10)}` : `updated ${x.i.at.slice(0, 10)}`].filter(Boolean).join('; ');
  const address = (x: { repo: string; i: Item }): string => `https://github.com/${x.repo}/${x.i.pr ? 'pull' : 'issues'}/${x.i.n}`;

  // Finished work is seldom what a question is about, unless it names it or nothing open fits.
  const about = ranked.filter((x) => x.score > 0), ongoing = /\b(open|left|remaining|unfinished|todo|to do|next|assigned|blocked)\b/.test(low) ? about.filter((x) => x.i.open || x.score >= 100) : about;
  const best = (ongoing.length ? ongoing : about).slice(0, FULL);
  const full = await Promise.all(best.map(async (x): Promise<Evidence> => {
    const get = (path: string): Promise<Row[]> => within(src.gh('GET', `repos/${x.repo}/${path}`).then((r) => (Array.isArray(r) ? r as Row[] : [])).catch(() => []), Math.max(3_000, Math.min(8_000, left()))).then((r) => r ?? []);
    const [talk, reviews, files] = await Promise.all([get(`issues/${x.i.n}/comments?per_page=100`), x.i.pr ? get(`pulls/${x.i.n}/reviews?per_page=50`) : [], x.i.pr ? get(`pulls/${x.i.n}/files?per_page=50`) : []]);
    return { ref: `${x.repo}#${x.i.n}: ${x.i.title}`, url: address(x), text: withhold([
      `${facts(x)}; opened by ${x.i.by} on ${x.i.made.slice(0, 10)}`, x.i.body.trim(),
      ...reviews.filter((r) => r.state !== 'PENDING').map((r) => `Review by ${line(r.user?.login, 60)}: ${line(r.state, 30).toLowerCase().replace('_', ' ')} ${line(r.body, 400)}`.trim()),
      ...(files.length ? [`Files changed: ${files.map((f) => line(f.filename, 160)).join(', ')}`] : []),
      ...(talk.length > 12 ? [`(${talk.length} comments; the last 12:)`] : []), ...talk.slice(-12).map((c) => `Comment by ${line(c.user?.login, 60)} on ${text(c.created_at, 10)}: ${text(c.body, 700)}`),
    ].filter(Boolean).join('\n')).text };
  }));

  // Counted here, from everything, so "how many" is never guessed from the few that are shown in full.
  const counts = read.filter((r) => r.s.kept.items.length).map(({ repo, s }) => {
    const is = s.kept.items.filter((i) => !i.pr), prs = s.kept.items.filter((i) => i.pr), todo = is.filter((i) => i.open);
    return `${repo}: ${todo.length} open and ${is.length - todo.length} closed issues; ${prs.filter((i) => i.open).length} open, ${prs.filter((i) => i.merged).length} merged and ${prs.filter((i) => !i.open && !i.merged).length} closed pull requests.${todo.length ? ` Open issues by label: ${most(todo.flatMap((i) => i.labels)) || 'none'}; by type: ${most(todo.flatMap((i) => i.type ?? [])) || 'none'}; by person: ${most(todo.flatMap((i) => (i.to.length ? i.to : ['nobody'])))}; by milestone: ${most(todo.map((i) => i.milestone ?? 'none'), 6)}.` : ''}`;
  });
  const evidence: Evidence[] = [...full];
  evidence.push({ ref: 'GitHub in numbers', url: `https://github.com/${owners.length === 1 ? owners[0] : ''}`, text: [`Counted ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC over every issue and pull request.${src.login ? ` The person who asks is ${src.login} on GitHub.` : ''}`, ...counts].join('\n') });
  for (const b of open) {
    const own = [...b.on].filter(([k]) => mine.has(k.slice(0, k.lastIndexOf('#'))));
    if (!own.length && !(src.all && b.notes.length)) continue;
    evidence.push({ ref: `Project board ${b.title}`, url: b.url, text: withhold([`${own.length} issues and pull requests on it that this person may read. ${most(own.flatMap(([, v]) => v.split(', ').filter((f) => /^status /i.test(f))), 12)}`, ...(src.all ? b.notes.slice(0, 40).map((n) => `Note without an issue: ${n}`) : [])].join('\n')).text });
  }
  // Every repository with something open has its list, the ones the question is about first.
  const asked = new Map<string, number>();
  for (const x of ranked) asked.set(x.repo, Math.max(asked.get(x.repo) ?? 0, x.score + (low.includes(x.repo.split('/')[1]!.toLowerCase()) ? 50 : 0)));
  for (const [repo] of [...asked].sort((a, b) => b[1] - a[1]).slice(0, LISTS)) {
    const own = ranked.filter((x) => x.repo === repo), show = [...own.filter((x) => x.i.open), ...own.filter((x) => !x.i.open).sort((a, b) => (b.i.ended ?? '').localeCompare(a.i.ended ?? '')).slice(0, 25)], rows: string[] = [];
    let size = 0;
    for (const x of show) { const row = `#${x.i.n} ${x.i.title} [${facts(x)}]`; size += row.length; if (size > LIST_CHARS) { rows.push(`(${show.length - rows.length} more are not listed)`); break; } rows.push(row); }
    if (rows.length) evidence.push({ ref: `${repo}: issues and pull requests`, url: `https://github.com/${repo}/issues`, text: `Open ones, and the 25 that ended last.\n${rows.join('\n')}` });
  }
  if (/\b(releas|version|ship|deploy|publish|build|check|workflow|pipeline|ci\b|fail|broken|test)/i.test(question)) {
    const top = [...asked].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([r]) => r), get = (path: string): Promise<Row | undefined> => within(src.gh('GET', path).then((r) => r as Row).catch(() => undefined), Math.max(3_000, Math.min(8_000, left())));
    evidence.push(...(await Promise.all((top.length ? top : repos.slice(0, 5)).map(async (repo): Promise<Evidence[]> => {
      const [rel, runs] = await Promise.all([get(`repos/${repo}/releases?per_page=8`), get(`repos/${repo}/actions/runs?per_page=15`)]);
      const out: Evidence[] = [], r = (Array.isArray(rel) ? rel as Row[] : []).filter((x) => x.draft !== true), c = (runs?.workflow_runs ?? []) as Row[];
      if (rel) out.push({ ref: `${repo}: releases`, url: `https://github.com/${repo}/releases`, text: !r.length ? 'No release is published in this repository.' : withhold(r.map((x) => `${line(x.tag_name, 80)}${x.prerelease ? ' (pre-release)' : ''}, ${text(x.published_at, 10)}: ${line(x.body, 400)}`).join('\n')).text });
      if (c.length) out.push({ ref: `${repo}: checks`, url: `https://github.com/${repo}/actions`, text: c.map((x) => `${line(x.name, 80)} on ${line(x.head_branch, 80)}: ${line(x.status === 'completed' ? x.conclusion : x.status, 30)}, ${text(x.created_at, 16)}: ${line(x.display_title, 120)}`).join('\n') });
      return out;
    }))).flat());
  }
  return { evidence, full: full.length, notes, items: all.length };
}
