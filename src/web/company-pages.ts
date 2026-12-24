/**
 * The People and Decisions pages (epic 167). People lists the employee registry as `company people list|show` does:
 * each person's department, position, authority, teams, what they may reach after the scope policy, and whether their
 * onboarding is complete. Decisions lists the register as `company decision list|show` does, with each decision's state
 * (an approval whose artifact changed since is `stale`) and who may approve it, and approves or rejects through the same
 * `approve` and `reject` the terminal calls, so every rule there holds here: an agent never approves, the proposer never
 * approves their own, an auditor never decides, and with a registry the authority is the registry's. Where the company
 * requires the sign-in, the person deciding is this computer's GitHub sign-in, whatever was typed (#215).
 * People are added, teams read from GitHub and onboarding carried out through `hire`, `importSnapshot` and `onboard`, and
 * proposals made through `propose`, so what those refuse is refused here. Email addresses are taken, never shown.
 */
import { cappedLine } from '../core/company/access.ts';
import { approve, AUTHORITY, authorityFor, effective, list, propose, reject } from '../core/company/decisions.ts';
import { fetchSnapshot } from '../core/company/github-org.ts';
import { hire } from '../core/company/hiring.ts';
import { identity } from '../core/company/github-user.ts';
import { ghOnboardSeam, onboard, onboardingOf, parseRepoGrant, type OnboardSeam } from '../core/company/onboard.ts';
import { actingEmployee, employees, importSnapshot, PROFILES, resolve, snapshot, type Profile } from '../core/company/people.ts';
import { tree } from '../core/company/scopes.ts';
import { proveActor, signInRequired } from '../core/company/signin-rule.ts';
import { ghApi, type GitHubApi } from '../core/roles/github.ts';
import type { WebAction } from './server.ts';

export function companyPagesApi(root: string, api: GitHubApi = ghApi, seam: OnboardSeam = ghOnboardSeam): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} is required`); return v.trim(); };
  /** The person deciding: proven by the GitHub sign-in where the company requires it, otherwise the id typed. */
  const actor = (b: Record<string, unknown>): { id: string; kind: 'human'; authority?: string } => {
    const typed = signInRequired(root) ? 'me' : text(b.by, 'by (your employee id)');
    const id = proveActor(root, typed, api)!;
    return { id, kind: 'human', ...(typeof b.authority === 'string' && b.authority ? { authority: b.authority } : {}) };
  };
  const optional = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const lines = (v: unknown): string[] => (typeof v === 'string' ? v.split(/[\n,]/).map((x) => x.trim()).filter(Boolean) : []);
  /** What the forms on the People page offer: only values the actions below accept. */
  const choices = () => {
    const all = employees(root), used = new Set(all.map((e) => e.decision)), snap = snapshot(root);
    return {
      departments: [...new Set([...tree(root).departments.map((d) => d.id), ...all.map((e) => e.department)])].sort(),
      authorities: PROFILES,
      // From the first active owner on, adding a person is hiring: it needs a person who may hire and an approved decision.
      needsDecision: all.some((e) => e.status === 'active' && e.authority === 'company_owner'),
      hiring: list(root).filter((d) => d.action === 'hiring' && effective(root, d) === 'approved' && !used.has(d.id)).map((d) => ({ id: d.id, title: d.title })),
      ...(snap ? { org: snap.org, teams: snap.teams.map((t) => t.slug), importedAt: snap.importedAt } : { teams: [] }),
    };
  };
  return {
    endpoints: {
      people: () => ({
        signInRequired: signInRequired(root),
        choices: choices(),
        people: employees(root).map((e) => {
          const r = resolve(root, e.id);
          const ob = onboardingOf(root, e.id);
          return {
            id: e.id, login: e.login, department: e.department, position: e.position, authority: e.authority, status: e.status,
            ...(e.manager ? { manager: e.manager } : {}),
            teams: r?.teams ?? [],
            access: r?.access ?? {},
            heldBelow: (r?.capped ?? []).map(cappedLine),
            ...(e.decision ? { decision: e.decision } : {}),
            onboarding: ob ? (ob.completedAt ? { done: true, at: ob.completedAt, by: ob.by } : { done: false, since: ob.startedAt }) : null,
          };
        }),
      }),
      decisions: () => ({
        signInRequired: signInRequired(root),
        actions: [...Object.keys(AUTHORITY), 'other'].filter((a, i, all) => all.indexOf(a) === i),
        decisions: list(root).map((d) => ({
          id: d.id, title: d.title, action: d.action, state: effective(root, d),
          proposedBy: d.proposedBy, proposerKind: d.proposerKind, proposedAt: d.proposedAt,
          ...(d.artifact ? { artifact: d.artifact } : {}), sources: d.sources,
          approvers: authorityFor(root, d.action) ?? [],
          ...(d.approval ? { approval: { by: d.approval.by, at: d.approval.at, reason: d.approval.reason, ...(d.approval.authority ? { authority: d.approval.authority } : {}) } } : {}),
          ...(d.rejection ? { rejection: d.rejection } : {}),
          ...(d.supersededBy ? { supersededBy: d.supersededBy } : {}),
        })).reverse(),
      }),
    },
    actions: {
      // A person reaches what their role and team allow from then on, so the browser confirms it.
      'people-add': {
        confirm: true,
        run: (b) => {
          const guarded = choices().needsDecision, login = text(b.login, 'the GitHub username').replace(/^@/, '');
          const by = guarded ? actor(b).id : undefined, manager = optional(b.manager), decision = optional(b.decision);
          const who = identity(login, api);
          const e = hire(root, {
            id: text(b.id, 'an employee id'), githubId: who.id, login: who.login, email: text(b.email, 'an email address'), department: text(b.department, 'a department'),
            position: text(b.position, 'a position'), authority: text(b.authority, 'an authority') as Profile, ...(manager ? { manager } : {}),
          }, { ...(by ? { as: by } : {}), ...(decision ? { decision } : {}) });
          return { said: `${e.id} is added as ${e.position} in ${e.department}${e.decision ? ` under ${e.decision}` : ''}.` };
        },
      },
      // Only reads GitHub; what it replaces is this workspace's copy of the teams.
      'people-import': {
        run: (b) => {
          const org = text(b.org, 'the GitHub organization');
          if (!/^[A-Za-z\d](?:[A-Za-z\d-]{0,38})$/.test(org)) throw new Error(`'${org}' is not a GitHub organization name`);
          if (employees(root).length) actingEmployee(root, actor(b).id, 'importing an org snapshot');
          const s = fetchSnapshot(org, api);
          importSnapshot(root, s);
          return { said: `${s.teams.length} ${s.teams.length === 1 ? 'team' : 'teams'} read from ${org}.` };
        },
      },
      // Invites to the organization and grants access on GitHub, so it is confirmed. Run again, it reads each grant back.
      'people-onboard': {
        confirm: true,
        run: (b) => {
          const id = text(b.id, 'the person'), decision = optional(b.decision), teams = Array.isArray(b.teams) ? b.teams.map(String) : [];
          const r = onboard(root, id, { as: actor(b).id, ...(decision ? { decision } : {}), plan: { teams, repos: lines(b.repos).map(parseRepoGrant) } }, seam);
          return {
            said: r.done ? `${id} is onboarded: GitHub confirmed every grant.` : `${id} is not onboarded yet: run it again once GitHub shows every grant.`,
            lines: [...r.responses, ...r.heldBelow.map((h) => `Held below GitHub by the scope policy: ${h}`), ...r.waiting.map((w) => `Waiting: ${w}`), '', 'Steps the person does themself:', ...r.manual.map((m) => `- ${m}`)],
          };
        },
      },
      'decision-propose': {
        run: (b) => {
          const action = text(b.action, 'what kind of decision it is');
          // Read before recording, so a broken company file refuses the proposal instead of failing after it is stored.
          const needs = authorityFor(root, action), artifact = optional(b.artifact);
          const d = propose(root, { title: text(b.title, 'a title'), action, ...(artifact ? { artifact } : {}), sources: lines(b.sources), by: actor(b) });
          return { said: `${d.id} is proposed. ${needs ? `It needs approval by ${needs.join(' or ')}.` : 'It needs a person to approve it.'}` };
        },
      },
      // Approving is a company decision with consequences (a hire, an offboarding), so the browser must say it means it.
      'decision-approve': { confirm: true, run: (b) => { const id = text(b.id, 'id'); const d = approve(root, id, actor(b), text(b.reason, 'a reason')); return { said: `${d.id} approved by ${d.approval!.by}.` }; } },
      'decision-reject': { run: (b) => { const id = text(b.id, 'id'); const d = reject(root, id, actor(b), text(b.reason, 'a reason')); return { said: `${d.id} rejected by ${d.rejection!.by}.` }; } },
    },
  };
}
