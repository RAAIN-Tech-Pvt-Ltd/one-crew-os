/**
 * Company profiles (issue 236): a few answers about the company pick a starter set of roles, so a person gets value on
 * the first day without reading every pack. Every role a profile switches on only proposes outside the Inbox, has a
 * monthly budget no higher than its pack's and at most the starter cap, and tells the person only when it found
 * something. The workflows with steps for those roles use them from then on (issue 165).
 */
import { writeJsonAtomic } from '../state.ts';
import { workflows } from '../workflows/engine.ts';
import { readSettings, settingsFile, unconnected, type RoleSettings } from './pack.ts';
import { packsAt, type Where } from './service.ts';
import { syncSchedule } from './triggers.ts';

export interface Profile { label: string; roles: readonly string[] }

export const PROFILES: Readonly<Record<string, Profile>> = {
  'solo-founder': { label: 'Solo founder, one product, before revenue', roles: ['product-manager', 'cpo', 'cto', 'developer', 'qa', 'marketing'] },
  'small-team': { label: 'A small team building one product', roles: ['product-manager', 'cpo', 'cto', 'developer', 'qa', 'marketing', 'security', 'project-manager', 'team-lead', 'chief-of-staff'] },
  'growing-company': { label: 'A company with customers and more than one team', roles: ['ceo', 'cfo', 'product-manager', 'cpo', 'cto', 'qa', 'security', 'project-manager', 'team-lead', 'designer', 'marketing', 'hr', 'chief-of-staff'] },
};

/** The most a role switched on by a profile may spend in a month, in dollars, until the person raises it. */
export const STARTER_MONTHLY_CAP = 10;

/** Which profile fits the answers: the stage of the company and how many people build the product. */
export function pickProfile(a: { people: number; revenue: boolean }): string {
  if (a.people <= 1 && !a.revenue) return 'solo-founder';
  return a.people <= 10 ? 'small-team' : 'growing-company';
}

export interface Applied { profile: string; on: string[]; needs: { role: string; missing: string[] }[]; /** The workflows with a step one of these roles takes, and who takes them. */ workflows: { id: string; roles: string[] }[]; settings: RoleSettings }

export function applyProfile(w: Where, profile: string, o: { objectives?: string[]; repositories?: string[] } = {}): Applied {
  const p = PROFILES[profile];
  if (!p) throw new Error(`no profile '${profile}' (known: ${Object.keys(PROFILES).join(', ')})`);
  const loaded = packsAt(w);
  const before = readSettings(w.root);
  const settings: RoleSettings = {
    ...before,
    ...(o.objectives ? { objectives: o.objectives } : {}),
    ...(o.repositories ? { repositories: [...new Set([...(before.repositories ?? []), ...o.repositories])] } : {}),
  };
  const on: string[] = [];
  const needs: Applied['needs'] = [];
  const budgets = { ...(settings.budgets ?? {}) };
  const notify = { ...(settings.notify ?? {}) };
  for (const name of p.roles) {
    const pack = loaded.packs.find((x) => x.name === name);
    if (!pack) throw new Error(`the ${profile} profile names '${name}', which no pack provides`);
    const acts = pack.outputs.filter((x) => x !== 'inbox' && pack.autonomy[x] === 'act');
    if (acts.length) { needs.push({ role: name, missing: [`acts on ${acts.join(', ')} without asking, so a profile does not switch it on`] }); continue; }
    const missing = unconnected(pack, settings);
    if (missing.length) { needs.push({ role: name, missing }); continue; }
    on.push(name);
    budgets[name] = Math.min(budgets[name] ?? pack.budget.month, pack.budget.month, STARTER_MONTHLY_CAP);
    notify[name] = notify[name] ?? 'findings';
  }
  const next: RoleSettings = { ...settings, enabled: [...new Set([...settings.enabled, ...on])], budgets, notify };
  syncSchedule(w.root, loaded.packs, next);
  writeJsonAtomic(settingsFile(w.root), next);
  return { profile, on, needs, workflows: crewed(w.root, next.enabled), settings: next };
}

/** The workflows in which these roles take a step. */
export const crewed = (root: string, on: readonly string[]): { id: string; roles: string[] }[] => workflows(root)
  .map((f) => ({ id: f.id, roles: [...new Set(f.steps.flatMap((s) => (s.role && on.includes(s.role) ? [s.role] : [])))] })).filter((f) => f.roles.length);

/** Changes the objectives alone, without running the profile again. */
export function setObjectives(root: string, objectives: string[]): string[] {
  const clean = [...new Set(objectives.map((x) => x.trim()).filter(Boolean))];
  if (clean.some((x) => x.length > 200)) throw new Error('an objective is one line of at most 200 characters');
  writeJsonAtomic(settingsFile(root), { ...readSettings(root), objectives: clean });
  return clean;
}
