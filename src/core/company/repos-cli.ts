import { connect, create, discover, ghSource, guessRole, inventory, links, planConnect, planCreate, reposOf, type RepoRole, type RepoSource } from './repos.ts';
import { actingEmployee, deciding, hasRegistry, resolve } from './people.ts';
import { changeAccess, keepTeamAccess, LEVELS, readAccess, type Change, type Level, type RepoCall } from './repo-access.ts';
import { originRepo } from '../knowledge/scope.ts';

export const REPOS_HELP = `onecrew company repos discover --org <org> [--quick]   list the organization's repositories, the teams that reach each and the start of each README into the inventory; nothing else changes (--quick skips teams and READMEs)
onecrew company repos list|inspect <repo>   the inventory, and one repository with its guessed role
onecrew company repos connect <repo> --to department:<name>|product:<name>|project:<name> [--role source|documentation|restricted] --as <id> [--yes]   without --yes it only shows what would change
onecrew company repos of <department:name|product:name|project:name>   the repositories of a unit, under their current names
onecrew company repos create <name> --org <org> [--public] [--description "<text>"] [--to <unit>] --as <id> [--yes]   private unless --public; without --yes it only shows what would be created
onecrew company repos access [<owner/name>]   who can open and change a repository on GitHub, the company's own unless you name one, and what to close
onecrew company repos access <owner/name> --team <slug>|--person <login>|--everyone --level none|read|write|maintain|admin --as <id> [--yes]   the company owner changes it; without --yes it only shows what would change. --everyone is what each member gets on every repository
A repository is linked by its GitHub id, so a rename changes nothing. No naming convention is required.`;

const flag = (a: string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };

/** `company repos access`: the same reading and the same change as the Server page's Repository access. */
export async function accessCommand(rest: string[], root: string, out: (t: string) => void, call: RepoCall): Promise<number> {
  const main = originRepo(root), repo = rest[0] && !rest[0].startsWith('--') ? rest[0] : main;
  if (!repo) { out('Name the repository as owner/name.'); return 2; }
  const team = flag(rest, 'team'), person = flag(rest, 'person'), everyone = rest.includes('--everyone'), to = flag(rest, 'level') as Level | undefined;
  const a = await readAccess(root, repo, main, call);
  if ([team, person, everyone || undefined].filter((x) => x !== undefined).length === 0) {
    out(`${a.repo}, ${a.private ? 'private' : 'PUBLIC'}. Owners of the organization can always open everything.`);
    out(`every member       ${a.everyone ?? 'GitHub does not say'}`);
    for (const t of a.teams) out(`team ${t.team.padEnd(14)}${t.level.padEnd(10)}${t.people.join(', ')}`);
    for (const p of a.people) out(`${(p.person ?? p.login).padEnd(19)}${p.level}`);
    for (const f of a.findings) out(`! ${f.text}${f.fix ? ` Close it: onecrew company repos access ${a.repo} ${f.fix.kind === 'everyone' ? '--everyone' : `--${f.fix.kind} ${f.fix.who}`} --level none --as <id>` : ''}`);
    return 0;
  }
  if ([team, person, everyone || undefined].filter((x) => x !== undefined).length > 1 || !to || !LEVELS.includes(to)) { out(REPOS_HELP); return 2; }
  const from: Level | undefined = everyone ? a.everyone : team !== undefined ? a.teams.find((t) => t.team === team)?.level ?? 'none' : a.people.find((p) => p.login.toLowerCase() === person!.toLowerCase())?.level ?? 'none';
  if (from === undefined) { out('GitHub does not say what every member gets now: the sign-in must belong to an owner of the organization.'); return 1; }
  const c = { kind: everyone ? 'everyone' : team !== undefined ? 'team' : 'person', who: team ?? person ?? '', from, to } as Change;
  out(`Would change ${everyone ? 'every member, on every repository of the organization' : `${team !== undefined ? `team ${team}` : person} on ${repo}`} from ${from} to ${to}.`);
  const effect = a.findings.find((f) => f.fix?.kind === c.kind && f.fix.who === c.who)?.effect;
  if (effect && to === 'none') out(effect);
  if (!rest.includes('--yes')) { out('Nothing changed. Add --yes --as <id> to confirm.'); return 0; }
  if (hasRegistry(root) && deciding(root, flag(rest, 'as')).authority !== 'company_owner') { out('refused: only a company owner changes who can open a repository'); return 1; }
  out(await changeAccess(root, repo, c, main, call));
  if (team !== undefined) keepTeamAccess(root, repo, team, to);
  return 0;
}

export function reposCommand(rest: string[], root: string, out: (t: string) => void, source: RepoSource = ghSource): number {
  const pos: string[] = [];
  for (let i = 0; i < rest.length; i++) { if (rest[i]!.startsWith('--')) { if (rest[i] !== '--yes' && rest[i] !== '--quick' && rest[i] !== '--public') i++; } else pos.push(rest[i]!); }
  const [sub = 'list', first] = pos;
  try {
    if (sub === 'discover') {
      const org = flag(rest, 'org');
      if (!org) { out(REPOS_HELP); return 2; }
      const r = discover(root, org, source, { quick: rest.includes('--quick') });
      out(`${r.total} repositories in ${org}${r.teams ? `, reached by ${r.teams} teams` : ''}${r.readmes ? `, ${r.readmes} READMEs read for the role guess` : ''}.${r.added.length ? ` New: ${r.added.join(', ')}.` : ''}${r.renamed.length ? ` Renamed: ${r.renamed.join(', ')}.` : ''}${r.gone.length ? ` No longer there: ${r.gone.join(', ')}.` : ''} Nothing was connected or changed.`);
      return 0;
    }
    if (sub === 'list') { const all = inventory(root); for (const r of all) out(`${String(r.id).padEnd(12)} ${r.fullName.padEnd(36)} ${r.private ? 'private' : 'public '} guess: ${guessRole(r).role}`); if (!all.length) out('inventory is empty; run: onecrew company repos discover --org <org>'); return 0; }
    if (sub === 'inspect') {
      const r = inventory(root).find((x) => String(x.id) === first || x.fullName === first);
      if (!r) { out(`no repository ${first ?? ''}`); return 1; }
      const g = guessRole(r);
      out(`${r.fullName} (id ${r.id}) ${r.private ? 'private' : 'public'}${r.archived ? ', archived' : ''}`);
      out(`likely role: ${g.role}, because ${g.because} (a guess; you decide when you connect it)`);
      if (r.teams?.length) out(`teams: ${r.teams.join(', ')}`);
      for (const l of links(root).filter((x) => x.repoId === r.id)) out(`linked to ${l.unit} as ${l.role}, confirmed by ${l.confirmedBy}`);
      return 0;
    }
    if (sub === 'of') { if (!first) { out(REPOS_HELP); return 2; } const rs = reposOf(root, first); for (const r of rs) out(`${r.fullName}  ${r.role}`); if (!rs.length) out(`${first} has no repositories`); return 0; }
    if (sub === 'connect') {
      const unit = flag(rest, 'to');
      if (!first || !unit) { out(REPOS_HELP); return 2; }
      const role = flag(rest, 'role') as RepoRole | undefined;
      const plan = planConnect(root, first, unit, role);
      out(`Would link ${plan.repo.fullName} (id ${plan.repo.id}) to ${plan.unit} as ${plan.role}${role ? '' : ` (guessed: ${plan.guess.because})`}.${plan.warning ? ` Note: ${plan.warning}.` : ''}`);
      if (plan.existing) { out('Already linked.'); return 1; }
      if (!rest.includes('--yes')) { out('Nothing changed. Add --yes --as <id> to confirm.'); return 0; }
      const by = flag(rest, 'as');
      if (!by) { out('--yes needs --as <your id>: the person who confirms.'); return 2; }
      actingEmployee(root, by, 'connecting a repository');
      connect(root, plan, by);
      out('Linked.');
      return 0;
    }
    if (sub === 'create') {
      const org = flag(rest, 'org');
      if (!first || !org) { out(REPOS_HELP); return 2; }
      const desc = flag(rest, 'description'); const unit = flag(rest, 'to');
      const plan = planCreate(root, org, first, { public: rest.includes('--public'), ...(desc ? { description: desc } : {}), ...(unit ? { unit } : {}) });
      out(`Would create ${plan.private ? 'private' : 'PUBLIC'} repository ${org}/${first}${plan.unit ? ` and link it to ${plan.unit} as source` : ''}.${plan.warning ? ` Note: ${plan.warning}.` : ''}`);
      if (!rest.includes('--yes')) { out('Nothing created. Add --yes --as <id> to confirm.'); return 0; }
      const by = flag(rest, 'as');
      if (!by) { out('--yes needs --as <your id>: the person who confirms.'); return 2; }
      if (hasRegistry(root) && !resolve(root, by)) { out(`refused: ${by} is not an active employee in the registry`); return 1; }
      const repo = create(root, plan, by, source);
      out(`Created ${repo.fullName} (id ${repo.id}).`);
      return 0;
    }
  } catch (e) { out((e as Error).message); return 1; }
  out(REPOS_HELP);
  return 2;
}
