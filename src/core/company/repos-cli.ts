import { connect, create, discover, ghSource, guessRole, inventory, links, planConnect, planCreate, reposOf, type RepoRole, type RepoSource } from './repos.ts';
import { actingEmployee, hasRegistry, resolve } from './people.ts';

export const REPOS_HELP = `onecrew company repos discover --org <org> [--quick]   list the organization's repositories, the teams that reach each and the start of each README into the inventory; nothing else changes (--quick skips teams and READMEs)
onecrew company repos list|inspect <repo>   the inventory, and one repository with its guessed role
onecrew company repos connect <repo> --to department:<name>|product:<name>|project:<name> [--role source|documentation|restricted] --as <id> [--yes]   without --yes it only shows what would change
onecrew company repos of <department:name|product:name|project:name>   the repositories of a unit, under their current names
onecrew company repos create <name> --org <org> [--public] [--description "<text>"] [--to <unit>] --as <id> [--yes]   private unless --public; without --yes it only shows what would be created
A repository is linked by its GitHub id, so a rename changes nothing. No naming convention is required.`;

const flag = (a: string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };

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
