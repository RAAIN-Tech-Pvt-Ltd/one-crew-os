/**
 * Offboarding. Revoking access is consequential, so it runs only after an approved, current decision for it (the
 * register in decisions.ts), and a person is `offboarded` only after GitHub itself says they are no longer a member of
 * any of their teams and no longer a direct collaborator on any of the company's repositories (issue 216): the answer is
 * read back, not assumed. Until then they stay `offboarding` and the result lists what is still granted. Their open
 * issues and pull requests pass to the person the decision names, before access is revoked; with no one named they are
 * listed for someone to move. Decisions they authored are never touched; they stay attributed to the employee id.
 * What the company Drive shares with them by name is ended first (offboard-drive.ts), and its outcome decides here too.
 */
import { spawnSync } from 'node:child_process';
import { employees, setStatus, snapshot, importSnapshot, type Employee } from './people.ts';
import { archive, find, isCurrent, list, propose, type Decision } from './decisions.ts';
import type { DriveRevocation } from './offboard-drive.ts';
import { inventory } from './repos.ts';

export interface GitHubSeam {
  /** Removes the login from the team; the response is what the API said. */
  removeMember(org: string, team: string, login: string): { ok: boolean; response: string };
  /** Whether the login is still a member of the team, read from the API. */
  isMember(org: string, team: string, login: string): boolean;
  /** Whether the login is a direct collaborator on the repository (owner/name), read from the API. */
  isCollaborator?(repo: string, login: string): boolean;
  removeCollaborator?(repo: string, login: string): { ok: boolean; response: string };
  /** The open issues and pull requests assigned to the login in the repository. */
  assigned?(repo: string, login: string): number[];
  /** Assigns the issue to `to` and takes `from` off it. */
  reassign?(repo: string, n: number, from: string, to: string): { ok: boolean; response: string };
}

const gh = (args: string[], input?: unknown): { ok: boolean; out: string } => {
  const r = spawnSync('gh', ['api', ...args, ...(input !== undefined ? ['--input', '-'] : [])], { encoding: 'utf8', windowsHide: true, input: input !== undefined ? JSON.stringify(input) : undefined });
  return { ok: r.status === 0, out: (r.stdout || r.stderr || '').trim() };
};
/** Every page of a list, up to 1000 entries, so a long list is not read as its first page alone. */
const pages = (path: string, jq: string): string[] => {
  const out: string[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = gh([`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`, '--jq', jq]);
    if (!r.ok) throw new Error(`GitHub refused ${path}: ${r.out.slice(0, 200)}`);
    const got = r.out.split('\n').filter(Boolean);
    out.push(...got);
    if (got.length < 100) break;
  }
  return out;
};

/** The real seam: `gh api` against the org's team memberships. Needs a token with permission to manage the org's teams. */
export const ghSeam: GitHubSeam = {
  removeMember(org, team, login) {
    const r = spawnSync('gh', ['api', '-X', 'DELETE', `orgs/${org}/teams/${team}/memberships/${login}`], { encoding: 'utf8', windowsHide: true });
    return { ok: r.status === 0, response: (r.stdout || r.stderr || '').trim().slice(0, 300) };
  },
  isMember(org, team, login) {
    const r = spawnSync('gh', ['api', `orgs/${org}/teams/${team}/memberships/${login}`, '--jq', '.state'], { encoding: 'utf8', windowsHide: true });
    return r.status === 0 && /active|pending/.test(r.stdout);
  },
  isCollaborator(repo, login) {
    return pages(`repos/${repo}/collaborators?affiliation=direct`, '.[].login').some((l) => l.toLowerCase() === login.toLowerCase());
  },
  removeCollaborator(repo, login) {
    const r = gh(['-X', 'DELETE', `repos/${repo}/collaborators/${login}`]);
    return { ok: r.ok, response: r.out.slice(0, 300) };
  },
  assigned(repo, login) {
    return pages(`repos/${repo}/issues?state=open&assignee=${encodeURIComponent(login)}`, '.[].number').map(Number);
  },
  reassign(repo, n, from, to) {
    const add = gh(['-X', 'POST', `repos/${repo}/issues/${n}/assignees`], { assignees: [to] });
    if (!add.ok) return { ok: false, response: add.out.slice(0, 300) };
    const off = gh(['-X', 'DELETE', `repos/${repo}/issues/${n}/assignees`], { assignees: [from] });
    return { ok: off.ok, response: off.out.slice(0, 300) };
  },
};

const must = (root: string, id: string): Employee => { const e = employees(root).find((x) => x.id === id); if (!e) throw new Error(`no employee ${id}`); return e; };

/** Records the proposal to offboard; nothing is revoked. A person with the authority approves it with `company decision approve`. */
export function startOffboarding(root: string, id: string, by: { id: string; kind: 'human' | 'agent' }, transferTo?: string): { decisionId: string } {
  const e = must(root, id);
  if (e.status === 'offboarded') throw new Error(`${id} is already offboarded`);
  if (transferTo) must(root, transferTo);
  if (e.authority === 'company_owner' && !employees(root).some((x) => x.id !== id && x.status === 'active' && x.authority === 'company_owner')) {
    throw new Error(`refused: ${id} is the only company owner, and without one nobody could approve anything. Add another owner first`);
  }
  // Asked again with the same person to pass work to, it is the same proposal; with another, the new one replaces it.
  const sources = [`employee:${id}`, ...(transferTo ? [`transfer-to:${transferTo}`] : [])];
  const open = list(root).filter((d) => d.action === 'offboarding' && d.sources[0] === sources[0] && ['proposed', 'approved'].includes(d.status));
  const same = open.find((d) => d.sources.join() === sources.join());
  if (same) return { decisionId: same.id };
  const d = propose(root, { title: `Offboard ${id}${transferTo ? `; work passes to ${transferTo}` : ''}`, action: 'offboarding', sources, by });
  for (const old of open) archive(root, old.id);
  setStatus(root, id, 'offboarding');
  return { decisionId: d.id };
}

export interface OffboardResult {
  done: boolean;
  /** Teams, repositories (`repo:owner/name`) and Drive shares (`drive:<name>`) confirmed gone by asking again. */
  removed: string[];
  stillGranted: string[];
  responses: string[];
  /** Open issues and pull requests (owner/name#n) that passed to the named person, and those still assigned to the leaver. */
  transferred: string[];
  stillAssigned: string[];
  /** What was not checked, and why. */
  notChecked: string[];
}

/** The company's repositories that a direct grant could be on: the inventory and the teams' repositories, live ones only. */
const companyRepos = (root: string, teamRepos: string[]): string[] =>
  [...new Set([...inventory(root).filter((r) => !r.archived).map((r) => r.fullName), ...teamRepos])].sort();

/** The person's offboarding decision, approved and current; nothing is revoked anywhere without it. */
export function approvedOffboarding(root: string, id: string, decisionId: string): Decision {
  const d = find(root, decisionId);
  if (!d || d.action !== 'offboarding' || !d.sources.includes(`employee:${id}`)) throw new Error(`${decisionId} is not the offboarding decision for ${id}`);
  if (!isCurrent(root, d)) throw new Error(`refused: ${decisionId} is not approved (${d.status}); revocation waits for an approval`);
  return d;
}

/**
 * Passes the person's open work on, then revokes their team memberships and direct repository access, once the decision
 * is approved and current, and checks each against the API.
 */
export function completeOffboarding(root: string, id: string, decisionId: string, seam: GitHubSeam = ghSeam, drive?: DriveRevocation): OffboardResult {
  const e = must(root, id);
  const d = approvedOffboarding(root, id, decisionId);
  const snap = snapshot(root);
  if (!snap) throw new Error('no org snapshot: import the org first (company people import), so the teams to revoke are known');
  const toId = d.sources.find((x) => x.startsWith('transfer-to:'))?.slice('transfer-to:'.length);
  const to = toId ? must(root, toId) : undefined;
  if (to && to.status !== 'active') throw new Error(`refused: ${to.id} is ${to.status}; work cannot pass to them. Propose the offboarding again with another --transfer-to`);
  const teams = snap.teams.filter((t) => t.members.includes(e.githubId)).map((t) => t.slug);
  const repos = companyRepos(root, snap.teams.flatMap((t) => t.repos.map((r) => r.repo)));
  const responses: string[] = [...(drive?.responses ?? [])];
  const notChecked = [...(drive?.notChecked ?? ['Google Drive: no company Drive is set up (onecrew company drive setup), so nothing was checked there'])];

  // Open work passes on first, while the person is still visible to the repositories.
  const transferred: string[] = [];
  const stillAssigned: string[] = [];
  if (seam.assigned) {
    for (const repo of repos) {
      for (const n of seam.assigned(repo, e.login)) {
        if (!to || !seam.reassign) { stillAssigned.push(`${repo}#${n}`); continue; }
        const r = seam.reassign(repo, n, e.login, to.login);
        responses.push(`${repo}#${n}: ${r.ok ? `now ${to.login}'s` : 'not reassigned'} ${r.ok ? '' : r.response}`.trim());
        (r.ok ? transferred : stillAssigned).push(`${repo}#${n}`);
      }
    }
  } else notChecked.push('open issues: this GitHub connection cannot list them');

  for (const t of teams) { const r = seam.removeMember(snap.org, t, e.login); responses.push(`${t}: ${r.ok ? 'removed' : 'failed'} ${r.response}`.trim()); }
  const collaborating = seam.isCollaborator ? repos.filter((r) => seam.isCollaborator!(r, e.login)) : [];
  if (!seam.isCollaborator) notChecked.push('direct repository access: this GitHub connection cannot read collaborators');
  for (const repo of collaborating) { const r = seam.removeCollaborator?.(repo, e.login) ?? { ok: false, response: 'cannot remove collaborators' }; responses.push(`repo:${repo}: ${r.ok ? 'removed' : 'failed'} ${r.response}`.trim()); }

  const stillTeams = teams.filter((t) => seam.isMember(snap.org, t, e.login));
  const stillRepos = collaborating.filter((r) => seam.isCollaborator!(r, e.login)).map((r) => `repo:${r}`);
  const removed = [...(drive?.removed ?? []), ...teams.filter((t) => !stillTeams.includes(t)), ...collaborating.map((r) => `repo:${r}`).filter((r) => !stillRepos.includes(r))];
  const stillGranted = [...(drive?.stillShared ?? []), ...stillTeams, ...stillRepos];
  // The snapshot follows what the API confirmed, not what was asked.
  importSnapshot(root, { ...snap, teams: snap.teams.map((t) => (removed.includes(t.slug) ? { ...t, members: t.members.filter((m) => m !== e.githubId) } : t)) });
  const result = { removed, stillGranted, responses, transferred, stillAssigned, notChecked };
  if (stillGranted.length) return { done: false, ...result };
  setStatus(root, id, 'offboarded');
  return { done: true, ...result };
}
