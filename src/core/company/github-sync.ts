/**
 * Keeping the registry in step with the company's GitHub organization. `syncOrg` reads the organization's teams and
 * members, adds each member who is not in the registry (through `hire`, so every hiring rule holds) and onboards the ones
 * whose teams are known, so a company that already lives on GitHub does not retype it. `inviteByEmail` brings in someone
 * who is not in the organization yet: GitHub emails the invitation with the chosen teams, the details are kept, and the
 * next sync adds them with those details once they have accepted. The registry's email for a member found on GitHub is
 * GitHub's own no-reply address unless their public profile gives one, because GitHub does not give out the private one.
 */
import { readRecord, writeJsonAtomic } from '../state.ts';
import type { GitHubApi } from '../roles/github.ts';
import { fetchSnapshot } from './github-org.ts';
import { hire } from './hiring.ts';
import { ghOnboardSeam, onboard, onboardingOf, parseRepoGrant, type OnboardSeam } from './onboard.ts';
import { suggestDepartment } from './department-list.ts';
import { departmentName } from './departments.ts';
import { tree } from './scopes.ts';
import { actingEmployee, employees, importSnapshot, noAddress, PROFILES, setDriveAddress, type Permission, type Profile } from './people.ts';
import { companyRecord } from './home.ts';

export interface Details { /** For a sync: the one for whoever no team decides, when `byTeam` is set. */ department: string; byTeam?: boolean; position: string; authority: Profile }
export interface Invite extends Details { email: string; teams: string[]; repos: { repo: string; permission: Permission }[]; at: string }
export interface SyncResult { teams: number; members: number; added: string[]; /** Who was added, and in which department. */ placed: string[]; onboarded: string[]; waiting: string[]; skipped: { who: string; why: string }[] }

const invitesFile = (root: string): string => companyRecord(root, 'invites.json');
export const invitesOf = (root: string): Invite[] => readRecord<{ invites: Invite[] }>(invitesFile(root), { invites: [] }).invites;

function pages<T>(api: GitHubApi, path: string): T[] {
  const out: T[] = [];
  for (let page = 1; page <= 10; page++) {
    const got = api.call('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`) as T[];
    out.push(...got);
    if (got.length < 100) break;
  }
  return out;
}

const NEEDS = 'Inviting people needs a GitHub sign-in of an organization owner that may manage the organization: on a company server sign in again under Company server, on your computer run gh auth refresh -h github.com -s admin:org';

const checkDetails = (d: Details): void => {
  if (!d.department.trim() || !d.position.trim()) throw new Error('a department and a position are needed');
  if (!PROFILES.includes(d.authority)) throw new Error(`'${d.authority}' is not an authority profile (${PROFILES.join(', ')})`);
};

/** Reads the organization, adds the members who are not in the registry and onboards those whose teams are known. */
export function syncOrg(root: string, org: string, by: string, defaults: Details, api: GitHubApi, seam: OnboardSeam = ghOnboardSeam): SyncResult {
  actingEmployee(root, by, 'syncing the GitHub organization');
  checkDetails(defaults);
  const snap = fetchSnapshot(org, api);
  const logins = { ...snap.logins };
  for (const m of pages<{ id: number; login: string }>(api, `orgs/${org}/members`)) logins[m.login.toLowerCase()] = m.id;
  importSnapshot(root, { ...snap, logins });

  const result: SyncResult = { teams: snap.teams.length, members: Object.keys(logins).length, added: [], placed: [], onboarded: [], waiting: [], skipped: [] };
  const kept = invitesOf(root);
  const used = new Set<string>();
  const teamsOf = (githubId: number): string[] => snap.teams.filter((t) => t.members.includes(githubId)).map((t) => t.slug);

  for (const [login, githubId] of Object.entries(logins).sort(([a], [b]) => a.localeCompare(b))) {
    if (employees(root).some((e) => e.githubId === githubId)) continue;
    // An invitation sent by email is matched by the address on the person's public profile.
    const profile = api.call('GET', `users/${login}`) as { email?: string | null } | null;
    const email = profile?.email?.trim() || '';
    const invite = email ? kept.find((i) => i.email.toLowerCase() === email.toLowerCase()) : undefined;
    if (invite) used.add(invite.email);
    const d = invite ?? { ...defaults, department: (defaults.byTeam ? suggestDepartment(tree(root).departments, { teams: teamsOf(githubId) })?.id : undefined) ?? defaults.department };
    const id = employees(root).some((e) => e.id === login) ? `${login}-gh` : login;
    try {
      hire(root, { id, githubId, login, email: email || `${githubId}+${login}@users.noreply.github.com`, department: d.department, position: d.position, authority: d.authority }, { as: by });
      result.added.push(id);
      result.placed.push(`${id} in ${departmentName(root, d.department)}`);
    } catch (e) { result.skipped.push({ who: login, why: (e as Error).message }); continue; }
    const teams = invite?.teams.length ? invite.teams : teamsOf(githubId);
    if (teams.length || invite?.repos.length) onboardOne(root, id, by, { teams, repos: invite?.repos ?? [] }, seam, result);
  }
  // People added earlier by hand who are in teams but were never onboarded.
  for (const e of employees(root)) {
    if (e.status !== 'active' || !e.decision || onboardingOf(root, e.id) || result.added.includes(e.id)) continue;
    const teams = teamsOf(e.githubId);
    if (teams.length) onboardOne(root, e.id, by, { teams, repos: [] }, seam, result);
  }
  // One person joined with a private address and one invitation is open: most likely theirs. An owner says yes before anything is shared with it.
  const hidden = result.added.filter((id) => noAddress(employees(root).find((e) => e.id === id)?.email ?? '')), open = kept.filter((i) => !used.has(i.email));
  if (hidden.length === 1 && open.length === 1) try { setDriveAddress(root, hidden[0]!, open[0]!.email, 'their invitation', false); } catch { /* it belongs to someone else here */ }
  if (used.size) writeJsonAtomic(invitesFile(root), { invites: kept.filter((i) => !used.has(i.email)) });
  return result;
}

function onboardOne(root: string, id: string, by: string, plan: { teams: string[]; repos: { repo: string; permission: Permission }[] }, seam: OnboardSeam, into: SyncResult): void {
  try {
    const r = onboard(root, id, { as: by, plan }, seam);
    (r.done ? into.onboarded : into.waiting).push(r.done ? id : `${id}: ${r.waiting.join('; ')}`);
  } catch (e) { into.skipped.push({ who: id, why: (e as Error).message }); }
}

/** Sends GitHub's organization invitation to an email address, with the teams chosen, and keeps the details for the sync. */
export function inviteByEmail(root: string, org: string, email: string, by: string, d: Details, plan: { teams: string[]; repos: string[] }, api: GitHubApi): string {
  actingEmployee(root, by, 'inviting someone to the GitHub organization');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error(`'${email}' is not an email address`);
  checkDetails(d);
  const repos = plan.repos.map(parseRepoGrant);
  const ids = plan.teams.map((slug) => {
    const t = api.call('GET', `orgs/${org}/teams/${slug}`) as { id?: number } | null;
    if (typeof t?.id !== 'number') throw new Error(`no team ${slug} in ${org}`);
    return t.id;
  });
  try { api.call('POST', `orgs/${org}/invitations`, { email, role: 'direct_member', ...(ids.length ? { team_ids: ids } : {}) }); } catch (e) {
    throw new Error(`${(e as Error).message}. ${NEEDS}`);
  }
  const rest = invitesOf(root).filter((i) => i.email.toLowerCase() !== email.toLowerCase());
  writeJsonAtomic(invitesFile(root), { invites: [...rest, { email, ...d, teams: plan.teams, repos, at: new Date().toISOString() }] });
  return `GitHub is sending ${email} an invitation to ${org}${plan.teams.length ? ` and ${plan.teams.join(', ')}` : ''}. Once they accept, sync again to add and onboard them.`;
}

export const syncLine = (r: SyncResult): string =>
  `${r.teams} team${r.teams === 1 ? '' : 's'} and ${r.members} member${r.members === 1 ? '' : 's'} read. Added ${r.added.length}${r.added.length ? ` (${r.placed.join(', ')})` : ''}, onboarded ${r.onboarded.length}${r.waiting.length ? `, waiting: ${r.waiting.join(' | ')}` : ''}${r.skipped.length ? `. Not done: ${r.skipped.map((s) => `${s.who} (${s.why})`).join(' | ')}` : ''}.`;
