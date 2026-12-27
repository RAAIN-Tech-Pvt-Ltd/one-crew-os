/**
 * The People and Decisions pages (epic 167). People lists the employee registry as `company people list|show` does:
 * each person's department, position, authority, teams, what they may reach after the scope policy, and whether their
 * onboarding is complete. Decisions lists the register as `company decision list|show` does, with each decision's state
 * (an approval whose artifact changed since is `stale`) and who may approve it, and approves or rejects through the same
 * `approve` and `reject` the terminal calls, so every rule there holds here: an agent never approves, the proposer never
 * approves their own, an auditor never decides, and with a registry the authority is the registry's. Where the company
 * requires the sign-in, the person deciding is this computer's GitHub sign-in, whatever was typed.
 * People are added, teams read from GitHub and onboarding carried out through `hire`, `importSnapshot` and `onboard`, and
 * proposals made through `propose`, so what those refuse is refused here. Email addresses are taken, never shown.
 */
import { cappedLine } from '../core/company/access.ts';
import { approve, AUTHORITY, authorityFor, effective, hiresAlone, hiringApprovals, list, propose, reject, setHiringApprovals } from '../core/company/decisions.ts';
import { fetchSnapshot } from '../core/company/github-org.ts';
import { inviteByEmail, syncLine, syncOrg } from '../core/company/github-sync.ts';
import { hire } from '../core/company/hiring.ts';
import { addDepartment, addStandard, changeDepartment, departmentName, departments, misplaced, movePerson, removeDepartment, standardDepartments } from '../core/company/departments.ts';
import { identity } from '../core/company/github-user.ts';
import { ghOnboardSeam, onboard, onboardingOf, parseRepoGrant, type OnboardSeam } from '../core/company/onboard.ts';
import { actingEmployee, employees, hasRegistry, importSnapshot, PROFILES, resolve, snapshot, type Profile } from '../core/company/people.ts';
import { companySettings, setCompanySetting } from '../core/company/settings.ts';
import { proveActor, signInRequired } from '../core/company/signin-rule.ts';
import { ghApi, type GitHubApi } from '../core/roles/github.ts';
import type { WebAction } from './server.ts';
import { suggestDepartment } from '../core/company/department-list.ts';
import { movedLine, moveToCompany, recordsState } from '../core/company/home.ts';
import { teamWork } from '../core/runs/team.ts';

export function companyPagesApi(root: string, api: GitHubApi = ghApi, seam: OnboardSeam = ghOnboardSeam): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} is required`); return v.trim(); };
  /** The person deciding: proven by the GitHub sign-in where the company requires it, otherwise the id typed. */
  const actor = (b: Record<string, unknown>): { id: string; kind: 'human'; authority?: string } => {
    const typed = signInRequired(root) ? 'me' : text(b.by, 'by (your employee id)');
    const id = proveActor(root, typed, api)!;
    return { id, kind: 'human', ...(typeof b.authority === 'string' && b.authority ? { authority: b.authority } : {}) };
  };
  /** Who changes the departments; a company with nobody in it yet has nobody to name, and the change itself refuses when it needs one. */
  const mover = (b: Record<string, unknown>): string | undefined => (signInRequired(root) || (typeof b.by === 'string' && b.by) ? actor(b).id : undefined);
  const optional = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const lines = (v: unknown): string[] => (typeof v === 'string' ? v.split(/[\n,]/).map((x) => x.trim()).filter(Boolean) : []);
  const unlisted = (): { login: string; githubId: number; teams: string[]; /** Where their teams say they belong. */ department?: string }[] => {
    const units = departments(root), snap = snapshot(root), known = new Set(employees(root).map((e) => e.githubId));
    return Object.entries(snap?.logins ?? {}).filter(([, id]) => !known.has(id)).map(([login, githubId]) => ({ login, githubId, teams: snap!.teams.filter((t) => t.members.includes(githubId)).map((t) => t.slug) })).map((u) => { const s = suggestDepartment(units, u); return { ...u, ...(s ? { department: s.id } : {}) }; }).sort((a, b) => a.login.localeCompare(b.login));
  };
  /** What the forms on the People page offer: only values the actions below accept. */
  const choices = () => {
    const all = employees(root), used = new Set(all.map((e) => e.decision)), snap = snapshot(root);
    return {
      departments: departments(root).map((d) => d.id),
      authorities: PROFILES,
      // From the first active owner on, adding a person is hiring: it needs a person who may hire and an approved decision.
      needsDecision: all.some((e) => e.status === 'active' && e.authority === 'company_owner'),
      // Who adds people on their own word, with no decision to wait for: every owner, or the only person who may approve.
      alone: all.filter((e) => hiresAlone(root, e.id)).map((e) => e.id),
      approvals: hiringApprovals(root),
      hiring: list(root).filter((d) => d.action === 'hiring' && effective(root, d) === 'approved' && !used.has(d.id)).map((d) => ({ id: d.id, title: d.title })),
      ...(snap ? { org: snap.org, teams: snap.teams.map((t) => t.slug), importedAt: snap.importedAt } : { teams: [] }),
    };
  };
  return {
    endpoints: {
      people: () => ({
        signInRequired: signInRequired(root),
        choices: choices(),
        departments: departments(root).map((d) => ({ id: d.id, name: d.name, ...(d.lead ? { lead: d.lead } : {}), people: d.people.map((p) => p.id), products: d.products })),
        standard: standardDepartments(root),
        misplaced: misplaced(root),
        // Members of the imported GitHub teams who are not in the registry yet: each is one step from being added and onboarded.
        unlisted: unlisted(),
        people: employees(root).map((e) => {
          const r = resolve(root, e.id);
          const ob = onboardingOf(root, e.id);
          return {
            id: e.id, login: e.login, department: departmentName(root, e.department), position: e.position, authority: e.authority, status: e.status,
            ...(e.manager ? { manager: e.manager } : {}),
            teams: r?.teams ?? [],
            access: r?.access ?? {},
            heldBelow: (r?.capped ?? []).map(cappedLine),
            ...(e.decision ? { decision: e.decision } : {}),
            onboarding: ob ? (ob.completedAt ? { done: true, at: ob.completedAt, by: ob.by } : { done: false, since: ob.startedAt }) : null,
          };
        }),
      }),
      'team-work': (q) => { const days = Number(q.get('days') ?? 30); return teamWork(root, Number.isInteger(days) && days >= 1 && days <= 366 ? days : 30); },
      'company-records': () => recordsState(root),
      'company-settings': () => ({ settings: companySettings(root), signInRequired: signInRequired(root), asksWho: hasRegistry(root), mayChange: true }),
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
          // Teams and repositories chosen on the form: the person is invited to the organization and given them at once.
          const teams = Array.isArray(b.teams) ? b.teams.map(String) : [], repos = lines(b.repos).map(parseRepoGrant);
          const said = `${e.id} is added as ${e.position} in ${departmentName(root, e.department)}${e.decision ? ` under ${e.decision}` : ''}.`;
          if (!teams.length && !repos.length) return { said };
          const r = onboard(root, e.id, { as: actor(b).id, plan: { teams, repos } }, seam);
          return { said: `${said} ${r.done ? 'GitHub confirmed every grant.' : `Onboarding waits: ${r.waiting.join('; ')}.`}` };
        },
      },
      // Files leave this product, so the page asks first; nothing is committed.
      'company-records-move': { confirm: true, run: () => ({ said: movedLine(moveToCompany(root)) }) },
      // Everyone in the company works under these, so the page asks before it saves one.
      'company-setting': { confirm: true, run: (b) => ({ said: setCompanySetting(root, text(b.key, 'the setting'), typeof b.value === 'string' ? b.value : '', mover(b), api) }) },
      'department-add': {
        run: (b) => {
          const lead = optional(b.lead);
          const d = addDepartment(root, { name: text(b.name, 'a name'), ...(lead ? { lead } : {}), people: Array.isArray(b.people) ? b.people.map(String) : [] }, mover(b));
          return { said: `${d.name} is added${d.people.length ? ` with ${d.people.length} ${d.people.length === 1 ? 'person' : 'people'}` : ''}.` };
        },
      },
      'departments-add': {
        run: (b) => {
          const added = addStandard(root, Array.isArray(b.departments) ? b.departments.map(String) : [], mover(b));
          return { said: added.length ? `${added.join(', ')} ${added.length === 1 ? 'is' : 'are'} added.` : 'They are all there already.' };
        },
      },
      // Each to the department their position or GitHub team points to, worked out again now.
      'people-place': {
        run: (b) => {
          const by = mover(b), chosen = Array.isArray(b.people) ? b.people.map(String) : [], to = misplaced(root).filter((m) => chosen.includes(m.id));
          if (!to.length) throw new Error('choose at least one person');
          for (const m of to) movePerson(root, m.id, { department: m.to }, by);
          return { said: `Moved: ${to.map((m) => `${m.id} to ${m.name}`).join(', ')}.` };
        },
      },
      'department-change': {
        run: (b) => ({ said: `${changeDepartment(root, text(b.id, 'the department'), { ...(b.name !== undefined ? { name: text(b.name, 'a name') } : {}), ...(typeof b.lead === 'string' ? { lead: b.lead } : {}) }, mover(b)).name} is saved.` }),
      },
      'department-remove': { confirm: true, run: (b) => ({ said: removeDepartment(root, text(b.id, 'the department'), optional(b.to), mover(b)) }) },
      // One person's department, position or manager, or several people into one department.
      'people-move': {
        run: (b) => {
          const ids = Array.isArray(b.people) ? b.people.map(String) : [text(b.id, 'the person')], by = mover(b), to = optional(b.department), position = optional(b.position);
          if (!ids.length) throw new Error('choose at least one person');
          const missing = ids.find((i) => !employees(root).some((e) => e.id === i && e.status === 'active'));
          if (missing) throw new Error(`no active employee ${missing}`);
          for (const id of ids) movePerson(root, id, { ...(to ? { department: to } : {}), ...(ids.length === 1 && position ? { position } : {}), ...(ids.length === 1 && typeof b.manager === 'string' ? { manager: b.manager } : {}) }, by);
          return { said: ids.length === 1 ? `${ids[0]} is saved.` : `${ids.length} people moved.` };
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
      // Reads the organization, adds the members who are not here yet and onboards those whose teams are known.
      'people-sync': {
        confirm: true,
        run: (b) => {
          const org = text(b.org, 'the GitHub organization');
          const r = syncOrg(root, org, actor(b).id, { byTeam: b.byTeam === true, department: text(b.department, 'a department'), position: text(b.position, 'a position'), authority: text(b.authority, 'an authority') as Profile }, api, seam);
          return { said: syncLine(r) };
        },
      },
      // Someone not in the organization yet: GitHub emails the invitation with the teams chosen.
      'people-invite': {
        confirm: true,
        run: (b) => {
          const snap = snapshot(root);
          const org = optional(b.org) ?? snap?.org ?? text(b.org, 'the GitHub organization');
          const teams = Array.isArray(b.teams) ? b.teams.map(String) : [];
          return { said: inviteByEmail(root, org, text(b.email, 'an email address'), actor(b).id, { department: text(b.department, 'a department'), position: text(b.position, 'a position'), authority: text(b.authority, 'an authority') as Profile }, { teams, repos: lines(b.repos) }, api) };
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
      // Whether one owner is enough to hire, or it takes two people.
      'hiring-rule': {
        confirm: true,
        run: (b) => {
          const n = text(b.approvals, 'the number of people a hire needs');
          if (n !== '1' && n !== '2') throw new Error('a hire needs 1 or 2 people');
          setHiringApprovals(root, n === '1' ? 1 : 2, actor(b).id);
          return { said: n === '1' ? 'Any one company owner may now add people.' : 'A hire now needs two people: one proposes it and another approves it.' };
        },
      },
      'decision-propose': {
        run: (b) => {
          const action = text(b.action, 'the kind of decision');
          // Read before recording, so a broken company file refuses the proposal instead of failing after it is stored.
          const needs = authorityFor(root, action), artifact = optional(b.artifact);
          const d = propose(root, { title: text(b.title, 'a title'), action, ...(artifact ? { artifact } : {}), sources: lines(b.sources), by: actor(b) });
          return { said: `${d.id} is proposed. ${needs ? `It needs approval by ${needs.map((n) => n.replace(/[_-]/g, ' ')).join(' or ')}.` : 'It needs a person to approve it.'}` };
        },
      },
      // Approving is a company decision with consequences (a hire, an offboarding), so the browser must say it means it.
      'decision-approve': { confirm: true, run: (b) => { const id = text(b.id, 'id'); const d = approve(root, id, actor(b), text(b.reason, 'a reason')); return { said: `${d.id} approved by ${d.approval!.by}.` }; } },
      'decision-reject': { run: (b) => { const id = text(b.id, 'id'); const d = reject(root, id, actor(b), text(b.reason, 'a reason')); return { said: `${d.id} rejected by ${d.rejection!.by}.` }; } },
    },
  };
}
