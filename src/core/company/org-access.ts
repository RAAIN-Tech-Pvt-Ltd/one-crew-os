/**
 * Every repository of the company's GitHub organization with who reaches it: teams, people by name, those from outside,
 * and whether its main branch takes changes without a review. Read from GitHub on request and once a day, and kept with
 * the time it was read, so the pages open at once. Changing a person's place in a team is here too, read back afterwards.
 */
import { employees, importSnapshot, snapshot } from './people.ts';
import { above, all, explained, keptTeams, levelOf, refused, type Change, type Level, type RepoCall } from './repo-access.ts';

export interface OrgPerson { login: string; githubId: number; level: Level; person?: string; outside?: boolean }
export interface OrgRepoRow { repo: string; private: boolean; archived: boolean; teams: { team: string; level: Level }[]; people: OrgPerson[]; /** The main branch, when changes reach it without a review or a check. */ open?: string }
export interface OrgAccess { org: string; at: number; everyone?: Level; /** GitHub said that members may sign in without a second step. */ oneStep?: boolean; /** The app may not read a repository's teams, so they are as last brought up to date. */ partial?: boolean; repos: OrgRepoRow[]; problems: string[] }

const AT_ONCE = 8;
async function each<T, R>(items: readonly T[], run: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => { for (let i = next++; i < items.length; i = next++) out[i] = await run(items[i]!); }));
  return out;
}

export async function readOrg(root: string, org: string, call: RepoCall, now = Date.now()): Promise<OrgAccess> {
  if (!/^[A-Za-z\d][A-Za-z\d-]{0,38}$/.test(org)) throw new Error(`'${org}' is not a GitHub organization`);
  const [o, repos, members] = await Promise.all([
    (call('GET', `orgs/${org}`) as Promise<Record<string, unknown>>).catch((): Record<string, unknown> => ({})),
    all(call, `orgs/${org}/repos?type=all`), all(call, `orgs/${org}/members`).catch(() => undefined),
  ]);
  const inside = members && new Set(members.map((m) => Number(m.id))), known = new Map(employees(root).filter((e) => e.status !== 'offboarded').map((e) => [e.githubId, e.id])), problems: string[] = [];
  let partial = false;
  if (repos.length >= 1000) problems.push('Only the first 1000 repositories were read');
  const rows = await each(repos, async (r): Promise<OrgRepoRow | undefined> => {
    const repo = String(r.full_name), archived = r.archived === true, main = String(r.default_branch ?? '');
    try {
      const [teams, people, branch, rules] = await Promise.all([
        partial ? keptTeams(root, repo) : all(call, `repos/${repo}/teams`).catch((e: unknown): Record<string, any>[] => { if (!refused(e)) throw e; partial = true; return keptTeams(root, repo); }), all(call, `repos/${repo}/collaborators?affiliation=direct`),
        // An empty repository has no branch, and a plan without rules answers with an error: neither is a finding.
        archived || !main ? undefined : (call('GET', `repos/${repo}/branches/${encodeURIComponent(main)}`) as Promise<{ protected?: boolean }>).catch(() => undefined),
        archived || !main ? undefined : (call('GET', `repos/${repo}/rules/branches/${encodeURIComponent(main)}`) as Promise<unknown[]>).catch(() => undefined),
      ]);
      return {
        repo, private: r.private === true, archived, teams: teams.map((t) => ({ team: String(t.slug), level: levelOf(t) })),
        people: people.map((u) => { const id = Number(u.id), person = known.get(id); return { login: String(u.login), githubId: id, level: levelOf(u), ...(person ? { person } : {}), ...(inside && !inside.has(id) ? { outside: true } : {}) }; }),
        ...(branch?.protected === false && Array.isArray(rules) && !rules.length ? { open: main } : {}),
      };
    } catch (e) { problems.push(`${repo} was not read: ${(e as Error).message.slice(0, 160)}`); return undefined; }
  });
  const everyone = o.default_repository_permission as Level | undefined;
  return { org, at: now, ...(everyone ? { everyone } : {}), ...(o.two_factor_requirement_enabled === false ? { oneStep: true } : {}), ...(partial ? { partial } : {}), repos: rows.filter((x) => x !== undefined).sort((a, b) => a.repo.localeCompare(b.repo)), problems };
}

/** The kept reading with one change in it, so the page is right before the next reading. */
export function withChange(o: OrgAccess, repo: string, c: Change, person?: { githubId: number; id: string }): OrgAccess {
  if (c.kind === 'everyone') return { ...o, everyone: c.to };
  return { ...o, repos: o.repos.map((r) => {
    if (r.repo.toLowerCase() !== repo.toLowerCase()) return r;
    if (c.kind === 'team') return { ...r, teams: [...r.teams.filter((t) => t.team !== c.who), ...(c.to === 'none' ? [] : [{ team: c.who, level: c.to }])] };
    const had = r.people.find((p) => p.login.toLowerCase() === c.who.toLowerCase()), rest = r.people.filter((p) => p !== had);
    return { ...r, people: c.to === 'none' ? rest : [...rest, { ...(had ?? { login: c.who, githubId: person?.githubId ?? 0, ...(person ? { person: person.id } : {}) }), level: c.to }] };
  }) };
}

/** The most a person has on a repository through teams they are in, and the team that gives it. */
export function throughTeams(root: string, githubId: number, r: OrgRepoRow): { level: Level; team: string } | undefined {
  const mine = new Set((snapshot(root)?.teams ?? []).filter((t) => t.members.includes(githubId)).map((t) => t.slug));
  return r.teams.filter((t) => mine.has(t.team)).reduce<{ level: Level; team: string } | undefined>((best, t) => (!best || above(t.level, best.level) ? t : best), undefined);
}

/** Puts someone in a team or takes them out, and reads it back. */
export async function changeTeam(root: string, org: string, team: string, login: string, join: boolean, call: RepoCall, app?: { owner: string; slug: string }): Promise<string> {
  if (!/^[\w-]{1,100}$/.test(team) || !/^[\w-]{1,100}$/.test(login)) throw new Error('say which team and which person');
  const path = `orgs/${org}/teams/${team}/memberships/${login}`;
  const state = async (): Promise<string | undefined> => { try { return String(((await call('GET', path)) as { state?: unknown }).state ?? ''); } catch (e) { if (/404|not found/i.test((e as Error).message)) return undefined; throw e; } };
  try {
    if (join) { if ((await state()) !== 'active') await call('PUT', path, { role: 'member' }); } else if ((await state()) !== undefined) await call('DELETE', path);
  } catch (e) { throw explained(e, app); }
  const after = await state();
  if (join ? after === undefined : after !== undefined) throw new Error(`GitHub took the change, but still says ${login} is ${join ? 'not ' : ''}in ${team}. Look again in a minute.`);
  if (join && after !== 'active') return `${login} is invited to the organization and to ${team}, and is in it once they accept.`;
  const had = snapshot(root), id = employees(root).find((e) => e.login.toLowerCase() === login.toLowerCase())?.githubId;
  if (had && id !== undefined) importSnapshot(root, { ...had, teams: had.teams.map((t) => (t.slug !== team ? t : { ...t, members: [...t.members.filter((m) => m !== id), ...(join ? [id] : [])] })) });
  return join ? `${login} is in ${team} now.` : `${login} is no longer in ${team}.`;
}
