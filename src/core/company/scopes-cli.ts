/** `onecrew company scope ...`: the company, department, product and project tree (ADR 0012). */
import { addRepo, addUnit, answer, CAP_KEYS, CAPS, chain, unitOf, type Cap, currentScope, effectivePolicy, KINDS, scopeChoices, scopeView, setCurrentScope, setPolicy, tree, validate, workspaceScopes, type Kind, type Tree } from './scopes.ts';
import { applyImport, planImport } from './scopes-import.ts';
import { actingEmployee, hasRegistry, verified } from './people.ts';

/**
 * Who may change what people may reach in a scope: a company owner or system administrator anywhere, or the lead of the
 * scope or of a wider one. Access is about people, so a registry must exist to check against.
 */
function mayChangeAccess(root: string, scope: string, as: string | undefined, key: string, to: Cap | null): void {
  if (!hasRegistry(root)) throw new Error('refused: access limits are about people, and no employee registry exists (onecrew company people add)');
  if (!as) throw new Error('refused: changing what people may reach needs --as <your id>');
  const who = verified(root, as)!;
  if (who.authority === 'company_owner' || who.authority === 'system_administrator') return;
  const t = tree(root);
  const leads = chain(t, scope).some((s) => s !== 'company' && unitOf(t, s)?.lead === who.employee.id);
  if (!leads) throw new Error(`refused: only a company owner, a system administrator or the lead of ${scope} or a wider scope changes what people may reach there; ${who.employee.id} is ${who.authority}`);
  // A lead may only tighten: lowering their scope's cap is theirs, raising or clearing it is a company owner's.
  const now = unitOf(t, scope)?.policy?.access?.[key];
  if (to === null ? now !== undefined : now !== undefined && CAPS.indexOf(to) >= CAPS.indexOf(now)) throw new Error(`refused: a lead may only lower what people may reach; ${to === null ? 'clearing' : 'raising'} the cap for ${key} on ${scope} is for a company owner or system administrator`);
}
import { hubAddress, remoteSession, setHubAddress } from '../hub/client.ts';
import { dataHome } from '../paths.ts';

export const SCOPE_HELP = `onecrew company scope list   the tree; with no scopes file there is one project, the workspace
onecrew company scope add <department|product|project> <id> [--name "<name>"] [--in <parent id>] [--lead <id>]   a product sits in a department, a project in a product
onecrew company scope repo <project> <owner/name>   add a repository to a project
onecrew company scope policy <scope> [--spend-limit <n|none>] [--allow <key>=<on|off>]   a narrower level may only tighten what a wider one set
onecrew company scope policy <scope> --access <who>=<none|read|triage|write|maintain|admin|clear> --as <id>   the most <who> may hold on the scope's repositories, whatever GitHub grants; <who> is * (everyone), outside (people from another department) or an authority profile. The lowest that applies wins. A company owner, a system administrator or the lead of the scope or a wider one sets it
onecrew company scope show <scope>   its chain up to the company and the policy in force there
onecrew company scope check   every problem with the tree
onecrew company scope import [--apply]   departments from the people, projects from the repositories; asks only what it cannot tell
onecrew company scope answer <owner/name> <product> --as <id>   remembered, so the next import does not ask again`;

const flag = (a: string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
const positional = (a: string[]): string[] => { const out: string[] = []; for (let i = 0; i < a.length; i++) { if (a[i]!.startsWith('--')) i++; else out.push(a[i]!); } return out; };

function printTree(t: Tree, out: (s: string) => void): void {
  if (t.implicit) { out(`company`); out(`  project:workspace  ${t.projects[0]!.name}   (implicit: no scopes file; add one with onecrew company scope add)`); return; }
  out('company');
  const repos = (u: { repos?: string[] }): string => (u.repos?.length ? `   ${u.repos.join(', ')}` : '');
  for (const d of t.departments) {
    out(`  department:${d.id}  ${d.name}${d.lead ? `   lead ${d.lead}` : ''}`);
    for (const p of t.products.filter((x) => x.parent === d.id)) {
      out(`    product:${p.id}  ${p.name}`);
      for (const j of t.projects.filter((x) => x.parent === p.id)) out(`      project:${j.id}  ${j.name}${repos(j)}`);
    }
  }
}

export function scopeCommand(args: string[], root: string, out: (t: string) => void): number {
  const pos = positional(args);
  const [sub = 'list', a, b] = pos;
  try {
    if (sub === 'list') { printTree(tree(root), out); return 0; }
    if (sub === 'check') { const p = validate(tree(root)); for (const l of p) out(l); if (!p.length) out('the scope tree is valid'); return p.length ? 1 : 0; }
    if (sub === 'show') {
      if (!a) { out(SCOPE_HELP); return 2; }
      const t = tree(root);
      out(chain(t, a).join(' < '));
      const p = effectivePolicy(t, a);
      out(`spend limit: ${p.spendLimit ?? 'none'}`);
      for (const [k, v] of Object.entries(p.allow ?? {})) out(`${k}: ${v ? 'on' : 'off'}`);
      for (const [k, v] of Object.entries(p.access ?? {})) out(`access for ${k === '*' ? 'everyone' : k}: at most ${v === 'none' ? 'no access' : v}`);
      return 0;
    }
    if (sub === 'add') {
      if (!a || !b || !(KINDS as readonly string[]).includes(a)) { out(SCOPE_HELP); return 2; }
      const name = flag(args, 'name'); const parent = flag(args, 'in'); const lead = flag(args, 'lead');
      const u = addUnit(root, a as Kind, b, { ...(name ? { name } : {}), ...(parent ? { parent } : {}), ...(lead ? { lead } : {}) });
      out(`added ${a}:${u.id}`);
      return 0;
    }
    if (sub === 'repo') { if (!a || !b) { out(SCOPE_HELP); return 2; } addRepo(root, a, b); out(`${b} is now in project:${a}`); return 0; }
    if (sub === 'policy') {
      if (!a) { out(SCOPE_HELP); return 2; }
      const limit = flag(args, 'spend-limit'); const allow = flag(args, 'allow'); const access = flag(args, 'access');
      if (limit === undefined && allow === undefined && access === undefined) { out(SCOPE_HELP); return 2; }
      const change: Parameters<typeof setPolicy>[2] = {};
      if (limit !== undefined) { if (limit === 'none') change.spendLimit = null; else { const n = Number(limit); if (!Number.isFinite(n)) { out(`'${limit}' is not a number`); return 2; } change.spendLimit = n; } }
      if (allow !== undefined) { const m = /^([A-Za-z0-9._-]+)=(on|off)$/.exec(allow); if (!m) { out('--allow takes <key>=on or <key>=off'); return 2; } change.allow = { [m[1]!]: m[2] === 'on' }; }
      if (access !== undefined) {
        const m = /^([*a-z_]+)=([a-z]+)$/.exec(access);
        if (!m || !(CAP_KEYS as readonly string[]).includes(m[1]!) || !([...CAPS, 'clear'] as string[]).includes(m[2]!)) { out(`--access takes <who>=<level>: who is ${CAP_KEYS.join(', ')}; level is ${CAPS.join(', ')} or clear`); return 2; }
        mayChangeAccess(root, a, flag(args, 'as'), m[1]!, m[2] === 'clear' ? null : m[2] as Cap);
        change.access = { [m[1]!]: m[2] === 'clear' ? null : m[2] as Cap };
      }
      setPolicy(root, a, change);
      out(`policy set on ${a}`);
      return 0;
    }
    if (sub === 'import') {
      const plan = planImport(root);
      for (const d of plan.departments) out(`department:${d}   from the people registry`);
      for (const p of plan.projects) out(`project:${p.id} in product:${p.product}   ${p.repo}   (${p.because})`);
      for (const q of plan.questions) out(`ask: ${q.ask}${q.choices.length ? ` (${q.choices.join(', ')})` : ' Add its product first.'}   answer with: onecrew company scope answer ${q.repo} <product> --as <id>`);
      if (!plan.departments.length && !plan.projects.length && !plan.questions.length) { out('nothing to import'); return 0; }
      if (!args.includes('--apply')) { out('nothing written; run again with --apply to add the departments and projects above'); return 0; }
      const r = applyImport(root, plan);
      out(`added ${r.departments} departments and ${r.projects} projects`);
      return 0;
    }
    if (sub === 'answer') {
      const as = flag(args, 'as');
      if (!a || !b || !as) { out(SCOPE_HELP); return 2; }
      actingEmployee(root, as, 'answering which product a repository belongs to');
      answer(root, a, b, as);
      out(`remembered: ${a} is part of product:${b}. Run onecrew company scope import --apply to add its project.`);
      return 0;
    }
    out(SCOPE_HELP);
    return 2;
  } catch (e) {
    out((e as Error).message);
    return 1;
  }
}

export const SWITCH_HELP = `onecrew scope   the scope you are looking at, and the ones you can switch to
onecrew scope <company|department:x|product:x|project:x>   switch; the Inbox, work map, role runs and spend follow it
onecrew scope ..   back to this workspace's own project
onecrew scope hub [https://<address>|off]   the company hub a wider scope reads other workspaces' records from, kept for you; sign in to it with onecrew hub signin --hub <address>. Each workspace sends its records with onecrew hub report --to <address>`;

/** \`onecrew scope\`: the one scope switcher, the same choices as the web's. */
export function switchCommand(args: string[], root: string, out: (t: string) => void, home?: string): number {
  const [target] = args.filter((a) => !a.startsWith('--'));
  try {
    if (target === 'help') { out(SWITCH_HELP); return 0; }
    if (target === 'hub') {
      const url = args.filter((a) => !a.startsWith('--'))[1];
      if (!url) { const now = hubAddress(home); out(now ? `A wider scope reads other workspaces from ${now}.` : 'No hub is set: onecrew scope hub https://<address>'); return 0; }
      const kept = setHubAddress(url, home);
      out(kept ? `A wider scope now reads other workspaces from ${kept}.${remoteSession(home ?? dataHome(), kept) ? '' : ` Sign in with onecrew hub signin --hub ${kept}.`}` : 'The hub address is forgotten; a wider scope shows this workspace only.');
      return 0;
    }
    if (target) { setCurrentScope(root, target, home); }
    const t = tree(root);
    const v = scopeView(root, home);
    out(`Scope: ${v.scope}${target ? '' : `   (this workspace is ${workspaceScopes(root)[0] === 'company' ? 'in no project yet' : workspaceScopes(root)[0]})`}`);
    if (v.note) out(v.note);
    if (target) return 0;
    if (t.implicit) { out('There is one project, this workspace. Add departments, products and projects with: onecrew company scope add'); return 0; }
    for (const c of scopeChoices(root)) out(`${c === currentScope(root, home) ? '*' : ' '} ${c}`);
    return 0;
  } catch (e) {
    out((e as Error).message);
    return 1;
  }
}
