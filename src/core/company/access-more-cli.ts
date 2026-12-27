/**
 * The rest of `onecrew company access`: suggestions, requests, repositories and the company Drive in a terminal. It asks
 * for the same reads and changes by the same names as the Access page, from the company's server or from the folder here.
 */
import type { AccessOf } from './access-of.ts';
import { accessOf } from './access-of.ts';
import { accessDesk, type AccessDesk, type Said } from './access-desk.ts';
import type { Resolved } from './people.ts';
import type { RepoCall } from './repo-access.ts';
import type { DriveApi } from '../drive/api.ts';
import { connect } from '../drive/cli.ts';
import { readConfig } from '../drive/layout.ts';
import { readApp } from '../host/github-app.ts';
import { ghAsync } from '../host/github-work.ts';
import { dataHome } from '../paths.ts';

export const MORE_ACCESS_HELP = `onecrew company access for <person> [--as <id>]   everything one person can open, and why
onecrew company access suggestions [<person>] [--as <id>]   what to give and what to close, for each person's role and teams
onecrew company access accept <id>...|all [--as <id>]   do those suggestions
onecrew company access hide <id> [--as <id>]   put a suggestion aside
onecrew company access requests [--as <id>]   what people ask for; yours, when you do not decide
onecrew company access ask repo|drive <name> <read|write|view|edit> --why "<reason>" [--until <date>] [--as <id>]   ask a company owner for a repository, or for a folder or file in the Drive
onecrew company access withdraw <request> [--as <id>]   take your request back
onecrew company access answer <request> yes|no [--level <level>] [--until <date>] [--said "<words>"] [--as <id>]   answer one
onecrew company access google <email> [--for <person>] [--as <id>]   which Google account you open the Drive with, when it is not your work email
onecrew company access drive [give <folder|address> <who> <view|edit> [--until <date>]|end <id>] [--as <id>]   what was given in the company Drive beside the structure
onecrew company access github [read|give <repo> <person> <read|write|maintain|admin> [--until <date>]] [--as <id>]   who reaches each repository; read asks GitHub again`;

/** The reads and changes of the Access page by name, wherever they are answered. */
export interface AccessWire { read: <T>(name: string, q?: Record<string, string>) => Promise<T>; act: (name: string, b: object) => Promise<Said> }

export interface WireDeps { home?: string; gh?: RepoCall; drive?: () => DriveApi | undefined; now?: () => number }
/** The same names, answered by the company folder here. Who may do what is checked where it is done. */
export function wireHere(root: string, p: Resolved, d: WireDeps = {}): AccessWire {
  const home = d.home ?? dataHome(), now = d.now ?? Date.now;
  const drive = d.drive ?? (() => { const a = connect(root, readConfig(root)); return a.kind === 'google' ? a : undefined; });
  const desk: AccessDesk = accessDesk({ root, home, now, gh: d.gh ?? ghAsync, app: () => readApp(home), drive: () => { const api = drive(), account = api && 'account' in api ? String(api.account) : undefined; return api && { api, ...(account ? { account } : {}) }; } });
  const sees = ['company_owner', 'system_administrator', 'auditor'].includes(p.authority);
  const reads: Record<string, (q: Record<string, string>) => unknown> = {
    'access-mine': () => desk.mine(p),
    ...(sees ? { 'access-more': () => ({ ...desk.view(), decides: p.authority === 'company_owner' }), 'access-person': (q: Record<string, string>) => accessOf(root, q.id!, { drive: drive() !== undefined, now: now() }) } : {}),
  };
  type B = Record<string, never>;
  const acts: Record<string, (b: B) => Promise<Said> | Said> = {
    'access-ask': (b) => desk.ask(p, b as never), 'access-withdraw': (b) => desk.withdraw(p, b.id!), 'drive-address': (b) => desk.address(p, b.person ?? p.employee.id, b.email!),
    ...(sees ? { 'access-read': async () => { const r = await desk.refresh(); return { said: `${r.repos.length} repositories read`, ...(r.problems.length ? { lines: r.problems } : {}) }; } } : {}),
    'access-accept': (b) => desk.accept(p, b.ids!), 'access-hide': (b) => desk.hide(p, b.id!), 'access-answer': (b) => desk.answer(p, b.id!, b.yes!, b as never),
    'drive-give': (b) => desk.driveGive(p, b as never), 'drive-end': (b) => desk.driveEnd(p, b.id!), 'repo-give': (b) => desk.repoGive(p, b as never),
  };
  const none = (): never => { throw new Error('this is for a company owner, an administrator or an auditor'); };
  return { read: async <T>(name: string, q = {}) => (reads[name] ?? none)(q) as T, act: async (name, b) => (acts[name] ?? none)(b as B) };
}

type More = ReturnType<AccessDesk['view']>;
type Mine = ReturnType<AccessDesk['mine']>;
const flag = (a: readonly string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
const plain = (a: readonly string[]): string[] => a.filter((x, i) => !x.startsWith('--') && !(i > 0 && a[i - 1]!.startsWith('--')));

/** Runs one of these; undefined when the words are none of them. */
export async function moreAccess(args: string[], w: AccessWire, out: (t: string) => void): Promise<number | undefined> {
  const [sub, a, b, c, d] = plain(args), until = flag(args, 'until'), upTo = until ? { until } : {};
  const say = (r: Said): number => { out(`${r.said.replace(/\.$/, '')}.`); for (const l of r.lines ?? []) out(`  ${l}`); return 0; };
  const usage = (): number => { out(MORE_ACCESS_HELP.split('\n').filter((l) => l.startsWith(`onecrew company access ${sub} `) || l.startsWith(`onecrew company access ${sub}`)).join('\n')); return 2; };
  const more = (): Promise<More> => w.read<More>('access-more');

  if (sub === 'for') {
    if (!a) return usage();
    const x = await w.read<AccessOf>('access-person', { id: a });
    out(`${x.id}: ${x.authority.replaceAll('_', ' ')}, ${x.department}${x.teams.length ? `, teams ${x.teams.join(', ')}` : ''}${x.status === 'active' ? '' : ` (${x.status})`}`);
    out('Repositories'); for (const r of x.repos) out(`  ${r.level.padEnd(9)} ${r.repo}  (${r.why})`); if (!x.repos.length) out('  none');
    out('Company documents'); for (const r of x.documents) out(`  ${r.level.padEnd(9)} ${r.path || 'all documents'}  (${r.why})`); if (!x.documents.length) out('  none');
    out('Google Drive'); for (const r of x.drive) out(`  ${r.level.padEnd(9)} ${r.name}`); if (!x.drive.length) out('  none');
    return 0;
  }
  if (sub === 'suggestions') {
    const all = (await more()).advice.filter((x) => !a || x.person === a);
    for (const x of all) { out(`${x.id}  ${x.where}: ${x.text}`); out(`    ${x.why}${x.todo ? '' : ' This one is done by hand.'}`); }
    out(all.length ? 'Do them: onecrew company access accept <id>... (or all)' : 'Nothing to suggest.');
    return 0;
  }
  if (sub === 'accept') {
    if (!a) return usage();
    const ids = a === 'all' ? (await more()).advice.filter((x) => x.todo).map((x) => x.id) : plain(args).slice(1);
    if (!ids.length) { out('Nothing to suggest.'); return 0; }
    // The service takes fifty at once, so that one press never changes a whole company unread.
    if (ids.length > 50) { out(`${ids.length} suggestions at once is too many to look over. Name up to 50.`); return 1; }
    return say(await w.act('access-accept', { ids }));
  }
  if (sub === 'hide') return a ? say(await w.act('access-hide', { id: a })) : usage();
  if (sub === 'requests') {
    const mine = await w.read<Mine>('access-mine');
    let open: More['requests'] = [];
    try { const m = await more() as More & { decides?: boolean }; if (m.decides !== false) open = m.requests; } catch { /* they see only their own */ }
    for (const r of open) out(`${r.id}  ${r.who} asks to ${r.level} ${r.name}${r.until ? ` until ${r.until}` : ''}: ${r.why}`);
    if (open.length) out('Answer: onecrew company access answer <id> yes|no');
    for (const r of mine.requests) out(`${r.id}  you asked to ${r.level} ${r.name}: ${r.state === 'open' ? 'waits for an answer' : r.state}${r.said ? ` (${r.said})` : ''}`);
    if (!open.length && !mine.requests.length) out('No requests.');
    return 0;
  }
  if (sub === 'ask') {
    const why = flag(args, 'why');
    return (a === 'repo' || a === 'drive') && b && c && why ? say(await w.act('access-ask', { kind: a, on: b, level: c, why, ...upTo })) : usage();
  }
  if (sub === 'withdraw') return a ? say(await w.act('access-withdraw', { id: a })) : usage();
  if (sub === 'answer') {
    const level = flag(args, 'level'), said = flag(args, 'said');
    return a && (b === 'yes' || b === 'no') ? say(await w.act('access-answer', { id: a, yes: b === 'yes', ...(level ? { level } : {}), ...(said ? { said } : {}), ...upTo })) : usage();
  }
  if (sub === 'google') { const person = flag(args, 'for'); return a ? say(await w.act('drive-address', { email: a, ...(person ? { person } : {}) })) : usage(); }
  if (sub === 'drive') {
    if (a === 'give') return b && c && d ? say(await w.act('drive-give', { on: b, to: c, level: d, ...upTo })) : usage();
    if (a === 'end') return b ? say(await w.act('drive-end', { id: b })) : usage();
    if (a) return usage();
    const m = await more();
    for (const g of m.grants) out(`${g.id}  ${g.over ? 'ended' : g.level.padEnd(5)}  ${g.name.padEnd(36)} ${g.words}${g.until ? ` until ${g.until}` : ''}`);
    if (!m.grants.length) out('Nothing is given beside the structure.');
    if (!m.drive) out('Google Drive is not connected.');
    else { out('Folders to give:'); for (const f of m.folders) out(`  ${f.value.padEnd(32)} ${f.label}`); }
    return 0;
  }
  if (sub === 'github') {
    if (a === 'give') return b && c && d ? say(await w.act('repo-give', { repo: b, person: c, level: d, ...upTo })) : usage();
    if (a === 'read') return say(await w.act('access-read', {}));
    if (a) return usage();
    const m = await more();
    if (!m.github) { out('GitHub was not read yet: onecrew company access github read'); return 0; }
    for (const r of m.github.repos) out(`${r.repo.padEnd(36)} ${r.private ? 'private' : 'public '}  ${[...r.teams.map((t) => `team ${t.team} ${t.level}`), ...r.people.map((x) => `${x.person ?? x.login}${x.outside ? ' (outside)' : ''} ${x.level}`)].join(', ') || 'nobody by name'}`);
    for (const t of m.timed) out(`${t.login} on ${t.repo}: ${t.level} until ${t.until}`);
    if (m.needs) out(`The company's GitHub app may not read teams: ${m.needs}`);
    return 0;
  }
  return undefined;
}
