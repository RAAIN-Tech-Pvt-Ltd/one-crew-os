/**
 * Permissions by scope. GitHub's teams say what a person is granted; the company's scope
 * policy says the most a person may hold on the repositories in each scope. What a person may reach is the lower of the
 * two for every repository: the most restrictive applicable permission wins, so a policy can take access away and never
 * add any. A cap set on a department holds for its products and projects, one on the company for everything, and a
 * narrower level may only lower it (validated in scopes.ts).
 *
 * A cap applies by authority profile, to everyone (`*`), or to people from another department (`outside`). Nothing here
 * changes GitHub: where a team grants more than the policy allows, the person is held to the policy in OneCrew and the
 * security reviewer lists the difference so a person can tighten the team.
 */
import { CAPS, capOf, chain, effectivePolicy, parseScope, projectOf, tree, unitOf, type Cap, type Scope, type Tree } from './scopes.ts';
import { sameDepartment } from './department-list.ts';
import type { Employee, Permission } from './people.ts';

/** A repository where the policy holds a person below what GitHub grants. */
export interface Capped { repo: string; granted: Permission; cap: Cap; scope: Scope }

const lower = (a: Cap, b: Cap): Cap => (CAPS.indexOf(a) <= CAPS.indexOf(b) ? a : b);

/** The scope a repository's policy comes from: its project's, or the company's when no project lists it. */
function scopeOfRepo(t: Tree, repo: string): Scope[] {
  const p = t.implicit ? undefined : projectOf(t, repo);
  if (!p) return ['company'];
  try { return chain(t, `project:${p.id}`); } catch { return ['company']; }
}

/** The department a scope chain sits in, if any. */
function departmentIn(t: Tree, c: Scope[]): string | undefined {
  for (const s of c) {
    const k = parseScope(s).kind;
    if (k === 'department') return unitOf(t, s)?.id;
  }
  return undefined;
}

/** The cap that holds a person on one repository, and the scope that sets it; undefined when no policy caps them there. */
export function capFor(t: Tree, e: Pick<Employee, 'authority' | 'department'>, repo: string): { cap: Cap; scope: Scope } | undefined {
  const c = scopeOfRepo(t, repo);
  const dept = departmentIn(t, c);
  const outside = dept !== undefined && !sameDepartment(dept, e.department);
  let held: { cap: Cap; scope: Scope } | undefined;
  // Widest first, so the scope named is the narrowest one that lowered the cap.
  for (const s of [...c].reverse()) {
    let p;
    try { p = effectivePolicy(t, s); } catch { continue; }
    const caps = [capOf(p, e.authority), outside ? capOf(p, 'outside') : undefined].filter((x): x is Cap => x !== undefined);
    if (!caps.length) continue;
    const here = caps.reduce(lower);
    if (!held || CAPS.indexOf(here) < CAPS.indexOf(held.cap)) held = { cap: here, scope: s };
  }
  return held;
}

/** What a person may reach: GitHub's grants, each held to the policy's cap, and the grants the policy lowered or removed. */
export function effectiveAccess(root: string, e: Pick<Employee, 'authority' | 'department'>, granted: Record<string, Permission>): { access: Record<string, Permission>; capped: Capped[] } {
  let t: Tree;
  try { t = tree(root); } catch { return { access: { ...granted }, capped: [] }; }
  const access: Record<string, Permission> = {};
  const capped: Capped[] = [];
  for (const [repo, g] of Object.entries(granted)) {
    const held = capFor(t, e, repo);
    const eff = held ? lower(g, held.cap) : g;
    if (held && eff !== g) capped.push({ repo, granted: g, cap: held.cap, scope: held.scope });
    if (eff !== 'none') access[repo] = eff as Permission;
  }
  return { access, capped: capped.sort((a, b) => a.repo.localeCompare(b.repo)) };
}

/** One line for a capped grant. */
export const cappedLine = (c: Capped): string => `${c.repo}: GitHub grants ${c.granted}, the policy at ${c.scope} allows ${c.cap === 'none' ? 'no access' : c.cap}`;
