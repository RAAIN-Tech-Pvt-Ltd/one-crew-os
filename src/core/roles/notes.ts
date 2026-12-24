/**
 * Where a role's notes go (ADR 0014). A note goes to each role it is addressed to; a role that is off reads nothing, so
 * its notes go on up the chart to the first role above it that is on. A note with nowhere to go reaches a person.
 */
import type { Pack } from './pack.ts';
import type { NoteIn } from './prompt.ts';
import { inbox, type RoleStore } from './store.ts';

/**
 * Who each built-in role reports to, as people in those jobs do (ADR 0014). The chief of staff and the CEO report to a
 * person: they are the two tops, one for the day's running of the work and one for the business.
 */
export const CHART: Readonly<Record<string, readonly string[]>> = {
  developer: ['team-lead'], qa: ['team-lead'], 'team-lead': ['project-manager'],
  architect: ['cto'], security: ['cto'], 'security-reviewer': ['security'],
  'project-manager': ['chief-of-staff'], 'project-coordinator': ['chief-of-staff'], 'knowledge-curator': ['chief-of-staff'], 'decision-analyst': ['chief-of-staff'],
  designer: ['product-manager'], 'product-manager': ['cpo'], marketing: ['cpo'],
  cto: ['ceo'], cpo: ['ceo'], cfo: ['ceo'], hr: ['ceo'],
};

/** The kinds each built-in role hears about whoever raises them (ADR 0014): the role that owns that kind of problem. */
export const WATCHES: Readonly<Record<string, readonly string[]>> = {
  qa: ['pipeline-broken'], cto: ['secret-committed'], 'project-manager': ['single-person-dependency'], cfo: ['over-budget'],
};

/** The roles that are on and watch a kind of finding. */
export const watchersOf = (packs: readonly Pick<Pack, 'name' | 'watches'>[], enabled: readonly string[]) => (kind: string): string[] =>
  packs.filter((p) => p.watches.includes(kind) && enabled.includes(p.name)).map((p) => p.name);


/**
 * The roles a role's work passes on its way up, starting with the role and ending at the top of its chart: a role that
 * reports to nobody, or the first role met twice.
 */
export function pathUp(role: string, chart: Readonly<Record<string, readonly string[]>>): string[] {
  const path = [role];
  for (let up = chart[role]?.[0]; up && !path.includes(up); up = chart[up]?.[0]) path.push(up);
  return path;
}

/** A route for `recordRun`: each name, or the nearest role above it that is on, once each. */
export function routeVia(packs: readonly Pick<Pack, 'name' | 'reportsTo'>[], enabled: readonly string[]): (names: readonly string[]) => string[] {
  const byName = new Map(packs.map((p) => [p.name, p]));
  const on = new Set(enabled);
  const up = (name: string, seen: Set<string>): string[] => {
    if (seen.has(name)) return [];
    seen.add(name);
    if (on.has(name)) return [name];
    return (byName.get(name)?.reportsTo ?? []).flatMap((n) => up(n, seen));
  };
  return (names) => [...new Set(names.flatMap((n) => up(n, new Set())))];
}

/** The open notes other roles sent a role, with the finding each carries, as its prompt and context show them. */
export function notesFor(store: RoleStore, role: string): NoteIn[] {
  const findings = store.findings();
  return inbox(store, false, role).map((it) => {
    const f = findings.find((x) => x.id === it.findingId);
    return { id: it.id, from: it.role, severity: it.severity, title: it.title, ...(f ? { finding: f.id, ...(f.detail ? { detail: f.detail } : {}) } : {}), ...(it.text ? { text: it.text } : {}) };
  });
}
