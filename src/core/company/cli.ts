/** `onecrew company decision ...`: the decision register. The acting person is `--as <id>`; a person is human unless `--agent` is given. */
import { reposCommand, REPOS_HELP } from './repos-cli.ts';
import { assetsCommand, ASSETS_HELP } from './assets-cli.ts';
import { scopeCommand, SCOPE_HELP } from './scopes-cli.ts';
import { approvedOffboarding, completeOffboarding, startOffboarding } from './offboard.ts';
import { revokeDrive } from './offboard-drive.ts';
import { onboard, onboardingOf, parseRepoGrant } from './onboard.ts';
import { proveActor } from './signin-rule.ts';
import { actingEmployee, CHANNELS, employees, importSnapshot, resolve, PROFILES, setContact, verified, type Contact, type Profile } from './people.ts';
import { hire } from './hiring.ts';
import { fetchSnapshot, signedInEmployee } from './github-org.ts';
import { connectorCommand, CONNECTOR_HELP } from '../connectors/cli.ts';
import { driveCommand, driveOf, DRIVE_HELP } from '../drive/cli.ts';
import { cappedLine } from './access.ts';
import { proveArgs, setSignInRequired, signInSetting, SIGN_IN_OWNERS } from './signin-rule.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { readFileSync } from 'node:fs';
import { addObjective, objectives, updateObjective } from './objectives.ts';
import { approve, archive, authorities, authorityFile, authorityFor, effective, find, importHistorical, list, propose, reject, supersede, type Actor } from './decisions.ts';

const SIGNIN_HELP = `onecrew company signin status   whether people must prove who they are
onecrew company signin require --as me   from now on every company command, timesheet, leave, me, search, Inbox answer and hub view takes only --as me (${SIGN_IN_OWNERS.join(' or ')}, proven by your GitHub sign-in)
onecrew company signin optional --as me   accept a typed --as <id> again`;

export const COMPANY_SETUP_LINE = 'onecrew company setup [--yes]   set up Company OS step by step: you as owner, your GitHub organization, departments, company knowledge repositories, the sign-in rule, the company Drive and where records live; each part is saved when done, so running it again carries on (--yes only shows where each part stands)';

export const COMPANY_HELP = `${COMPANY_SETUP_LINE}
onecrew company decision propose "<title>" --action <policy|budget|external-communication|hiring|compensation|other> [--artifact <file>] [--source <ref>] --as <id> [--agent]   record a proposal
onecrew company decision approve <id> --reason "<why>" --as <id> [--authority <profile>]   a person with the authority the action needs approves the artifact as it is now
onecrew company decision reject <id> --reason "<why>" --as <id>
onecrew company decision supersede <old> <new>   <new> must be approved and current
onecrew company decision import "<title>" --source <ref> [--action <kind>] --as <id>   a decision found in old text: historical_unverified until a person approves it
onecrew company decision list|show <id>|archive <id>   an approval is shown as stale when its artifact changed after it
An agent (--agent) can propose and import; it never approves or rejects.
onecrew company people contact <id> [--slack <member id>] [--telegram <user id>] [--teams <Entra object id>] [--whatsapp <+number>] --as <id>   who they are in each chat service, so an answer given there is theirs; none forgets it
onecrew company people add <id> --github-id <number> --login <login> --email <email> --department <name> --position <title> --authority <profile> [--manager <id>] [--as <id> --decision <D-id>]
  Once the registry has a company owner, adding a person is hiring: --as must be an active employee who may approve hiring, and --decision an approved hiring decision used for no one else.
onecrew company people list|show <login|id>|import <org-snapshot.json> [--as <id>]
onecrew company people import --org <org> [--as <id>]   read the teams, their members and repositories from GitHub with your gh sign-in
onecrew company people whoami   the employee your GitHub sign-in belongs to
--as me, anywhere --as is taken, is the employee your GitHub sign-in belongs to: GitHub vouches for it, where a typed id is only a record
${SIGNIN_HELP}
onecrew company people onboard <id> --team <slug>... --repo owner/name=<permission>... --as <id> [--decision <D-id>]   grant GitHub org, team and direct repository access on the person's approved hiring decision, read each grant back, and list the steps the person does themself; run it again after they accept the invitations
onecrew company people offboard <id> --as <id> [--transfer-to <id>]   propose it; nothing is revoked
onecrew company people offboard <id> --decision <D-id>   after the decision is approved: pass their open issues to --transfer-to, revoke what the company Drive shares with them by name, the GitHub teams and direct repository access, then check each answer   people are matched by GitHub user id; access comes from the imported teams
${REPOS_HELP.split('\n').map((l) => l.replace(/^onecrew company repos/, 'onecrew company repos')).join('\n')}
${ASSETS_HELP}
${DRIVE_HELP}
${CONNECTOR_HELP}
onecrew company objective add "<title>" --rank <1-99> [--owner <id>] [--due YYYY-MM-DD]   what the company works toward; rank 1 comes first
onecrew company objective list|rank <id> <n>|owner <id> <who|none>|due <id> <YYYY-MM-DD|none>|done <id>|drop <id>   the chief of staff reports shared ranks, past due and no owner
${SCOPE_HELP}
onecrew company authority   who approves each kind of decision here: the defaults, and any action the company file .onecrew/company/authority.json changes
With an employee registry, an approval's authority is the registry's, and --as must be an active employee. Profiles: ${PROFILES.join(', ')}.`;

const flag = (a: string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
const strip = (a: string[]): string[] => { const out: string[] = []; for (let i = 0; i < a.length; i++) { if (a[i]!.startsWith('--')) { if (a[i] !== '--agent') i++; } else out.push(a[i]!); } return out; };

export function companyCommand(args: string[], root: string, out: (t: string) => void, api: GitHubApi = ghApi): number {
  // Setup asks questions, so the terminal runs it (cli.ts and the console); anywhere else it says where to run it.
  if (args[0] === 'setup') { out('onecrew company setup asks questions: run it in a terminal, or add --yes to see where each part stands.'); return 2; }
  if (args[0] === 'signin') return signinCommand(args.slice(1), root, out, api);
  try { args = proveArgs(root, args, api); } catch (e) { out((e as Error).message); return 1; }
  if (args[0] === 'people') return peopleCommand(args.slice(1), root, out, api);
  // Anything that asks the Drive or another service answers later, so runCompany below runs it; here it only prints its help.
  if (args[0] === 'drive') { out(DRIVE_HELP); return 2; }
  if (args[0] === 'connector') { out(CONNECTOR_HELP); return 2; }
  if (args[0] === 'repos') return reposCommand(args.slice(1), root, out);
  if (args[0] === 'assets') { out(ASSETS_HELP); return 2; }
  if (args[0] === 'scope' || args[0] === 'scopes') return scopeCommand(args.slice(1), root, out);
  if (args[0] === 'objective' || args[0] === 'objectives') return objectiveCommand(args.slice(1), root, out);
  if (args[0] === 'authority') return authorityCommand(root, out);
  if (args[0] !== 'decision') { out(COMPANY_HELP); return 2; }
  const rest = args.slice(1);
  const pos = strip(rest);
  const [sub = 'list', first, second] = pos;
  const as = flag(rest, 'as');
  const actor: Actor | undefined = as ? { id: as, kind: rest.includes('--agent') ? 'agent' : 'human', ...(flag(rest, 'authority') ? { authority: flag(rest, 'authority')! } : {}) } : undefined;
  const line = (d: ReturnType<typeof list>[number]): string => `${d.id}  ${effective(root, d).padEnd(21)} ${d.action.padEnd(22)} ${d.title}`;
  try {
    if (sub === 'list') { const all = list(root); for (const d of all) out(line(d)); if (!all.length) out('no decisions recorded'); return 0; }
    if (sub === 'show') {
      const d = first ? find(root, first) : undefined;
      if (!d) { out(`no decision ${first ?? ''}`); return 1; }
      out(line(d)); out(`proposed by ${d.proposedBy} (${d.proposerKind}) at ${d.proposedAt}`);
      if (d.artifact) out(`artifact ${d.artifact}`);
      for (const s of d.sources) out(`source ${s}`);
      if (d.approval) out(`approved by ${d.approval.by}${d.approval.authority ? ` (${d.approval.authority})` : ''} at ${d.approval.at}: ${d.approval.reason}${effective(root, d) === 'stale' ? '   STALE: the artifact changed after this approval' : ''}`);
      if (d.rejection) out(`rejected by ${d.rejection.by}: ${d.rejection.reason}`);
      if (d.supersededBy) out(`superseded by ${d.supersededBy}`);
      return 0;
    }
    if (!actor && ['propose', 'approve', 'reject', 'import'].includes(sub)) { out(`${sub} needs --as <your id>: a decision is never recorded without the person or agent behind it`); return 2; }
    if (sub === 'propose') {
      const action = flag(rest, 'action') ?? 'other';
      if (!first) { out(COMPANY_HELP); return 2; }
      // Read before recording, so a broken company file refuses the proposal instead of failing after it is stored.
      const needs = authorityFor(root, action);
      const d = propose(root, { title: first, action, ...(flag(rest, 'artifact') ? { artifact: flag(rest, 'artifact')! } : {}), sources: rest.flatMap((x, i) => (x === '--source' ? [rest[i + 1]!] : [])), by: actor! });
      out(`${d.id} proposed. ${needs ? `It needs approval by ${needs.join(' or ')}.` : 'It needs a person to approve it.'}`);
      return 0;
    }
    if (sub === 'approve' || sub === 'reject') {
      if (!first) { out(COMPANY_HELP); return 2; }
      const d = (sub === 'approve' ? approve : reject)(root, first, actor!, flag(rest, 'reason') ?? '');
      out(`${d.id} ${d.status}.`);
      return 0;
    }
    if (sub === 'supersede') { if (!first || !second) { out(COMPANY_HELP); return 2; } out(`${supersede(root, first, second).id} superseded by ${second}.`); return 0; }
    if (sub === 'archive') { if (!first) { out(COMPANY_HELP); return 2; } out(`${archive(root, first).id} archived.`); return 0; }
    if (sub === 'import') {
      if (!first || !flag(rest, 'source')) { out(COMPANY_HELP); return 2; }
      const [d] = importHistorical(root, [{ title: first, source: flag(rest, 'source')!, ...(flag(rest, 'action') ? { action: flag(rest, 'action')! } : {}) }], actor!);
      out(`${d!.id} recorded as historical_unverified: no approval is claimed.`);
      return 0;
    }
  } catch (e) { out((e as Error).message); return 1; }
  out(COMPANY_HELP);
  return 2;
}

/** `company signin`: whether people must prove who they are with --as me. */
function signinCommand(rest: string[], root: string, out: (t: string) => void, api: GitHubApi): number {
  const [sub = 'status'] = strip(rest);
  try {
    if (sub === 'status') {
      const s = signInSetting(root);
      const last = s.history[s.history.length - 1];
      out(s.required ? 'Sign-in is required: people name themselves with --as me, which GitHub vouches for; a typed --as <id> is refused. An agent still names itself with --agent.' : 'Sign-in is not required: --as <id> is accepted as a record of who acted, and --as me is the proven form.');
      if (last) out(`${last.required ? 'Turned on' : 'Turned off'} by ${last.by} at ${last.at}.`);
      return 0;
    }
    if (sub === 'require' || sub === 'optional') {
      const s = setSignInRequired(root, sub === 'require', flag(rest, 'as'), api);
      const last = s.history[s.history.length - 1]!;
      out(s.required ? `Sign-in is now required, by ${last.by}. Everyone names themselves with --as me from now on.` : `Sign-in is no longer required, by ${last.by}. --as <id> is accepted again as a record.`);
      return 0;
    }
  } catch (e) { out((e as Error).message); return 1; }
  out(SIGNIN_HELP);
  return 2;
}

/** Who approves each action here, and whether the company file or the default says so. */
function authorityCommand(root: string, out: (t: string) => void): number {
  try {
    const { table, overridden } = authorities(root);
    for (const [action, who] of Object.entries(table)) out(`${action.padEnd(24)} ${who.join(' or ').padEnd(48)} ${overridden.includes(action) ? 'company file' : 'default'}`);
    out(overridden.length ? `The company file is ${authorityFile(root)}.` : `No company file: these are the defaults. To change an action's approvers, write ${authorityFile(root)} as {"version": 1, "actions": {"<action>": ["<profile>"]}}.`);
    return 0;
  } catch (e) { out((e as Error).message); return 1; }
}

function objectiveCommand(rest: string[], root: string, out: (t: string) => void): number {
  const [sub = 'list', first, second] = strip(rest);
  const line = (o: ReturnType<typeof objectives>[number]): string => `${o.id.padEnd(5)} ${o.status.padEnd(8)} rank ${String(o.rank).padEnd(3)} ${o.title}${o.owner ? `  owner ${o.owner}` : '  no owner'}${o.due ? `  due ${o.due}` : ''}`;
  try {
    if (sub === 'list') { const all = objectives(root); for (const o of all) out(line(o)); if (!all.length) out('no objectives; add one: onecrew company objective add "<title>" --rank 1'); return 0; }
    if (sub === 'add') {
      const rank = flag(rest, 'rank');
      if (!first || !rank) { out('usage: onecrew company objective add "<title>" --rank <1-99> [--owner <id>] [--due YYYY-MM-DD]'); return 2; }
      const owner = flag(rest, 'owner'); const due = flag(rest, 'due');
      out(`${line(addObjective(root, { title: first, rank: Number(rank), ...(owner ? { owner } : {}), ...(due ? { due } : {}) }))}`);
      return 0;
    }
    const change: Record<string, () => Parameters<typeof updateObjective>[2]> = {
      rank: () => ({ rank: Number(second) }), owner: () => ({ owner: second! }), due: () => ({ due: second! }),
      done: () => ({ status: 'done' }), drop: () => ({ status: 'dropped' }),
    };
    const make = change[sub];
    if (make && first && (second !== undefined || sub === 'done' || sub === 'drop')) { out(line(updateObjective(root, first, make()))); return 0; }
  } catch (e) { out((e as Error).message); return 1; }
  out(COMPANY_HELP);
  return 2;
}

function peopleCommand(rest: string[], root: string, out: (t: string) => void, api: GitHubApi = ghApi): number {
  const [sub = 'list', first] = strip(rest);
  try {
    if (sub === 'list') { const all = employees(root); for (const e of all) out(`${e.id.padEnd(12)} ${e.status.padEnd(10)} ${e.authority.padEnd(20)} ${e.department.padEnd(14)} ${e.login} (github ${e.githubId})`); if (!all.length) out('no employees; add one: onecrew company people add'); return 0; }
    if (sub === 'show') {
      const r = first ? resolve(root, first) : undefined;
      if (!r) { out(`${first ?? ''} is not an active employee`); return 1; }
      out(`${r.employee.id}: ${r.employee.position}, ${r.department}, ${r.authority}${r.employee.manager ? `, reports to ${r.employee.manager}` : ''}`);
      out(`teams: ${r.teams.join(', ') || 'none imported'}`);
      for (const [repo, p] of Object.entries(r.access)) out(`  ${repo}  ${p}`);
      for (const c of r.capped) out(`  held below GitHub: ${cappedLine(c)}`);
      const ob = onboardingOf(root, r.employee.id);
      if (ob) out(ob.completedAt ? `onboarded ${ob.completedAt.slice(0, 10)} by ${ob.by} under ${ob.decision}` : `onboarding started ${ob.startedAt.slice(0, 10)}; not complete: run onecrew company people onboard ${r.employee.id} --as <id> again once the invitations are accepted`);
      return 0;
    }
    if (sub === 'contact') {
      const given = Object.fromEntries(CHANNELS.flatMap((c) => { const v = flag(rest, c); return v === undefined ? [] : [[c, v === 'none' ? '' : v]]; })) as Contact;
      if (!first || !Object.keys(given).length) { out(`onecrew company people contact <id> [${CHANNELS.map((c) => `--${c} <their id>|none`).join('] [')}] --as <your id>`); return 2; }
      // Whoever sets these ids decides whose answer a chat message is, so it takes the people who run the company's sign-in.
      const by = verified(root, proveActor(root, flag(rest, 'as'), api))!;
      if (!['company_owner', 'system_administrator'].includes(by.authority)) throw new Error(`refused: a person's chat ids are set by a company_owner or system_administrator; ${by.employee.id} is ${by.authority}`);
      const e = setContact(root, first, given);
      out(`${e.id}: ${Object.entries(e.contact ?? {}).map(([c, v]) => `${c} ${v}`).join(', ') || 'no chat ids'}`);
      return 0;
    }
    if (sub === 'onboard') {
      if (!first) { out(COMPANY_HELP); return 2; }
      const all = (n: string): string[] => rest.flatMap((a, i) => (a === `--${n}` && rest[i + 1] ? [rest[i + 1]!] : []));
      const decision = flag(rest, 'decision'); const as = flag(rest, 'as');
      const r = onboard(root, first, { ...(as ? { as } : {}), ...(decision ? { decision } : {}), plan: { teams: all('team'), repos: all('repo').map(parseRepoGrant) } });
      for (const l of r.responses) out(l);
      out(`org: ${r.record.org}`);
      for (const t of r.record.teams) out(`team ${t.slug}: ${t.state}`);
      for (const g of r.record.repos) out(`repo ${g.repo}: ${g.state}${g.state === g.permission ? '' : ` (planned ${g.permission})`}`);
      for (const h of r.heldBelow) out(`held below GitHub by the scope policy: ${h}`);
      for (const w of r.waiting) out(`waiting: ${w}`);
      out('steps the person does themself (not checked here):');
      for (const m of r.manual) out(`  - ${m}`);
      out(r.done ? `${first} is onboarded: GitHub confirmed every grant.` : `${first} is NOT onboarded yet: run this again once GitHub shows every grant.`);
      return r.done ? 0 : 1;
    }
    if (sub === 'offboard') {
      if (!first) { out(COMPANY_HELP); return 2; }
      const decision = flag(rest, 'decision');
      if (!decision) {
        const by = flag(rest, 'as');
        if (!by) { out('offboard needs --as <your id>'); return 2; }
        const { decisionId } = startOffboarding(root, first, { id: by, kind: rest.includes('--agent') ? 'agent' : 'human' }, flag(rest, 'transfer-to'));
        out(`${first} is offboarding; nothing is revoked yet. ${decisionId} needs approval: onecrew company decision approve ${decisionId} --reason "<why>" --as <id>. Then: onecrew company people offboard ${first} --decision ${decisionId}`);
        return 0;
      }
      out('run it as onecrew company people offboard: it asks the company Drive too, so it answers later'); return 2;
    }
    if (sub === 'whoami') { const r = signedInEmployee(root, api); out(`${r.employee.id} (GitHub ${r.employee.login}, id ${r.employee.githubId}): ${r.employee.position}, ${r.department}, ${r.authority}`); return 0; }
    if (sub === 'import') {
      const org = flag(rest, 'org');
      if (!first && !org) { out(COMPANY_HELP); return 2; }
      actingEmployee(root, flag(rest, 'as'), 'importing an org snapshot');
      const snap = org ? fetchSnapshot(org, api) : JSON.parse(readFileSync(first!, 'utf8'));
      importSnapshot(root, snap);
      out(org ? `Org snapshot imported from GitHub: ${snap.teams.length} team${snap.teams.length === 1 ? '' : 's'}, ${Object.keys(snap.logins ?? {}).length} members, ${new Set(snap.teams.flatMap((t: { repos: { repo: string }[] }) => t.repos.map((r) => r.repo))).size} repositories.` : 'Org snapshot imported.');
      return 0;
    }
    if (sub === 'add') {
      const need = (n: string): string => { const v = flag(rest, n); if (!v) throw new Error(`--${n} is required`); return v; };
      if (!first) { out(COMPANY_HELP); return 2; }
      const manager = flag(rest, 'manager');
      const as = flag(rest, 'as'); const decision = flag(rest, 'decision');
      const e = hire(root, { id: first, githubId: Number(need('github-id')), login: need('login'), email: need('email'), department: need('department'), position: need('position'), authority: need('authority') as Profile, ...(manager ? { manager } : {}) }, { ...(as ? { as } : {}), ...(decision ? { decision } : {}) });
      out(`${e.id} added as ${e.authority} in ${e.department}${e.decision ? ` under ${e.decision}` : ''}.`);
      return 0;
    }
  } catch (e) { out((e as Error).message); return 1; }
  out(COMPANY_HELP);
  return 2;
}

/** The approved offboarding: the company Drive first, then the open work, GitHub teams and repositories. */
async function offboard(root: string, id: string, decision: string, out: (t: string) => void): Promise<number> {
  approvedOffboarding(root, id, decision);
  const e = employees(root).find((x) => x.id === id);
  if (!e) throw new Error(`no employee ${id}`);
  const drive = driveOf(root);
  const r = completeOffboarding(root, id, decision, undefined, drive ? await revokeDrive(drive.api, drive.config, e) : undefined);
  for (const l of r.responses) out(l);
  if (r.transferred.length) out(`passed on: ${r.transferred.join(', ')}`);
  if (r.stillAssigned.length) out(`still assigned to ${id}, for someone to move: ${r.stillAssigned.join(', ')}`);
  for (const n of r.notChecked) out(`not checked: ${n}`);
  out(r.done ? `${id} is offboarded: no team membership, direct repository access${drive ? ' or Drive share in their name' : ''} remains.` : `${id} is NOT offboarded: they still have ${r.stillGranted.join(', ')}. Access is not revoked.`);
  return r.done ? 0 : 1;
}

/** Every `onecrew company ...` command, with the sign-in rule applied to --as; setup, which asks questions, runs on its own. */
export async function runCompany(args: string[], root: string, out: (t: string) => void, api: GitHubApi = ghApi): Promise<number> {
  if (args[0] === 'connector') return connectorCommand(args.slice(1), root, { out });
  const decision = args[0] === 'people' && args[1] === 'offboard' ? flag(args, 'decision') : undefined;
  if (!decision && !['drive', 'assets'].includes(args[0] ?? '')) return companyCommand(args, root, out, api);
  try {
    args = proveArgs(root, args, api);
    if (args[0] === 'drive') return await driveCommand(args.slice(1), root, out);
    if (args[0] === 'assets') return await assetsCommand(args.slice(1), root, out, api);
    const id = strip(args)[2];
    if (!id) { out(COMPANY_HELP); return 2; }
    return await offboard(root, id, decision!, out);
  } catch (e) { out((e as Error).message); return 1; }
}
