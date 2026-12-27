/**
 * `onecrew company setup`: Company OS in one guided pass. It walks the parts a company sets up once, in the order they
 * depend on each other: the owner, the GitHub organization, departments, the repositories that hold company knowledge,
 * the sign-in rule, the company Drive and where records live.
 *
 * Each part reads what is already recorded first and offers only what is missing, so running it again carries on where
 * the last run stopped and never asks twice for what is done. Every write is one the matching `onecrew company ...`
 * command already makes, through the same function, so every rule of those commands holds here too. GitHub is only
 * read; the one outside write is creating missing folders in the company's Drive, and that is asked separately.
 * `onecrew setup` offers this as its Company OS step; `--yes` only reports where each part stands.
 */
import { execFileSync } from 'node:child_process';
import { DEFAULTS as STORAGE_DEFAULTS, readPlan, savePlan, type Mode as StorageMode } from '../storage/plan.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import type { DriveApi } from '../drive/api.ts';
import { connect as connectDrive } from '../drive/cli.ts';
import { setUp } from '../drive/company-drive.ts';
import { structureOf } from '../drive/grants.ts';
import { readConfig, writeConfig } from '../drive/layout.ts';
import { fetchSnapshot, signedIn } from './github-org.ts';
import { hire } from './hiring.ts';
import { STANDARD } from './department-list.ts';
import { addStandard, departmentName, standardDepartments, USUAL } from './departments.ts';
import { employees, importSnapshot, snapshot, type Employee } from './people.ts';
import { moveRecords } from './records.ts';
import { connect as linkRepo, discover, ghSource, guessRole, inventory, links, planConnect, type RepoSource } from './repos.ts';
import { applyImport, planImport } from './scopes-import.ts';
import { addUnit, answer, projectOf, repoFromRemote, tree } from './scopes.ts';
import { kindOf, productId, suggestProduct } from './filing.ts';
import { loadCompany } from './identity.ts';
import type { RepoInfo } from './repos.ts';
import { setSignInRequired, signInSetting, SIGN_IN_OWNERS } from './signin-rule.ts';
import type { SetupEvent, SetupForm, SetupState } from '../setup-show.ts';

export interface CompanySetupIO {
  say: (text: string) => void;
  /** `key` names the question, so tests and scripted runs answer it without depending on wording. Empty takes the default. */
  ask: (question: string, key: string, form?: SetupForm) => Promise<string>;
  /** What a page draws its parts from. Absent in a terminal, which reads the printed words. */
  show?: (e: SetupEvent) => void;
  /** GitHub as the person signed in here. Absent uses `gh`. */
  api?: GitHubApi;
  /** Where repositories are listed from. Absent uses `gh`. */
  repos?: RepoSource;
  /** The company Drive. Absent connects the Google Drive named by ONECREW_DRIVE_KEY, or reports that none is connected. */
  drive?: () => DriveApi | undefined;
  /** On a company server: what a computer does with files and commands is done on its pages. */
  hosted?: boolean;
}

export interface CompanySetupOptions {
  root: string;
  /** Report where each part stands and change nothing. */
  yes: boolean;
  /** Go through this part alone, from 1; the others are only read. */
  only?: number;
}

/** What each part ended as, in the order asked: done, set up now, skipped, or left with the command that finishes it. */
export interface PartResult { part: string; state: SetupState; note: string }

export const PARTS = ['You, the company owner', 'Your GitHub organization', 'Departments, products and projects', 'Company knowledge repositories', 'Signing in', 'Company Google Drive', 'Where company records live'] as const;

/** The person left; what was done before is kept. */
class Stop extends Error {}

const RULE = '─'.repeat(64);
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 63);

export async function runCompanySetup(io: CompanySetupIO, o: CompanySetupOptions): Promise<PartResult[]> {
  const api = io.api ?? ghApi;
  const root = o.root;
  const results: PartResult[] = [];
  let at = 0;
  /** Nothing is asked or changed: the whole run only reports, or this is not the part that was opened. */
  const reading = (): boolean => o.yes || (o.only !== undefined && at !== o.only);
  const say = (text: string): void => { if (o.yes || !reading()) io.say(text); };
  type Page = { path: string; label: string };
  const done = (part: string, state: SetupState, note: string, more: { command?: string; page?: Page } = {}) => {
    results.push({ part, state, note });
    io.show?.({ ended: at, state, note, ...more });
    say(`  ${state === 'done' ? 'Already set up' : state === 'set' ? 'Set up' : state === 'skipped' && !o.yes ? 'Skipped' : 'Not set up yet'}: ${note}`);
    if (more.command) say(`  Command: ${more.command}`);
  };
  const ask = async (q: string, key: string, fallback = '', form?: SetupForm): Promise<string> => {
    if (reading()) return fallback;
    const a = (await io.ask(q, key, form)).trim();
    if (/^(quit|exit)$/i.test(a)) throw new Stop();
    return a || fallback;
  };
  const yesNo = async (q: string, key: string, def: boolean, help?: string): Promise<boolean> => {
    if (reading()) return false;
    for (let tries = 0; tries < 3; tries++) {
      const a = (await ask(`${q} (y/n, Enter = ${def ? 'yes' : 'no'}) `, key, '', { label: q.trim(), kind: 'yesno', value: def ? 'y' : 'n', ...(help ? { help } : {}) })).toLowerCase();
      if (!a) return def;
      if (/^(y|yes)$/.test(a)) return true;
      if (/^(n|no)$/.test(a)) return false;
      say('  Please type y or n.');
    }
    return def;
  };
  const head = (n: number, why: string) => {
    at = n;
    if (!reading() || o.yes) io.show?.({ part: n, titles: PARTS, why: why.replace(/\n/g, ' '), saves: 'each' });
    say(`\n${RULE}\nCompany OS ${n} of ${PARTS.length}: ${PARTS[n - 1]}\n${why}\n${RULE}`);
  };

  if (o.only === undefined) {
    say(`\nCompany OS setup\n${RULE}`);
    say(`${PARTS.length} parts. Each one is saved as soon as it is done, and a part that is already set up is only shown.`);
    say(o.yes ? 'Nothing is changed in this run: it only shows where each part stands.' : 'Press Enter to accept the suggestion or skip a part. Type quit to stop; what is done stays done.');
  }

  try {
    // 1 -------------------------------------------------------------------------------------------------------------
    head(1, 'The person who sets the company up. People are matched by their GitHub account, so your\nGitHub sign-in on this computer is used to say who you are.');
    let gh: { id: number; login: string } | undefined;
    try { gh = signedIn(api); } catch { gh = undefined; }
    const owner = employees(root).find((e) => e.status === 'active' && e.authority === 'company_owner');
    let me: Employee | undefined = gh ? employees(root).find((e) => e.status === 'active' && e.githubId === gh!.id) : undefined;
    if (owner) {
      done(PARTS[0], 'done', `${owner.id} (GitHub ${owner.login}) is the company owner${me ? `; you are ${me.id}` : ''}.`, { page: { path: '/people', label: 'Open People' } });
      if (!me && !gh) say('  GitHub is not signed in here, so the parts that act as you are skipped. Sign in with: gh auth login');
      else if (!me) say(`  Your GitHub sign-in (${gh!.login}) is not in the registry, so the parts that act as you are skipped. Ask the owner to add you.`);
    } else if (!gh) {
      done(PARTS[0], 'left', 'GitHub is not signed in on this computer, and people are matched by it. Sign in, then come back to this part.', { command: 'gh auth login' });
    } else if (await yesNo(`  Add yourself (GitHub ${gh.login}) as the company owner?`, 'company:owner', true, 'The owner may add people, approve decisions and change every setting.')) {
      const id = await ask(`  Your short id, used wherever a person is named (Enter = ${gh.login.toLowerCase()}) `, 'company:owner-id', gh.login.toLowerCase(), { label: 'Your short id', help: 'Used wherever a person is named, such as in approvals.', kind: 'text', value: gh.login.toLowerCase() });
      const email = await askEmail(ask, say, gitEmail(root));
      const department = await ask('  Your department, such as Leadership or Engineering (Enter = Leadership) ', 'company:owner-department', 'leadership', { label: 'Your department', kind: 'choice', options: STANDARD.map((s) => ({ value: s.id, label: s.name, note: s.about })) });
      const position = await ask('  Your position, such as CEO or founder (Enter = Owner) ', 'company:owner-position', 'Owner', { label: 'Your position', help: 'Such as CEO or founder.', kind: 'text', value: 'Owner' });
      if (!email) done(PARTS[0], 'left', 'no email address was given, so you were not added.', { command: `onecrew company people add ${id} --github-id ${gh.id} --login ${gh.login} --email <email> --department ${department} --position ${position} --authority company_owner` });
      else {
        try {
          me = hire(root, { id, githubId: gh.id, login: gh.login, email, department, position, authority: 'company_owner' });
          done(PARTS[0], 'set', `${me.id} added as the company owner in ${departmentName(root, me.department)}. From now on, adding a person is a hire with an approved decision.`);
        } catch (e) { done(PARTS[0], 'left', `${(e as Error).message}.`, { command: 'onecrew company people add' }); }
      }
    } else done(PARTS[0], 'skipped', 'the company has no owner yet, so nobody can approve anything.', { command: 'onecrew company people add <id> ... --authority company_owner' });

    // Once the registry has people, each change below is made as an employee; with nobody to act as, it is skipped.
    const actor = me?.id;
    const needsActor = (what: string): boolean => {
      if (!employees(root).length || actor) return false;
      say(`  Skipped: ${what} is made as an employee, and your GitHub sign-in is not one.`);
      return true;
    };

    // 2 -------------------------------------------------------------------------------------------------------------
    head(2, 'Your people, teams and repositories, read from GitHub. This only reads; GitHub is not changed.');
    const snap = snapshot(root);
    const suggestion = originOwner(root);
    // Teams kept from another computer can come without the list of repositories, which parts 3 and 4 need.
    if (snap && !inventory(root).length && !reading() && !needsActor('reading the repositories') && await yesNo(`  The teams of ${snap.org} are here and its repositories are not. Read them now?`, 'company:repos', true, 'The next parts file them under your departments and products.')) {
      try {
        const r = discover(root, snap.org, io.repos ?? ghSource);
        done(PARTS[1], 'set', `${snap.teams.length} team(s) and ${r.total} repositories read from ${snap.org}.`);
      } catch (e) { done(PARTS[1], 'left', `${(e as Error).message}.${io.hosted ? ' Connect GitHub on the Connections page, then come back to this part.' : ''}`, io.hosted ? { page: { path: '/connections?tab=company', label: 'Connect GitHub' } } : { command: `onecrew company repos discover --org ${snap.org}` }); }
    } else if (snap) done(PARTS[1], 'done', `${snap.org} read ${snap.importedAt.slice(0, 10)}: ${snap.teams.length} team(s), ${inventory(root).length} repositories.`, { command: `onecrew company people import --org ${snap.org} reads it again`, page: { path: '/people', label: 'Sync with GitHub' } });
    else if (needsActor('reading the organization')) done(PARTS[1], 'left', 'someone in the company reads it.', { command: 'onecrew company people import --org <org> --as <id>' });
    else {
      const org = await ask(`  The GitHub organization, as in github.com/<organization> (Enter = ${suggestion ?? 'skip'}; skip = not now) `, 'company:org', suggestion ?? '', { label: 'What is it called on GitHub?', help: 'The name in github.com/<name>.', kind: 'text', ...(suggestion ? { value: suggestion } : {}), skip: { value: 'skip', label: 'Not now' } });
      if (!org || /^skip$/i.test(org)) done(PARTS[1], 'skipped', 'your teams and repositories are not known here yet.', { command: 'onecrew company people import --org <org>, then onecrew company repos discover --org <org>' });
      else if (!(await yesNo(`  Read the teams, members and repositories of ${org} now?`, 'company:import', true))) done(PARTS[1], 'skipped', 'your teams and repositories are not known here yet.', { command: `onecrew company people import --org ${org}` });
      else {
        try {
          const s = fetchSnapshot(org, api);
          importSnapshot(root, s);
          const r = discover(root, org, io.repos ?? ghSource);
          done(PARTS[1], 'set', `${s.teams.length} team(s), ${Object.keys(s.logins ?? {}).length} member(s) and ${r.total} repositories read from ${org}.`);
        } catch (e) { done(PARTS[1], 'left', `${(e as Error).message}.`, io.hosted ? { page: { path: '/connections?tab=company', label: 'Connect GitHub' } } : { command: `onecrew company people import --org ${org}` }); }
      }
    }

    // 3 -------------------------------------------------------------------------------------------------------------
    head(3, 'A department is a group your people belong to. A product is something the company makes, filed under a\ndepartment. A project is a product\'s repository.');
    const notes: string[] = [];
    // A company that has recorded one department or none is offered the usual ones; what it has settled is left alone.
    const missing = standardDepartments(root).filter((s) => s.usual && !s.there);
    if (tree(root).departments.length <= 1 && missing.length && !needsActor('adding departments')) {
      say(`  The usual departments: ${missing.map((s) => s.name).join(', ')}`);
      if (await yesNo('  Add them? You can close or rename any of them later.', 'company:usual-departments', true, `${missing.map((s) => `${s.name}: ${s.about}`).join('. ')}.`)) { const made = addStandard(root, USUAL, actor); if (made.length) notes.push(`${made.length} usual departments added.`); }
    }
    const plan = planImport(root);
    const have = tree(root);
    let command: string | undefined;
    let state: PartResult['state'] = 'skipped';
    if (!plan.departments.length && !plan.projects.length) {
      const n = have.implicit ? 0 : have.departments.length;
      if (n) { state = notes.length ? 'set' : 'done'; notes.push(`${n} department(s) recorded.`); command = 'onecrew company scope add department <id> --name "<name>"'; }
      else { notes.push('nothing to add yet: people and repositories come first.'); command = 'onecrew company scope add department <id>'; }
    } else {
      const adds = [...plan.departments.map((d) => `department ${d}`), ...plan.projects.map((p) => `project ${p.id} (in ${p.product})`)].join(', ');
      say(`  From your people and repositories, to add: ${adds}`);
      if (await yesNo('  Add them?', 'company:departments', true, `From your people and repositories: ${adds}.`)) {
        const r = applyImport(root, plan);
        state = 'set';
        notes.push(`${r.departments} department(s) and ${r.projects} project(s) added.`);
      } else { notes.push(reading() ? `to add from your people and repositories: ${adds}.` : 'nothing was added.'); command = 'onecrew company scope import --apply'; }
    }

    // Each repository is the code of a product. The company OS and the repositories that hold documents are not, and are
    // dealt with in part 4. The proposal is a guess, shown as one: a product is made only for what the person accepts.
    const orgOwner = snap?.org ?? originOwner(root);
    const osName = orgOwner ? ((): string | null => { const at = loadCompany(orgOwner)?.os; return at ? at.split(/[\\/]/).pop()! : null; })() : null;
    const infoOf = (name: string): RepoInfo => inventory(root).find((r) => r.fullName.toLowerCase() === name.toLowerCase()) ?? { id: 0, fullName: name, private: true };
    const open = planImport(root).questions.map((q) => infoOf(q.repo));
    const code = open.filter((r) => kindOf(r, osName) === 'code');
    const aside = open.filter((r) => kindOf(r, osName) !== 'code');
    if (aside.length) say(`  Not products, so not asked here (part 4 covers them): ${aside.map((r) => `${r.fullName}${kindOf(r, osName) === 'company-os' ? ' (your company OS)' : ''}`).join(', ')}`);
    if (code.length && !reading() && !needsActor('filing a repository under a product') && (actor ?? gh)) {
      const known = orgOwner ? loadCompany(orgOwner)?.products.map((x) => x.name) ?? [] : [];
      const names = code.map((r) => r.fullName.split('/').pop()!);
      const proposal = code.map((r) => suggestProduct(r.fullName.split('/').pop()!, known, names));
      say('\n  Each of these repositories is the code of a product. Proposed:');
      code.forEach((r, i) => say(`    ${String(i + 1).padStart(2)}) ${r.fullName.padEnd(36)} product: ${proposal[i]}`));
      const typed = (await ask('  Enter = file them like this. Numbers such as 2,4 = change those. skip = decide later: ', 'company:products', '', {
        label: 'Which product is each repository the code of?', help: 'A guess from their names. Change a name, or empty it to leave that repository out.', kind: 'names',
        options: code.map((r, i) => ({ value: String(i + 1), label: r.fullName, note: proposal[i]! })), skip: { value: 'skip', label: 'Decide later' },
      })).toLowerCase();
      if (typed !== 'skip') {
        // A page names what changed at once, as 2=shop, and 2= to leave one out.
        for (const [, n, name] of typed.matchAll(/(?:^|[\s,])(\d+)=([^\s,]*)/g)) if (code[Number(n) - 1]) proposal[Number(n) - 1] = name ? productId(name) : '';
        for (const n of [...new Set(typed.split(/[\s,]+/).filter(Boolean).map(Number).filter((x) => Number.isInteger(x) && x >= 1 && x <= code.length))]) {
          const a = await ask(`  Product for ${code[n - 1]!.fullName} (Enter = ${proposal[n - 1]}; type a name, or skip to leave it out): `, `company:product:${n}`, '', { label: `Product for ${code[n - 1]!.fullName}`, kind: 'text', value: proposal[n - 1]!, skip: { value: 'skip', label: 'Leave it out' } });
          proposal[n - 1] = /^skip$/i.test(a) ? '' : a ? productId(a) : proposal[n - 1]!;
        }
        // Products sit under a department. With one there is nothing to choose; with several the person says which.
        const depts = tree(root).departments.map((d) => d.id);
        let home = depts.length === 1 ? depts[0]! : '';
        if (depts.length === 1) say(`  Products are filed under a department; ${home} is the only one so far.`);
        for (let tries = 0; !home && depts.length > 1 && tries < 3; tries++) {
          const a = (await ask(`  Which department do these products belong to? (${depts.join(', ')}${depts.includes('engineering') ? '; Enter = engineering' : ''}) `, 'company:product-department', depts.find((d) => d === 'engineering') ?? '', { label: 'Which department do these products belong to?', kind: 'choice', options: depts.map((d) => ({ value: d, label: departmentName(root, d) })) })).replace(/^department:/, '');
          if (depts.includes(a)) home = a; else say(`  "${a}" is not one of the departments above.`);
        }
        if (!home) { notes.push('products were not made: there is no department to file them under.'); command = 'onecrew company scope add department <id>'; }
        else {
          const by = actor ?? gh!.login;
          let made = 0;
          for (const [i, r] of code.entries()) {
            const product = proposal[i];
            if (!product) continue;
            try {
              if (!tree(root).products.some((x) => x.id === product)) { addUnit(root, 'product', product, { parent: home }); made++; }
              answer(root, r.fullName, product, by);
            } catch (e) { say(`  ${r.fullName}: ${(e as Error).message}`); }
          }
          const r = applyImport(root, planImport(root));
          state = 'set';
          notes.push(`${made} product(s) made and ${r.projects} repositor${r.projects === 1 ? 'y' : 'ies'} filed under them.`);
        }
      }
    }
    const unfiled = planImport(root).questions.filter((q) => kindOf(infoOf(q.repo), osName) === 'code');
    if (unfiled.length) { notes.push(`${unfiled.length} repositor${unfiled.length === 1 ? 'y is' : 'ies are'} not filed under a product yet.`); command = 'onecrew company scope answer <owner/name> <product> --as <id>, then onecrew company scope import --apply'; }
    done(PARTS[2], state, notes.join(' '), { ...(command ? { command } : {}), page: { path: '/people', label: 'Departments' } });

    // 4 -------------------------------------------------------------------------------------------------------------
    head(4, 'The repositories that hold how the company works: your company OS, handbook, policies, guides, decisions.\nEach is filed under a department, so that department\'s access rules apply to it.');
    const linked = new Set(links(root).map((l) => l.repoId));
    const filed = tree(root);
    // A product's code is filed in part 3; what is left here is what could hold company knowledge.
    const docs = inventory(root).filter((r) => !r.archived && !linked.has(r.id) && !projectOf(filed, r.fullName))
      .sort((a, b) => Number(kindOf(b, osName) === 'company-os') - Number(kindOf(a, osName) === 'company-os') || Number(kindOf(b, osName) === 'knowledge') - Number(kindOf(a, osName) === 'knowledge'));
    const already = links(root).filter((l) => l.role === 'documentation');
    if (!inventory(root).length) done(PARTS[3], 'skipped', 'no repositories are known yet: read your organization in part 2 first.', { command: 'onecrew company repos discover --org <org>' });
    else if (already.length || !docs.length) done(PARTS[3], already.length ? 'done' : 'skipped', `${already.length} repositor${already.length === 1 ? 'y holds' : 'ies hold'} company knowledge${docs.length ? `; ${docs.length} more not linked` : ''}.`, { command: 'onecrew company repos connect <repo> --to department:<name> --role documentation --as <id> --yes' });
    else if (reading() || needsActor('linking a repository') || !(actor ?? gh)) done(PARTS[3], 'left', `${docs.length} repositor${docs.length === 1 ? 'y' : 'ies'} could hold company knowledge.`, { command: 'onecrew company repos connect <repo> --to department:<name> --role documentation --as <id> --yes' });
    else {
      const label = (r: RepoInfo): string => ({ 'company-os': 'your company OS', knowledge: `looks like ${guessRole(r).role === 'restricted' ? 'restricted records' : 'documents'} (a guess)`, code: 'looks like code, not filed under a product' })[kindOf(r, osName)];
      say('  Repositories not linked yet:');
      docs.forEach((r, i) => say(`    ${String(i + 1).padStart(2)}) ${r.fullName.padEnd(36)} ${label(r)}`));
      // Preselected: the company OS, and what reads as documents (a guess, said as one). Code is never preselected.
      const def = docs.map((r, i) => (kindOf(r, osName) === 'code' ? '' : String(i + 1))).filter(Boolean).join(',');
      const typed = await ask(`  Which hold company knowledge? Numbers such as 1,3 (Enter = ${def || 'none'}; none = skip) `, 'company:knowledge', def, {
        label: 'Which repositories hold how the company works?', help: 'Such as a handbook, policies or decisions. The ticked ones look like it.', kind: 'checks', value: def, none: 'none',
        options: docs.map((r, i) => ({ value: String(i + 1), label: r.fullName, note: label(r) })),
      });
      const picked = /^none$/i.test(typed) ? [] : [...new Set(typed.split(/[\s,]+/).filter(Boolean).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= docs.length))].map((n) => docs[n - 1]!);
      if (!picked.length) done(PARTS[3], 'skipped', 'none was linked.', { command: 'onecrew company repos connect <repo> --to department:<name> --role documentation --as <id> --yes' });
      else {
        const units = tree(root).departments.map((d) => `department:${d.id}`);
        let target = units.length === 1 ? units[0]! : '';
        if (units.length === 1) say(`  They are filed under ${target}, the only department so far; its access rules apply.`);
        for (let tries = 0; !target && units.length > 1 && tries < 3; tries++) {
          const unit = await ask(`  Which department should hold them? Its access rules apply to them. (${units.join(', ')}${units.includes('department:leadership') ? '; Enter = department:leadership' : ''}) `, 'company:knowledge-unit', units.find((u) => u === 'department:leadership') ?? '', { label: 'Which department should hold them?', help: 'Its access rules then apply to them.', kind: 'choice', options: units.map((u) => ({ value: u, label: departmentName(root, u.replace('department:', '')) })) });
          const candidate = unit.includes(':') ? unit : `department:${slug(unit)}`;
          if (units.includes(candidate)) target = candidate; else say(`  "${unit}" is not one of the departments above.`);
        }
        const made: string[] = [];
        if (target) for (const r of picked) {
          try { const p = planConnect(root, String(r.id), target, 'documentation'); if (!p.existing) { linkRepo(root, p, actor ?? gh!.login); made.push(r.fullName); } } catch (e) { say(`  ${r.fullName}: ${(e as Error).message}`); }
        }
        done(PARTS[3], made.length ? 'set' : 'left', made.length ? `${made.join(', ')} linked to ${target} as company knowledge.` : target ? 'nothing was linked.' : 'there is no department to file them under.', made.length ? {} : { command: target ? 'onecrew company repos connect' : 'onecrew company scope add department <id>, then onecrew company repos connect' });
      }
    }

    // 5 -------------------------------------------------------------------------------------------------------------
    head(5, 'Whether people must prove who they are. When it is on, everyone is checked against\ntheir GitHub account, and a typed name is refused.');
    let rule: ReturnType<typeof signInSetting> | undefined;
    try { rule = signInSetting(root); } catch (e) { say(`  ${(e as Error).message}`); }
    if (rule?.required) done(PARTS[4], 'done', 'everyone signs in with GitHub.', { command: 'onecrew company signin status' });
    else if (!me || !(SIGN_IN_OWNERS as readonly string[]).includes(me.authority)) done(PARTS[4], 'skipped', `only a ${SIGN_IN_OWNERS.join(' or ').replace(/_/g, ' ')} signed in with GitHub turns it on.`, { command: 'onecrew company signin require --as me' });
    else if (await yesNo('  Require everyone to sign in with GitHub from now on? Recommended once everyone is added.', 'company:signin', false, io.hosted ? 'This server always asks for it. The rule is for commands people run on their own computers.' : 'It can be turned off again.')) {
      try { setSignInRequired(root, true, 'me', api); done(PARTS[4], 'set', 'sign-in is now required.', { command: 'onecrew company signin optional --as me turns it off' }); } catch (e) { done(PARTS[4], 'left', (e as Error).message); }
    } else done(PARTS[4], 'skipped', 'a typed name is accepted as a record on people\'s computers.', { command: 'onecrew company signin require --as me' });

    // 6 -------------------------------------------------------------------------------------------------------------
    head(6, 'Folders for knowledge, policies, each department and HR in your Google Drive. Existing folders are\nreused; nothing is renamed, moved, removed or shared. Everyone the top folder is shared with can open them all in\nGoogle Drive, HR and Finance too, so share it with the owners only until you have limited those.');
    const config = readConfig(root);
    const layout = structureOf(root, config);
    const ready = layout.filter((e) => config.folders[e.key]).length;
    let drive: DriveApi | undefined;
    try { drive = io.drive ? io.drive() : process.env.ONECREW_DRIVE_KEY ? connectDrive(root, config) : undefined; } catch (e) { say(`  ${(e as Error).message}`); }
    if ((!drive || drive.kind !== 'google') && io.hosted) done(PARTS[5], 'left', 'connect it with a button on the Connections page. The folders are made there.', { page: { path: '/connections?tab=company', label: 'Connect Google Drive' } });
    else if (!drive || drive.kind !== 'google') {
      say('  No company Drive is connected. To connect one:');
      say('    1) In Google Cloud, make a project, turn on the Google Drive API, make a service account and download its key (JSON).');
      say('    2) In Google Drive, make a folder, in a Shared drive if you can, and give the service account\'s email edit access.');
      say('    3) Set ONECREW_DRIVE_KEY to the key file\'s path on this computer, then run onecrew company setup again.');
      say('  Keep the key file out of every repository.');
      done(PARTS[5], ready ? 'done' : 'left', ready ? `${ready} of ${layout.length} folders recorded.` : 'no Google Drive is connected. On a company server it is one button; on a computer it takes a key file.', { command: ready ? 'onecrew company drive status' : 'onecrew company drive setup --root <folder-id>, with ONECREW_DRIVE_KEY set to the key file' });
    } else if (ready === layout.length) done(PARTS[5], 'done', `all ${layout.length} folders are set up.`, { command: 'onecrew company drive layout shows who each is for' });
    else {
      say(`  Connected as ${(drive as unknown as { account?: string }).account ?? 'the service account'}. ${ready} of ${layout.length} folders are set up.`);
      const top = await ask(`  The ID of the folder shared with OneCrew, from its address in Drive (Enter = ${config.root ?? 'skip'}) `, 'company:drive-root', config.root ?? '', { label: 'The folder in Google Drive to use', help: 'The last part of the folder\'s address. It must be shared with the connected account.', kind: 'text', ...(config.root ? { value: config.root } : {}), skip: { value: '', label: 'Not now' } });
      if (!top) done(PARTS[5], 'skipped', 'no folder was named.', { command: 'onecrew company drive setup --root <folder-id>' });
      else if (await yesNo(`  Create the ${layout.length - ready} missing folder(s) in that Drive folder now?`, 'company:drive-confirm', false)) {
        try {
          const r = await setUp(drive, layout, { ...config, backend: drive.kind }, top);
          writeConfig(root, r.config);
          done(PARTS[5], 'set', `made ${r.made.length} folder(s) and reused ${r.kept.length}.`);
        } catch (e) { done(PARTS[5], 'left', `${(e as Error).message}.`, { command: `onecrew company drive setup --root ${top}` }); }
      } else done(PARTS[5], 'skipped', 'nothing was created.', { command: `onecrew company drive setup --root ${top}` });
    }

    // 7 -------------------------------------------------------------------------------------------------------------
    head(7, 'People, hours, leave, approvals and decisions need a home. One person can keep them on this\ncomputer; a team needs GitHub and a shared database.');
    const saved = readPlan(root);
    if (saved) done(PARTS[6], 'done', `kept for ${saved.mode === 'team' ? 'a team' : 'one person'}.`, { command: 'onecrew storage plan' });
    else {
      const who = await ask('  Who will use this installation? 1) Decide later  2) Just me  3) A team (Enter = 1) ', 'company:storage-plan', '1', { label: 'Who will use this installation?', kind: 'choice', value: '1', options: [{ value: '2', label: 'Just me', note: 'Records stay on this computer' }, { value: '3', label: 'A team', note: 'Records in GitHub and a shared database' }, { value: '1', label: 'Decide later' }] });
      const mode: StorageMode | undefined = who === '2' ? 'solo' : who === '3' ? 'team' : undefined;
      if (!mode) done(PARTS[6], 'skipped', 'records stay where they are for now.', { command: 'onecrew storage plan' });
      else if (saveStoragePlan(root, mode, say)) done(PARTS[6], 'set', `kept for ${mode === 'team' ? 'a team' : 'one person'}.`);
      else done(PARTS[6], 'left', 'the plan could not be saved.', { command: 'onecrew storage plan' });
    }
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    say('\nStopped. What is done is kept; run onecrew company setup to carry on.');
    return results;
  }

  if (o.only !== undefined) return results;
  const left = results.filter((r) => r.state === 'left' || r.state === 'skipped');
  say(`\nCompany OS: ${results.length - left.length} of ${PARTS.length} parts set up.${left.length ? ` Still open: ${left.map((r) => r.part).join('; ')}.` : ''}`);
  if (io.hosted) say('  Run this again any time; finished parts are kept. Everything else is in the menu: People, Decisions, Role assistants, Connections and Company server.');
  else {
    say('  onecrew company people list     who is in the company');
    say('  onecrew me --as me              what is yours today');
    say('  onecrew company setup           run this again any time; finished parts are kept');
  }
  return results;
}

/** Saves the storage plan for `mode`, moving records kept under the one-person default along. Used by both setups. */
export function saveStoragePlan(root: string, mode: StorageMode, say: (t: string) => void): boolean {
  try {
    // Records kept before any plan was saved follow the one-person default; a new plan takes them along.
    const moved = moveRecords(root, STORAGE_DEFAULTS.solo, STORAGE_DEFAULTS[mode]).filter((m) => m.records);
    savePlan(root, { version: 1, mode, choices: { ...STORAGE_DEFAULTS[mode] } });
    say(`  Storage plan saved for ${mode === 'team' ? 'a team' : 'one person'}. See it with onecrew storage plan.`);
    for (const m of moved) say(`  Moved ${m.records} ${m.kind} record${m.records === 1 ? '' : 's'} to the new place; the old copy is left as it was.`);
    return true;
  } catch (e) { say(`  Storage plan not saved: ${(e as Error).message}`); return false; }
}

async function askEmail(ask: (q: string, key: string, fallback?: string, form?: SetupForm) => Promise<string>, say: (t: string) => void, suggested: string): Promise<string> {
  for (let tries = 0; tries < 3; tries++) {
    const typed = await ask(`  Your work email (Enter = ${suggested || 'skip'}) `, 'company:owner-email', suggested, { label: 'Your work email', kind: 'text', ...(suggested ? { value: suggested } : {}) });
    if (!typed || /^\S+@\S+\.\S+$/.test(typed)) return typed;
    say(`  "${typed}" is not an email address.`);
  }
  return '';
}

const gitEmail = (root: string): string => { try { return execFileSync('git', ['-C', root, 'config', 'user.email'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };

/** The owner of the `origin` remote on GitHub: often the organization. */
function originOwner(root: string): string | undefined {
  try {
    const url = execFileSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return repoFromRemote(url)?.split('/')[0];
  } catch { return undefined; }
}
