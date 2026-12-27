/**
 * Who can open and change a repository on GitHub, and changing that from OneCrew: a team, one person, and what every
 * member of the organization gets without being asked. Read from GitHub itself each time it is shown, because a rule
 * OneCrew keeps does not stop someone who goes to GitHub directly. Every change names what was there when the person
 * looked, is refused when that is no longer so, and is read back afterwards, so "done" is what GitHub says.
 */
import { employees, importSnapshot, resolve, snapshot, type OrgSnapshot } from './people.ts';

export type RepoCall = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => Promise<unknown>;
export const LEVELS = ['none', 'read', 'triage', 'write', 'maintain', 'admin'] as const;
export type Level = typeof LEVELS[number];
const WIRE: Record<Exclude<Level, 'none'>, string> = { read: 'pull', triage: 'triage', write: 'push', maintain: 'maintain', admin: 'admin' };
export const above = (l: Level, than: Level): boolean => LEVELS.indexOf(l) > LEVELS.indexOf(than);
const REPO = /^[A-Za-z\d][A-Za-z\d-]{0,38}\/[\w.-]{1,100}$/, NAME = /^[\w-]{1,100}$/;

export interface TeamAccess { team: string; level: Level; people: string[] }
export interface PersonAccess { login: string; level: Level; person?: string }
/** Something the company should not leave as it is, and the change that ends it. */
export interface Finding { text: string; fix?: Change; effect?: string }
export type Change = { kind: 'team' | 'person'; who: string; from: Level; to: Level } | { kind: 'everyone'; who: ''; from: Level; to: Level };
export interface RepoAccess {
  repo: string; private: boolean; company: boolean; teams: TeamAccess[]; people: PersonAccess[];
  /** What each member of the organization gets on every repository; undefined when GitHub does not tell this sign-in. */
  everyone?: Level;
  findings: Finding[];
  /** GitHub does not let this sign-in read a repository's teams: they are shown as last brought up to date. */
  partial?: boolean;
}

type Row = Record<string, any>;
export const levelOf = (r: Row): Level => {
  const n = r.role_name ?? r.permission, named = n === 'pull' ? 'read' : n === 'push' ? 'write' : n;
  if ((LEVELS as readonly string[]).includes(named)) return named as Level;
  // A role the organization made itself: what it can do at most is in the flags.
  const p = r.permissions ?? {};
  return p.admin ? 'admin' : p.maintain ? 'maintain' : p.push ? 'write' : p.triage ? 'triage' : 'read';
};
export async function all(call: RepoCall, path: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let page = 1; page <= 10; page++) {
    const got = (await call('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)) as Row[];
    out.push(...got);
    if (got.length < 100) break;
  }
  return out;
}

const nameOf = (root: string, id: number): string => resolve(root, id)?.employee.id ?? `GitHub id ${id}`;
/** Those whose place in the company lets them change its records. */
const runs = (root: string, id: number): boolean => { const a = resolve(root, id)?.authority; return a === 'company_owner' || a === 'system_administrator'; };

/** What GitHub answers when the company's app was not given what it needs. */
export const refused = (e: unknown): boolean => /403|not accessible by integration|admin rights/i.test((e as Error).message);
/** The teams that reach a repository, from the last time the people were brought up to date. */
export const keptTeams = (root: string, repo: string): { slug: string; permission: Level }[] => (snapshot(root)?.teams ?? []).flatMap((t) => { const g = t.repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase()); return g ? [{ slug: t.slug, permission: g.permission }] : []; });
/** Where an organization owner gives the company's app what it is missing. */
export const appNeeds = (app: { owner: string; slug: string }): string => `An organization owner opens https://github.com/organizations/${app.owner}/settings/apps/${app.slug}/permissions, sets Administration to "Read and write" for the repository and for the organization, saves, and accepts it in the email or under Installed GitHub Apps.`;

export async function readAccess(root: string, repo: string, company: string | undefined, call: RepoCall): Promise<RepoAccess> {
  if (!REPO.test(repo)) throw new Error(`'${repo}' is not a repository as owner/name`);
  const org = repo.split('/')[0]!, snap: OrgSnapshot | undefined = snapshot(root);
  let partial = false;
  const [r, teams, direct, everyone] = await Promise.all([
    call('GET', `repos/${repo}`) as Promise<Row>, all(call, `repos/${repo}/teams`).catch((e: unknown): Row[] => { if (!refused(e)) throw e; partial = true; return keptTeams(root, repo); }), all(call, `repos/${repo}/collaborators?affiliation=direct`),
    (call('GET', `orgs/${org}`) as Promise<Row>).then((o): Level | undefined => ((LEVELS as readonly string[]).includes(o.default_repository_permission) ? o.default_repository_permission as Level : undefined), () => undefined),
  ]);
  const out: RepoAccess = {
    repo, private: r.private === true, company: company?.toLowerCase() === repo.toLowerCase(),
    teams: teams.map((t) => ({ team: String(t.slug), level: levelOf(t), people: (snap?.teams.find((x) => x.slug === t.slug)?.members ?? []).map((id) => nameOf(root, id)) })),
    people: direct.map((u) => { const e = employees(root).find((x) => x.githubId === u.id); return { login: String(u.login), level: levelOf(u), ...(e ? { person: e.id } : {}) }; }),
    ...(everyone ? { everyone } : {}), ...(partial ? { partial } : {}), findings: [],
  };
  if (out.company) out.findings = findings(root, out, snap, direct);
  return out;
}

const KEEPS = 'They keep using OneCrew OS as before. On their own computers they can no longer fetch or push this repository.';
function findings(root: string, a: RepoAccess, snap: OrgSnapshot | undefined, direct: Row[]): Finding[] {
  const out: Finding[] = [];
  if (!a.private) out.push({ text: 'This repository is public: everyone on the internet can read the company\'s records.' });
  for (const t of a.teams) {
    const ids = snap?.teams.find((x) => x.slug === t.team)?.members;
    const others = ids?.filter((id) => !runs(root, id)).map((id) => nameOf(root, id));
    // A team OneCrew has not read yet is told, never taken for harmless.
    if (others?.length === 0) continue;
    const who = others ? `${others.slice(0, 5).join(', ')}${others.length > 5 ? ` and ${others.length - 5} more` : ''}` : 'people OneCrew has not read yet';
    out.push({ text: `Team ${t.team} can ${above(t.level, 'triage') ? 'change' : 'read'} all company records. In it: ${who}.`, fix: { kind: 'team', who: t.team, from: t.level, to: 'none' }, effect: KEEPS });
  }
  a.people.forEach((p, i) => { if (!runs(root, Number(direct[i]!.id))) out.push({ text: `${p.person ?? p.login} can ${above(p.level, 'triage') ? 'change' : 'read'} all company records, as one person.`, fix: { kind: 'person', who: p.login, from: p.level, to: 'none' }, effect: KEEPS }); });
  if (a.everyone && a.everyone !== 'none') {
    const inTeam = new Set((snap?.teams ?? []).flatMap((t) => t.repos.map((r) => r.repo.toLowerCase())));
    const alone = (snap?.repos ?? []).map((r) => r.repo).filter((r) => !inTeam.has(r.toLowerCase()) && r.toLowerCase() !== a.repo.toLowerCase());
    out.push({
      text: `Every member of the organization can ${above(a.everyone, 'triage') ? 'change' : 'read'} every repository, this one too. It is the organization's own setting on GitHub.`,
      fix: { kind: 'everyone', who: '', from: a.everyone, to: 'none' },
      effect: `This counts for every repository of the organization: members then open only what a team or their own name gives them.${alone.length ? ` No team has these, so only organization owners will open them until you give a team access: ${alone.slice(0, 12).join(', ')}${alone.length > 12 ? ` and ${alone.length - 12} more` : ''}.` : ''}`,
    });
  }
  return out;
}

/** Puts a team's changed access into the list OneCrew decides from, so it counts here at once and not at the next reading. */
export function keepTeamAccess(root: string, repo: string, team: string, to: Level): void {
  const had = snapshot(root);
  if (!had?.teams.some((t) => t.slug === team)) return;
  importSnapshot(root, { ...had, teams: had.teams.map((t) => (t.slug !== team ? t : { ...t, repos: [...t.repos.filter((r) => r.repo.toLowerCase() !== repo.toLowerCase()), ...(to === 'none' ? [] : [{ repo, permission: to }])] })) });
}

const words = (l: Level): string => (l === 'none' ? 'no access' : l);
/** GitHub's refusal, with the one place where an owner gives the company's app what it is missing. */
export function explained(e: unknown, app: { owner: string; slug: string } | undefined): Error {
  const m = (e as Error).message;
  if (!refused(e)) return e as Error;
  return new Error(app ? `GitHub does not let your company's app change this yet. ${appNeeds(app)} Then try again.`
    : `GitHub does not let this sign-in change it: it must belong to an owner of the organization. ${m}`);
}

/** Makes one change and reads it back. Who may ask is decided by the caller: the company owner. */
export async function changeAccess(root: string, repo: string, c: Change, company: string | undefined, call: RepoCall, app?: { owner: string; slug: string }): Promise<string> {
  if (!(LEVELS as readonly string[]).includes(c.to) || !(LEVELS as readonly string[]).includes(c.from)) throw new Error(`access is one of ${LEVELS.join(', ')}`);
  if (c.kind !== 'everyone' && !NAME.test(c.who)) throw new Error('say which team or person');
  if (c.kind === 'everyone' && !['none', 'read'].includes(c.to)) throw new Error('every member may get no access or read; more is given to a team');
  const org = repo.split('/')[0]!;
  const now = async (): Promise<Level | undefined> => {
    const a = await readAccess(root, repo, company, call);
    return c.kind === 'everyone' ? a.everyone : ((c.kind === 'team' ? a.teams.find((t) => t.team === c.who)?.level : a.people.find((p) => p.login.toLowerCase() === c.who.toLowerCase())?.level) ?? 'none');
  };
  try {
    const before = await now();
    if (before !== c.from) throw new Error(before === undefined ? 'GitHub does not say what members get now, so it is not changed. The sign-in must belong to an owner of the organization.' : `it changed since you looked: it is ${words(before)} now. Look again.`);
    if (c.kind === 'everyone') await call('PATCH', `orgs/${org}`, { default_repository_permission: c.to });
    else {
      const path = c.kind === 'team' ? `orgs/${org}/teams/${c.who}/repos/${repo}` : `repos/${repo}/collaborators/${c.who}`;
      await (c.to === 'none' ? call('DELETE', path) : call('PUT', path, { permission: WIRE[c.to] }));
    }
  } catch (e) { throw explained(e, app); }
  const after = await now(), what = c.kind === 'everyone' ? 'Every member' : c.kind === 'team' ? `Team ${c.who}` : c.who;
  // Someone new to a repository has to accept first, which GitHub shows only when they have.
  if (after !== c.to) { if (c.kind === 'person' && c.from === 'none') return `${what} is invited to ${repo}, and has ${words(c.to)} once they accept.`; throw new Error(`GitHub took the change, but still says ${after ? words(after) : 'nothing'} for ${what}. Look again in a minute.`); }
  return `${what} now has ${words(c.to)} ${c.kind === 'everyone' ? 'by default on the organization\'s repositories' : `on ${repo}`}.`;
}
