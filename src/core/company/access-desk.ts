/**
 * The one place access outside OneCrew is given, ended, asked for and suggested: repositories and teams on GitHub, folders
 * and files in the company Drive. The web app and the terminal both use it. A company owner decides; everyone may ask for
 * themselves. What has a last day is ended on the day after, because the owner decided that day too.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { capOn, driveAdvice, githubAdvice, type Advice, type Todo } from './access-advice.ts';
import { properName } from './department-list.ts';
import { departmentName } from './departments.ts';
import { companyRecord } from './home.ts';
import { changeTeam, readOrg, withChange, type OrgAccess } from './org-access.ts';
import { driveAddress, employees, noAddress, setDriveAddress, snapshot, type Resolved } from './people.ts';
import { above, appNeeds, changeAccess, keepTeamAccess, LEVELS, readAccess, type Change, type Finding, type Level, type RepoCall } from './repo-access.ts';
import { companyLayout, giveDrive, grantHolds, idIn, lastDay, type DriveGrant } from '../drive/grants.ts';
import { describe } from '../drive/access.ts';
import { parentKey, readConfig, tree, writeConfig, type DriveConfig, type Expanded } from '../drive/layout.ts';
import { pathName, shareDecided, type PlanInput } from '../drive/structure.ts';
import { originRepo } from '../knowledge/scope.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';

/** A person's own access to a repository that ends by itself. */
export interface Timed { repo: string; login: string; level: Level; /** What they had before. */ back: Level; until: string; by: string; at: string }
export interface AccessRequest { id: string; who: string; kind: 'repo' | 'drive'; on: string; name: string; level: string; until?: string; why: string; at: string; state: 'open' | 'given' | 'refused' | 'withdrawn'; by?: string; answered?: string; said?: string }
interface Kept { version: 1; timed: Timed[]; requests: AccessRequest[]; /** Suggestions an owner put aside. */ hidden: string[] }
export interface Said { said: string; lines?: string[] }

const file = (root: string): string => companyRecord(root, 'access-requests.json');
const read = (root: string): Kept => ({ version: 1, timed: [], requests: [], hidden: [], ...readRecord<Partial<Kept>>(file(root), {}) });
const OPEN = 10, KEPT = 500;
const words = (v: unknown, what: string, most = 300): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} is required`); return v.trim().slice(0, most); };

export interface DeskOptions {
  root: string; home: string; now?: () => number; gh: RepoCall;
  /** The company Drive as it is connected; undefined when it is not. */
  drive: () => { api: PlanInput['api']; account?: string } | undefined;
  app?: () => { owner: string; slug: string } | undefined;
  /** Tells people: a new request goes to the owners, an answer to who asked. */
  tell?: (who: string, title: string, lines: string[]) => void;
}

export function accessDesk(o: DeskOptions) {
  const { root } = o, now = (): number => o.now?.() ?? Date.now(), cache = join(o.home, 'host', 'github-access.json');
  const save = (k: Kept): void => writeJsonAtomic(file(root), { ...k, requests: k.requests.slice(-KEPT) });
  const org = (): OrgAccess | undefined => { const c = readRecord<OrgAccess | null>(cache, null); return c?.org && c.org === orgName() ? c : undefined; };
  const orgName = (): string | undefined => snapshot(root)?.org ?? originRepo(root)?.split('/')[0];
  const findingsFile = join(o.home, 'host', 'github-company.json');
  const owner = (p: Resolved): void => { if (p.authority !== 'company_owner' || p.employee.status !== 'active') throw new Error('only a company owner changes who can open what'); };
  let reading: Promise<OrgAccess> | undefined;
  // One change at a time: two owners pressing at once never write over each other.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => { const next = last.then(run, run); last = next.catch(() => undefined); return next; };

  /** Reads every repository again. */
  const refresh = (): Promise<OrgAccess> => (reading ??= (async () => {
    const name = orgName(), main = originRepo(root);
    if (!name) throw new Error('no GitHub organization is known yet: bring the people up to date from GitHub first');
    const next = await readOrg(root, name, o.gh, now());
    if (main) try { writeJsonAtomic(findingsFile, { repo: main, findings: (await readAccess(root, main, main, o.gh)).findings }, 0o600); } catch (e) { next.problems.push(`${main}: ${(e as Error).message.slice(0, 160)}`); }
    writeJsonAtomic(cache, next, 0o600);
    return next;
  })().finally(() => { reading = undefined; }));

  const layoutOf = (c: DriveConfig, at = now()): Expanded[] => companyLayout(root, c, at);
  const input = (c: DriveConfig, people = employees(root)): PlanInput => {
    const d = o.drive();
    if (!d) throw new Error('Google Drive is not connected. An owner or administrator connects it on the Connections page');
    return { api: d.api, ...(d.account ? { account: d.account } : {}), config: c, layout: layoutOf(c), people, now: now() };
  };
  /** Saves a decision about the Drive and shares or ends exactly what it changes. */
  async function decided(before: PlanInput, config: DriveConfig, said: string): Promise<Said> {
    writeConfig(root, { ...config, grants: config.grants ?? [] });
    if (!config.root) return { said: `${said}. It counts in the Drive once its folders are set up` };
    let r;
    try { r = await shareDecided(before, input(config)); } catch (e) { return { said, lines: [`It is decided here, and not yet shared in Google Drive: ${(e as Error).message}`] }; }
    // A file nobody is given any more is forgotten once its sharing has ended.
    const files = Object.fromEntries(Object.entries(r.config.files ?? {}).filter(([id]) => r.failed.length > 0 || (r.config.grants ?? []).some((g) => g.on === `file:${id}`)));
    writeConfig(root, { ...r.config, grants: r.config.grants ?? [], files });
    return { said, ...(r.failed.length ? { lines: [...r.done, ...r.failed.map((f) => `Not done: ${f}`), 'Look at the plan under Google Drive to try again.'] } : {}) };
  }

  /** Runs a change of people or departments, then makes and shares in the Drive exactly what it calls for. */
  function follow<T extends Said>(run: () => Promise<T> | T): Promise<T> {
    return inTurn(async () => {
      const c = readConfig(root), before = o.drive() && c.root ? input(c) : undefined, said = await run();
      if (!before) return said;
      const lines = (more: string[]): T => ({ ...said, lines: [...(said.lines ?? []), ...more] });
      let r;
      try { r = await shareDecided(before, input(c), true); } catch (e) { return lines([`Saved here. Google Drive does not follow yet: ${(e as Error).message}`]); }
      writeConfig(root, r.config);
      return r.done.length || r.failed.length ? lines([...r.done, ...r.failed.map((f) => `Not done in Google Drive: ${f}`)]) : said;
    });
  }

  async function driveGive(p: Resolved, g: { on: string; to: string; level: string; until?: unknown }): Promise<Said> {
    owner(p);
    const c = readConfig(root), before = input(c), people = employees(root), r = await giveDrive({ api: before.api, config: c, layout: before.layout, people, by: p.employee.id, now: now() }, g), who = g.to.startsWith('person:') ? people.find((e) => r.grant.to === `person:${e.id}`) : undefined;
    const done = await decided(before, r.config, `${toWords(r.grant.to)} may ${r.grant.level} ${r.grant.name}${r.grant.until ? ` until ${r.grant.until}` : ''}`);
    return who && !driveAddress(who) ? { ...done, lines: [...(done.lines ?? []), `No Google account is known for ${who.id} yet, so the Drive shares nothing with them. Add it on the People tab.`] } : done;
  }
  async function driveEnd(p: Resolved, id: string): Promise<Said> {
    owner(p);
    const c = readConfig(root), g = c.grants?.find((x) => x.id === id);
    if (!g) throw new Error('that is not there any more');
    return decided(input(c), { ...c, grants: c.grants!.filter((x) => x !== g) }, `${toWords(g.to)} no longer has ${g.name} by that decision`);
  }
  /** Someone says which Google account is theirs; an owner's word, or an owner's yes, makes it count. */
  async function address(p: Resolved, id: string, email: string): Promise<Said> {
    const boss = p.authority === 'company_owner';
    if (id !== p.employee.id && !boss) throw new Error('you may only say which Google account is yours');
    const c = readConfig(root), before = o.drive() && c.root ? input(c) : undefined, e = setDriveAddress(root, id, email, p.employee.id, boss, now());
    if (!boss) { for (const x of owners()) o.tell?.(x, `${id} opens the Drive with ${e.drive!.email}`, ['Say yes under Access, if you are sure it is theirs. Then their Drive folders are shared with it.']); return { said: `${e.drive!.email} waits for a company owner's yes. Then your Drive folders are shared with it` }; }
    return before ? decided(before, c, `${id}'s Drive folders are shared with ${e.drive!.email}`) : { said: `${id} opens the Drive with ${e.drive!.email}` };
  }

  /** One person's own access to a repository, for good or until a day. */
  async function repoGive(p: Resolved, g: { repo: string; person: string; level: string; until?: unknown }): Promise<Said> {
    owner(p);
    const until = lastDay(g.until, now()), e = employees(root).find((x) => x.id === g.person && x.status === 'active'), to = LEVELS.find((l) => l === g.level);
    if (!e) throw new Error(`${g.person} is not an active person of this company`);
    if (!to || to === 'none') throw new Error('choose read, write, maintain or admin');
    if (g.repo.split('/')[0]?.toLowerCase() !== orgName()?.toLowerCase()) throw new Error(`${g.repo} is not in your organization`);
    const cap = capOn(root, e, g.repo);
    if (cap && above(to, cap.level)) throw new Error(`the policy at ${cap.scope} allows ${e.id} ${cap.level === 'none' ? 'no access' : cap.level} on ${g.repo}. Change the policy first, if that is meant`);
    const main = originRepo(root), had = (await readAccess(root, g.repo, main, o.gh)).people.find((x) => x.login.toLowerCase() === e.login.toLowerCase())?.level ?? 'none', said = had === to ? `${e.id} has ${to} on ${g.repo}` : await repo(g.repo, { kind: 'person', who: e.login, from: had, to });
    const k = read(root), old = k.timed.find((t) => t.repo === g.repo && t.login === e.login);
    save({ ...k, timed: [...k.timed.filter((t) => t !== old), ...(until ? [{ repo: g.repo, login: e.login, level: to, back: old?.back ?? (had === to ? 'none' : had), until, by: p.employee.id, at: new Date(now()).toISOString() }] : [])] });
    return { said: `${said.replace(/\.$/, '')}${until ? `, until ${until}` : ''}` };
  }
  /** One change on GitHub, kept in what the pages show. */
  async function repo(name: string, c: Change): Promise<string> {
    const said = await changeAccess(root, name, c, originRepo(root), o.gh, o.app?.());
    noted(name, c);
    if (c.kind === 'person') { const k = read(root); if (k.timed.some((t) => t.repo === name && t.login.toLowerCase() === c.who.toLowerCase())) save({ ...k, timed: k.timed.filter((t) => !(t.repo === name && t.login.toLowerCase() === c.who.toLowerCase())) }); }
    return said;
  }
  /** A change that was made on GitHub, put into the reading the pages show. */
  function noted(name: string, c: Change): void {
    if (c.kind === 'team') keepTeamAccess(root, name, c.who, c.to);
    const had = org(), e = c.kind === 'person' ? employees(root).find((x) => x.login.toLowerCase() === c.who.toLowerCase()) : undefined;
    if (had) writeJsonAtomic(cache, withChange(had, name, c, e && { githubId: e.githubId, id: e.id }), 0o600);
    const f = readRecord<{ repo: string; findings: Finding[] } | null>(findingsFile, null);
    if (f && (c.kind === 'everyone' || f.repo.toLowerCase() === name.toLowerCase())) writeJsonAtomic(findingsFile, { ...f, findings: f.findings.filter((x) => !(x.fix?.kind === c.kind && x.fix.who === c.who)) }, 0o600);
  }

  function advice(person?: string): Advice[] {
    const k = read(root), c = readConfig(root), main = readRecord<{ repo: string; findings: Finding[] } | null>(findingsFile, null);
    const all = [...githubAdvice(root, org(), main && main.repo === originRepo(root) ? main : undefined), ...(o.drive() ? driveAdvice(root, c, layoutOf(c), now()) : [])];
    return [...new Map(all.map((a) => [a.id, a])).values()].filter((a) => !k.hidden.includes(a.id) && (!person || a.person === person));
  }
  async function perform(p: Resolved, t: Todo): Promise<Said> {
    if (t.do === 'repo') return { said: await repo(t.repo, t.change) };
    if (t.do === 'team') return { said: await changeTeam(root, orgName()!, t.team, t.login, t.join, o.gh, o.app?.()) };
    if (t.do === 'drive') return driveGive(p, { on: t.on, to: t.to, level: t.level });
    if (t.do === 'drive-end') return driveEnd(p, t.grant);
    return address(p, t.person, t.email);
  }
  /** Does the suggestions an owner chose. Each is looked for again first, so one that no longer holds is left alone. */
  const accept = (p: Resolved, ids: readonly string[]): Promise<Said> => inTurn(async () => {
    owner(p);
    if (!ids.length) throw new Error('choose at least one suggestion');
    if (ids.length > 50) throw new Error('choose at most 50 at once');
    const lines: string[] = [];
    let done = 0;
    for (const id of new Set(ids)) {
      const a = advice().find((x) => x.id === id);
      if (!a?.todo) { lines.push('Left alone: something you chose no longer holds. Look again.'); continue; }
      try { const r = await perform(p, a.todo); done++; lines.push(`${r.said.replace(/\.$/, '')}.`, ...(r.lines ?? [])); } catch (e) { lines.push(`Not done: ${a.text}. ${(e as Error).message}`); }
    }
    return { said: `${done} of ${new Set(ids).size} done`, lines };
  });
  function hide(p: Resolved, id: string, on = true): Said {
    owner(p);
    const k = read(root);
    save({ ...k, hidden: on ? [...new Set([...k.hidden, id])].slice(-KEPT) : k.hidden.filter((x) => x !== id) });
    return { said: on ? 'Put aside. It is not suggested again' : 'It is suggested again' };
  }

  const owners = (): string[] => employees(root).filter((e) => e.status === 'active' && e.authority === 'company_owner').map((e) => e.id);
  /** The folders someone can ask for by name: never one person's own folder, whose name is a person's. */
  const folders = (): { value: string; label: string }[] => { const l = layoutOf(readConfig(root)); return tree(l).filter((e) => !e.closed && !e.template.includes('{employee}')).map((e) => ({ value: e.key, label: pathName(l, e) })); };
  function ask(p: Resolved, r: { kind: string; on: string; level: string; until?: unknown; why: string }): Said {
    if (p.employee.status !== 'active') throw new Error('someone who is leaving asks for nothing new');
    const k = read(root), why = words(r.why, 'why you need it', 500), until = lastDay(r.until, now());
    let on = words(r.on, 'what you need'), name = on;
    if (r.kind === 'repo') {
      if (!on.includes('/')) on = `${orgName() ?? ''}/${on}`;
      if (!/^[A-Za-z\d][A-Za-z\d-]{0,38}\/[\w.-]{1,100}$/.test(on) || on.split('/')[0]!.toLowerCase() !== orgName()?.toLowerCase()) throw new Error('name one of your organization\'s repositories');
      if (!['read', 'write'].includes(r.level)) throw new Error('ask for read or write');
      name = on;
    } else if (r.kind === 'drive') {
      if (!['view', 'edit'].includes(r.level)) throw new Error('ask for view or edit');
      const f = folders().find((x) => x.value === on);
      if (f) name = f.label; else if (!idIn(on)) throw new Error('choose a folder, or paste the address of a file or folder in Google Drive');
    } else throw new Error('ask for a repository or for something in the Drive');
    const mine = k.requests.filter((x) => x.who === p.employee.id && x.state === 'open');
    if (mine.some((x) => x.on === on && x.level === r.level)) throw new Error('you asked for that already, and it waits for an answer');
    if (mine.length >= OPEN) throw new Error(`you have ${OPEN} requests waiting. Take one back first`);
    save({ ...k, requests: [...k.requests, { id: randomUUID().slice(0, 8), who: p.employee.id, kind: r.kind, on, name, level: r.level, ...(until ? { until } : {}), why, at: new Date(now()).toISOString(), state: 'open' }] });
    for (const x of owners()) o.tell?.(x, `${p.employee.id} asks for ${name}`, [`To ${r.level}${until ? ` until ${until}` : ''}. Their reason: ${why}`, 'Answer under Access.']);
    return { said: 'Asked. A company owner answers, and you see it here and in your Inbox' };
  }
  function withdraw(p: Resolved, id: string): Said {
    const k = read(root), r = k.requests.find((x) => x.id === id && x.who === p.employee.id && x.state === 'open');
    if (!r) throw new Error('that request is not waiting any more');
    save({ ...k, requests: k.requests.map((x) => (x === r ? { ...r, state: 'withdrawn' } : x)) });
    return { said: 'Taken back' };
  }
  const answer = (p: Resolved, id: string, yes: boolean, i: { level?: string; until?: unknown; said?: string } = {}): Promise<Said> => inTurn(async () => {
    owner(p);
    const r = read(root).requests.find((x) => x.id === id && x.state === 'open');
    if (!r) throw new Error('that request is not waiting any more');
    const level = i.level || r.level, until = i.until === undefined || i.until === '' ? r.until : i.until;
    // Given first: a request is answered yes only when the access is there.
    const done: Said = !yes ? { said: `${r.who} is told no` } : r.kind === 'repo' ? await repoGive(p, { repo: r.on, person: r.who, level, until }) : await driveGive(p, { on: r.on, to: `person:${r.who}`, level, until });
    const k = read(root), said = i.said?.trim().slice(0, 300);
    save({ ...k, requests: k.requests.map((x) => (x.id === id ? { ...x, state: yes ? 'given' : 'refused', by: p.employee.id, answered: new Date(now()).toISOString(), ...(said ? { said } : {}) } : x)) });
    o.tell?.(r.who, yes ? `You may ${level} ${r.name}` : `No to ${r.name}`, [yes ? `${p.employee.id} said yes.` : `${p.employee.id} said no.`, ...(said ? [said] : [])]);
    return done;
  });

  /** Ends what had a last day, now past. What somebody changed since is left as it is. */
  const expire = (): Promise<string[]> => inTurn(async () => {
    const day = new Date(now()).toISOString().slice(0, 10), out: string[] = [];
    for (const t of read(root).timed.filter((x) => x.until < day)) {
      const drop = (): void => { const k = read(root); save({ ...k, timed: k.timed.filter((x) => !(x.repo === t.repo && x.login === t.login && x.at === t.at)) }); };
      try {
        const is = (await readAccess(root, t.repo, undefined, o.gh)).people.find((x) => x.login.toLowerCase() === t.login.toLowerCase())?.level ?? 'none';
        if (is === t.level) { await repo(t.repo, { kind: 'person', who: t.login, from: is, to: t.back }); out.push(`${t.login}'s access to ${t.repo} ended: ${t.until} was its last day`); }
        drop();
      } catch (e) { out.push(`${t.login}'s access to ${t.repo} should have ended after ${t.until}, and did not: ${(e as Error).message.slice(0, 200)}`); }
    }
    const c = readConfig(root), over = (c.grants ?? []).filter((g) => !grantHolds(g, now()));
    if (over.length && o.drive()) {
      // As it was while they still held, so that exactly their sharing is what ends.
      const still = { ...c, grants: c.grants!.map(({ until, ...g }) => (until && !over.some((x) => x.id === g.id) ? { ...g, until } : g)) };
      const r = await decided(input(still), { ...c, grants: c.grants!.filter((g) => !over.includes(g)) }, '');
      for (const g of over) out.push(`${toWords(g.to)} no longer has ${g.name} in the Drive: ${g.until} was the last day`);
      out.push(...(r.lines ?? []));
    }
    return out;
  });

  const mine = (p: Resolved) => { const e = employees(root).find((x) => x.id === p.employee.id)!, at = driveAddress(e); return {
    requests: read(root).requests.filter((r) => r.who === e.id).slice(-20).reverse(), org: orgName() ?? null, folders: o.drive() ? folders() : [], drive: o.drive() !== undefined,
    ...(at ? { address: at } : {}), ...(e.drive && !e.drive.approved ? { waits: e.drive.email } : {}), hidden: noAddress(e.email),
  }; };
  /** Everything the people who decide or check see. */
  const view = () => { const c = readConfig(root), g = org(); return {
    advice: advice(), hidden: read(root).hidden.length, requests: read(root).requests.filter((r) => r.state === 'open'), timed: read(root).timed,
    grants: (c.grants ?? []).map((x): DriveGrant & { words: string; over: boolean } => ({ ...x, words: toWords(x.to), over: !grantHolds(x, now()) })),
    github: g ?? null, ...(g?.partial && o.app?.() ? { needs: appNeeds(o.app()!) } : {}), folders: o.drive() ? folders() : [], drive: o.drive() !== undefined,
    structure: o.drive() ? tree(layoutOf(c)).filter((e) => !e.template.includes('{employee}')).map((e) => { const up = parentKey(e), id = c.folders[e.key], name = (d: string): string => departmentName(root, d); return { key: e.key, name: e.name, ...(up ? { parent: up } : {}), purpose: e.purpose, closed: e.closed === true, opens: describe(e.read, name), edits: describe(e.write, name), ...(id && c.backend === 'google' ? { url: `https://drive.google.com/drive/folders/${id}` } : {}) }; }) : [],
    accounts: employees(root).filter((e) => e.status === 'active').map((e) => ({ id: e.id, address: driveAddress(e) ?? '', waits: e.drive && !e.drive.approved ? e.drive.email : '' })),
  }; };
  return {
    refresh, view, mine, advice, accept, hide, ask, withdraw, answer, expire, noted, follow,
    driveGive: (p: Resolved, g: Parameters<typeof driveGive>[1]) => inTurn(() => driveGive(p, g)), driveEnd: (p: Resolved, id: string) => inTurn(() => driveEnd(p, id)),
    address: (p: Resolved, id: string, email: string) => inTurn(() => address(p, id, email)), repoGive: (p: Resolved, g: Parameters<typeof repoGive>[1]) => inTurn(() => repoGive(p, g)),
  };
}
export type AccessDesk = ReturnType<typeof accessDesk>;
const toWords = (to: string): string => { const [k, n = ''] = to.split(/:(.*)/s); return k === 'everyone' ? 'Everyone' : k === 'role' ? `Every ${n.replaceAll('_', ' ')}` : k === 'department' ? `The ${properName(n)} department` : n; };
