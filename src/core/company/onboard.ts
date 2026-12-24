/**
 * Onboarding (issue 174). A person already in the registry (added with `people add`, which is hiring) gets GitHub
 * access: org membership, the teams named, and direct repository grants. Granting access is consequential, so it runs
 * only for an active employee, on the approved hiring decision that added them, and by a person whose authority may
 * approve hiring. Each grant is read back from GitHub: an invitation the person has not accepted yet is `pending`, and
 * onboarding is complete only when every grant reads back active. Running it again is safe: grants that already hold
 * are not sent twice. The Google Workspace account is made by hand, and the Claude account, Project and Claude Code steps
 * are the person's own, because Claude subscriptions are individual: the result lists them as manual steps.
 */
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readJson, writeJsonAtomic } from '../state.ts';
import { authorityFor, requireDecision } from './decisions.ts';
import { effectiveAccess, cappedLine } from './access.ts';
import { employees, importSnapshot, snapshot, verified, type Employee, type Permission } from './people.ts';

export type GrantState = 'active' | 'pending' | 'none';
const RANK: Record<Permission, number> = { read: 1, triage: 2, write: 3, maintain: 4, admin: 5 };

export interface OnboardSeam {
  /** Org membership as GitHub reports it. */
  orgState(org: string, login: string): GrantState;
  /** Invites the login to the org as a member. */
  inviteToOrg(org: string, login: string): { ok: boolean; response: string };
  teamState(org: string, team: string, login: string): GrantState;
  addToTeam(org: string, team: string, login: string): { ok: boolean; response: string };
  /** The login's direct permission on the repository, `pending` for an open invitation, `none` otherwise. */
  repoState(repo: string, login: string): Permission | 'pending' | 'none';
  addCollaborator(repo: string, login: string, permission: Permission): { ok: boolean; response: string };
}

const gh = (args: string[], input?: unknown): { ok: boolean; out: string } => {
  const r = spawnSync('gh', ['api', ...args, ...(input !== undefined ? ['--input', '-'] : [])], { encoding: 'utf8', windowsHide: true, input: input !== undefined ? JSON.stringify(input) : undefined });
  return { ok: r.status === 0, out: (r.stdout || r.stderr || '').trim() };
};
const state = (s: string): GrantState => (/active/.test(s) ? 'active' : /pending/.test(s) ? 'pending' : 'none');
/** GitHub's role names; `write` is reported as `push`, `read` as `pull` on older endpoints. */
const permOf = (role: string): Permission | undefined => ({ read: 'read', pull: 'read', triage: 'triage', write: 'write', push: 'write', maintain: 'maintain', admin: 'admin' } as Record<string, Permission>)[role.trim()];

/** The real seam: `gh api` with a token allowed to manage the org's members, teams and repository collaborators. */
export const ghOnboardSeam: OnboardSeam = {
  orgState(org, login) { const r = gh([`orgs/${org}/memberships/${login}`, '--jq', '.state']); return r.ok ? state(r.out) : 'none'; },
  inviteToOrg(org, login) { const r = gh(['-X', 'PUT', `orgs/${org}/memberships/${login}`], { role: 'member' }); return { ok: r.ok, response: r.out.slice(0, 300) }; },
  teamState(org, team, login) { const r = gh([`orgs/${org}/teams/${team}/memberships/${login}`, '--jq', '.state']); return r.ok ? state(r.out) : 'none'; },
  addToTeam(org, team, login) { const r = gh(['-X', 'PUT', `orgs/${org}/teams/${team}/memberships/${login}`], { role: 'member' }); return { ok: r.ok, response: r.out.slice(0, 300) }; },
  repoState(repo, login) {
    for (let page = 1; page <= 10; page++) {
      const r = gh([`repos/${repo}/collaborators?affiliation=direct&per_page=100&page=${page}`, '--jq', '.[] | "\\(.login) \\(.role_name)"']);
      if (!r.ok) throw new Error(`GitHub refused repos/${repo}/collaborators: ${r.out.slice(0, 200)}`);
      const rows = r.out.split('\n').filter(Boolean);
      const mine = rows.find((l) => l.split(' ')[0]!.toLowerCase() === login.toLowerCase());
      if (mine) return permOf(mine.split(' ')[1] ?? '') ?? 'none';
      if (rows.length < 100) break;
    }
    const inv = gh([`repos/${repo}/invitations?per_page=100`, '--jq', '.[].invitee.login']);
    return inv.ok && inv.out.split('\n').some((l) => l.toLowerCase() === login.toLowerCase()) ? 'pending' : 'none';
  },
  addCollaborator(repo, login, permission) { const r = gh(['-X', 'PUT', `repos/${repo}/collaborators/${login}`], { permission }); return { ok: r.ok, response: r.out.slice(0, 300) }; },
};

export interface OnboardPlan { teams: string[]; repos: { repo: string; permission: Permission }[] }
export interface OnboardRecord {
  decision: string;
  by: string;
  startedAt: string;
  completedAt?: string;
  org: GrantState;
  teams: { slug: string; state: GrantState }[];
  repos: { repo: string; permission: Permission; state: Permission | 'pending' | 'none' }[];
}
interface Book { version: 1; people: Record<string, OnboardRecord> }
const file = (root: string): string => join(root, '.onecrew', 'company', 'onboarding.json');
const read = (root: string): Book => readJson<Book>(file(root), { version: 1, people: {} });
export const onboardingOf = (root: string, id: string): OnboardRecord | undefined => read(root).people[id];

/** The steps a person does for themself: they cannot be provisioned or checked from here. */
export const MANUAL_STEPS = [
  'Google Workspace: make their account and add them to the groups your Drive shares with. What they may then open through OneCrew follows from their department and authority: onecrew company drive layout --as <id>.',
  'Claude account: Claude subscriptions are individual, so the person signs up or signs in with their own account.',
  'Personal Project: the person creates a Claude Project for their own work and pastes their own instructions.',
  'Department and initiative Projects: the department lead shares the Project instructions the person should paste.',
  'Claude Code: the person installs it and signs in, then runs onecrew doctor in a clone of a repository they were granted.',
];

export interface OnboardResult {
  done: boolean;
  record: OnboardRecord;
  responses: string[];
  /** Grants GitHub has not confirmed yet: invitations not accepted, or requests GitHub refused. */
  waiting: string[];
  /** Planned grants the scope policy holds below what GitHub will grant. */
  heldBelow: string[];
  manual: string[];
}

const must = (root: string, id: string): Employee => { const e = employees(root).find((x) => x.id === id); if (!e) throw new Error(`no employee ${id}`); return e; };

/**
 * Grants the planned access and reads each grant back. With no plan given, a rerun uses the plan already recorded.
 * `now` is for tests.
 */
export function onboard(root: string, id: string, o: { as?: string; decision?: string; plan?: Partial<OnboardPlan>; now?: string }, seam: OnboardSeam = ghOnboardSeam): OnboardResult {
  const e = must(root, id);
  if (e.status !== 'active') throw new Error(`refused: ${id} is ${e.status}; only an active employee is onboarded`);
  if (!o.as) throw new Error('refused: onboarding grants access; say who you are with --as <your id>');
  const by = verified(root, o.as)!;
  const may = authorityFor(root, 'hiring') ?? [];
  if (!may.includes(by.authority)) throw new Error(`refused: onboarding follows a hiring decision, approved by ${may.join(' or ')}; ${by.employee.id} is ${by.authority}`);
  const decisionId = e.decision ?? o.decision;
  if (e.decision && o.decision && o.decision !== e.decision) throw new Error(`refused: ${id} was added under ${e.decision}, not ${o.decision}`);
  const d = requireDecision(root, decisionId, 'hiring');
  const other = employees(root).find((x) => x.decision === d.id && x.id !== id);
  if (other) throw new Error(`refused: ${d.id} added ${other.id}; each person is onboarded on their own hiring decision`);
  const snap = snapshot(root);
  if (!snap) throw new Error('no org snapshot: import the org first (company people import --org <org>), so the teams are known');

  const book = read(root);
  const before = book.people[id];
  const teams = [...new Set(o.plan?.teams?.length ? o.plan.teams : before?.teams.map((t) => t.slug) ?? [])].sort();
  const repos = o.plan?.repos?.length ? o.plan.repos : before?.repos.map(({ repo, permission }) => ({ repo, permission })) ?? [];
  if (!teams.length && !repos.length) throw new Error(`nothing to grant: name at least one --team or --repo owner/name=<permission>`);
  for (const t of teams) if (!snap.teams.some((x) => x.slug === t)) throw new Error(`no team ${t} in the ${snap.org} snapshot; import the org again if it was made since`);
  for (const r of repos) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(r.repo)) throw new Error(`'${r.repo}' is not owner/name`);
    if (!(r.permission in RANK)) throw new Error(`'${r.permission}' is not a permission (${Object.keys(RANK).join(', ')})`);
  }

  // What the scope policy will let them reach. A direct grant above the cap is refused: onboarding does not create a
  // grant the policy forbids. A team's grants are shared, so a team above the cap is only reported.
  const direct = Object.fromEntries(repos.map((r) => [r.repo, r.permission])) as Record<string, Permission>;
  const directCaps = effectiveAccess(root, e, direct).capped;
  if (directCaps.length) throw new Error(`refused: ${directCaps.map(cappedLine).join('; ')}. Grant no more than the policy allows, or change the policy (company scope policy --access)`);
  const fromTeams: Record<string, Permission> = {};
  for (const t of snap.teams.filter((x) => teams.includes(x.slug))) for (const g of t.repos) if (!fromTeams[g.repo] || RANK[g.permission] > RANK[fromTeams[g.repo]!]) fromTeams[g.repo] = g.permission;
  const heldBelow = effectiveAccess(root, e, fromTeams).capped.map(cappedLine);

  const responses: string[] = [];
  let org = seam.orgState(snap.org, e.login);
  if (org === 'none') { const r = seam.inviteToOrg(snap.org, e.login); responses.push(`org ${snap.org}: ${r.ok ? 'invited' : 'failed'} ${r.response}`.trim()); org = seam.orgState(snap.org, e.login); }
  const teamStates = teams.map((slug) => {
    if (seam.teamState(snap.org, slug, e.login) === 'none') { const r = seam.addToTeam(snap.org, slug, e.login); responses.push(`${slug}: ${r.ok ? 'added' : 'failed'} ${r.response}`.trim()); }
    return { slug, state: seam.teamState(snap.org, slug, e.login) };
  });
  const repoStates = repos.map(({ repo, permission }) => {
    const now = seam.repoState(repo, e.login);
    // A higher grant already held is left alone and reported: onboarding never lowers access someone was given.
    if (now === 'none' || (now !== 'pending' && RANK[now] < RANK[permission])) { const r = seam.addCollaborator(repo, e.login, permission); responses.push(`repo:${repo}: ${r.ok ? `granted ${permission}` : 'failed'} ${r.response}`.trim()); }
    return { repo, permission, state: seam.repoState(repo, e.login) };
  });

  const waiting = [
    ...(org === 'active' ? [] : [`org ${snap.org}: ${org === 'pending' ? `invitation not accepted yet by ${e.login}` : 'not a member'}`]),
    ...teamStates.filter((t) => t.state !== 'active').map((t) => `${t.slug}: ${t.state === 'pending' ? 'waits on the org invitation' : 'not a member'}`),
    ...repoStates.filter((r) => r.state !== r.permission).map((r) => `repo:${r.repo}: ${r.state === 'pending' ? 'invitation not accepted yet' : r.state === 'none' ? 'no access' : RANK[r.state] > RANK[r.permission] ? `already holds ${r.state}, more than the ${r.permission} planned; lower it on GitHub if it should not` : `holds ${r.state}, not ${r.permission}`}`),
  ];
  const at = o.now ?? new Date().toISOString();
  const done = waiting.length === 0;
  const record: OnboardRecord = { decision: d.id, by: by.employee.id, startedAt: before?.startedAt ?? at, ...(done ? { completedAt: before?.completedAt ?? at } : {}), org, teams: teamStates, repos: repoStates };
  writeJsonAtomic(file(root), { ...book, people: { ...book.people, [id]: record } });
  // The snapshot follows what GitHub confirmed, not what was asked.
  const confirmed = teamStates.filter((t) => t.state === 'active').map((t) => t.slug);
  if (confirmed.length) importSnapshot(root, { ...snap, logins: { ...snap.logins, [e.login.toLowerCase()]: e.githubId }, teams: snap.teams.map((t) => (confirmed.includes(t.slug) && !t.members.includes(e.githubId) ? { ...t, members: [...t.members, e.githubId] } : t)) });
  return { done, record, responses, waiting, heldBelow, manual: MANUAL_STEPS };
}

/** `owner/name=permission` from the command line. */
export function parseRepoGrant(s: string): { repo: string; permission: Permission } {
  const [repo, permission = 'read'] = s.split('=');
  if (!repo || !(permission in RANK)) throw new Error(`--repo takes owner/name=<${Object.keys(RANK).join('|')}>, not '${s}'`);
  return { repo, permission: permission as Permission };
}
