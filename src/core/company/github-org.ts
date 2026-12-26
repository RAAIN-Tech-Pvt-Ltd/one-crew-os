/**
 * The two GitHub reads the employee registry needs (issue 215): the organization's teams, their members and their
 * repositories, as the snapshot `company people import` stores; and who is signed in to GitHub on this computer, so a
 * person can answer `--as me` and be matched by the numeric id GitHub vouches for instead of an id they type. Only reads:
 * nothing here changes the organization.
 */
import type { GitHubApi } from '../roles/github.ts';
import { resolve, type OrgSnapshot, type Permission, type Resolved, type Team } from './people.ts';

const ORDER: Permission[] = ['read', 'triage', 'write', 'maintain', 'admin'];
/** A repository's permission for a team: GitHub's role name, or the highest flag in its permissions. */
function permissionOf(r: { role_name?: string; permissions?: Record<string, boolean> }): Permission {
  const named = r.role_name === 'pull' ? 'read' : r.role_name === 'push' ? 'write' : r.role_name;
  if (named && (ORDER as string[]).includes(named)) return named as Permission;
  const p = r.permissions ?? {};
  const flags: Record<string, Permission> = { admin: 'admin', maintain: 'maintain', push: 'write', triage: 'triage', pull: 'read' };
  for (const [k, v] of Object.entries(flags)) if (p[k]) return v;
  return 'read';
}

/** Every page of a GitHub list, up to 1000 entries. */
function all<T>(api: GitHubApi, path: string): T[] {
  const out: T[] = [];
  for (let page = 1; page <= 10; page++) {
    const got = api.call('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`) as T[];
    out.push(...got);
    if (got.length < 100) break;
  }
  return out;
}

/** The organization's teams, members and repositories, read from the API with the signed-in person's token. */
export function fetchSnapshot(org: string, api: GitHubApi, now = new Date()): OrgSnapshot {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(org)) throw new Error(`'${org}' is not a GitHub organization name`);
  const logins: Record<string, number> = {};
  const teams: Team[] = all<{ slug: string }>(api, `orgs/${org}/teams`).map((t) => {
    const members = all<{ id: number; login: string }>(api, `orgs/${org}/teams/${t.slug}/members`);
    for (const m of members) logins[m.login.toLowerCase()] = m.id;
    const repos = all<{ full_name: string; role_name?: string; permissions?: Record<string, boolean> }>(api, `orgs/${org}/teams/${t.slug}/repos`);
    return { slug: t.slug, members: members.map((m) => m.id), repos: repos.map((r) => ({ repo: r.full_name, permission: permissionOf(r) })) };
  });
  // A sign-in that may not read these leaves the owners with what their teams give, which is less and never more.
  let everything: Pick<OrgSnapshot, 'owners' | 'repos'> = {};
  try {
    const owners = all<{ id: number; login: string }>(api, `orgs/${org}/members?role=admin`);
    const repos = all<{ full_name: string; archived?: boolean; size?: number }>(api, `orgs/${org}/repos`);
    for (const m of owners) logins[m.login.toLowerCase()] = m.id;
    everything = { owners: owners.map((m) => m.id).sort((a, b) => a - b), repos: repos.filter((r) => !r.archived).map((r) => ({ repo: r.full_name, kb: r.size ?? 0 })).sort((a, b) => a.repo.localeCompare(b.repo)) };
  } catch { /* the teams alone decide */ }
  return { version: 1, org, importedAt: now.toISOString(), teams, logins, ...everything };
}

/** Who is signed in to GitHub here: their numeric id and login, read from the API. */
export function signedIn(api: GitHubApi): { id: number; login: string } {
  const u = api.call('GET', 'user') as { id?: number; login?: string };
  if (!u.id || !u.login) throw new Error('GitHub did not say who is signed in; sign in with gh auth login');
  return { id: u.id, login: u.login };
}

/** The employee the GitHub sign-in belongs to, matched by numeric id; a refusal when it is nobody active. */
export function signedInEmployee(root: string, api: GitHubApi): Resolved {
  let who: { id: number; login: string };
  try { who = signedIn(api); } catch (e) { throw new Error(`refused: --as me needs a GitHub sign-in on this computer (gh auth login): ${(e as Error).message}`); }
  const r = resolve(root, who.id);
  if (!r) throw new Error(`refused: the GitHub account ${who.login} (id ${who.id}) is not an active employee in the registry`);
  return r;
}
