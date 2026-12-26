/**
 * The company-operations roles as read-only reports. Each takes the repository root, reads the decision register, the
 * employee registry, the repository registry and the work map, and returns lines of text. None of them writes: no
 * decision, approval or access record is touched, and a proposal in a report is a sentence for a person to act on. This is
 * deliberately not the role-template system of issue 165 (who runs a role, with which tools); a role template can run
 * one of these as its work.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { SECRET_PATTERNS } from '../secret-patterns.ts';
import { WorkStore } from '../work/store.ts';
import { OPEN, isOverdue } from '../work/model.ts';
import { effective, list as decisions } from './decisions.ts';
import { employees, resolve, snapshot } from './people.ts';
import { cappedLine } from './access.ts';
import { inventory, links } from './repos.ts';
import { objectiveProblems } from './objectives.ts';
import { companyFilesIn, companyHome } from './home.ts';

export const ROLES = ['chief-of-staff', 'project-coordinator', 'knowledge-curator', 'decision-analyst', 'security-reviewer'] as const;
export type Role = (typeof ROLES)[number];

const norm = (t: string): string => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const section = (title: string, rows: string[]): string[] => [title, ...(rows.length ? rows.map((r) => `  - ${r}`) : ['  - nothing found'])];

function chiefOfStaff(root: string): string[] {
  const ds = decisions(root);
  const people = employees(root).filter((e) => e.status === 'active');
  const units = [...new Set(links(root).map((l) => l.unit))];
  const departments = [...new Set(people.map((p) => `department:${p.department}`))];
  const obj = objectiveProblems(root, employees(root).length ? people.map((p) => p.id) : null);
  return [
    ...section('Decisions waiting for a person', ds.filter((d) => d.status === 'proposed').map((d) => `${d.id} ${d.title} (${d.action}, proposed by ${d.proposedBy})`)),
    ...section('Approvals that went stale because the artifact changed', ds.filter((d) => effective(root, d) === 'stale').map((d) => `${d.id} ${d.title}: needs a new approval`)),
    ...section('Missing owners: active people with no manager', people.filter((p) => !p.manager && p.authority !== 'company_owner').map((p) => `${p.id} (${p.department})`)),
    ...section('Departments with no repository linked', departments.filter((d) => !units.includes(d)).map((d) => d)),
    ...section('Conflicting priorities: active objectives that share a rank', obj.conflicts),
    ...section('Objectives past their due day', obj.overdue),
    ...section('Objectives with no owner', [...obj.unowned, ...obj.unknownOwner]),
    'Proposed follow-up (for a person to decide): resolve the waiting decisions first; none of the above was changed.',
  ];
}

function projectCoordinator(root: string): string[] {
  const store = new WorkStore(root);
  if (!store.exists()) return ['No work map in this folder (onecrew work init); nothing to report.'];
  const items = Object.values(store.load().items).filter((i) => OPEN.includes(i.status));
  const ids = new Set(Object.keys(store.load().items));
  const day = 86400000;
  return [
    ...section('Unassigned: open and not claimed', items.filter((i) => !i.claim && i.status !== 'blocked').map((i) => `${i.id} ${i.title} (priority ${i.priority})`)),
    ...section('Blocked', items.filter((i) => i.status === 'blocked').map((i) => `${i.id} ${i.title}: ${i.blockedReason ?? 'no reason recorded'}`)),
    ...section('Quiet for more than 7 days while claimed', items.filter((i) => i.claim && Date.now() - i.claim.heartbeat > 7 * day).map((i) => `${i.id} ${i.title} (held by ${i.claim!.agent})`)),
    ...section('Overdue: open after its due day', items.filter((i) => isOverdue(i)).map((i) => `${i.id} ${i.title} (due ${i.due}${i.claim ? `, held by ${i.claim.agent}` : ''})`)),
    ...section('Depends on an item that does not exist', items.flatMap((i) => i.dependsOn.filter((d) => !ids.has(d)).map((d) => `${i.id} needs ${d}`))),
  ];
}

function mdFiles(dir: string, depth = 0): string[] {
  if (depth > 4 || !existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); try { return statSync(p).isDirectory() ? (n === 'node_modules' || n.startsWith('.git') ? [] : mdFiles(p, depth + 1)) : n.endsWith('.md') ? [p] : []; } catch { return []; } });
}

function knowledgeCurator(root: string): string[] {
  const ds = decisions(root);
  const byTitle = new Map<string, string[]>();
  for (const d of ds) byTitle.set(norm(d.title), [...(byTitle.get(norm(d.title)) ?? []), d.id]);
  const dupDecisions = [...byTitle.values()].filter((g) => g.length > 1).map((g) => g.join(', '));
  const titles = new Map<string, string[]>();
  for (const f of [...mdFiles(join(root, '.docs')), ...mdFiles(join(root, 'docs'))]) {
    const first = readFileSync(f, 'utf8').split('\n').find((l) => l.startsWith('# '));
    if (first) titles.set(norm(first), [...(titles.get(norm(first)) ?? []), f.slice(root.length + 1).split(sep).join('/')]);
  }
  return [
    ...section('Decisions recorded from old text and never approved', ds.filter((d) => d.status === 'historical_unverified').map((d) => `${d.id} ${d.title} (source ${d.sources.join(', ')})`)),
    ...section('Decisions with the same title', dupDecisions),
    ...section('Documents with the same top heading', [...titles.values()].filter((v) => v.length > 1).map((v) => v.join(' and '))),
  ];
}

function decisionAnalyst(root: string): string[] {
  const ds = decisions(root);
  if (!ds.length) return ['No decisions recorded.'];
  return ds.flatMap((d) => [`${d.id} ${d.title}: ${effective(root, d)}${d.approval ? `, approved by ${d.approval.by} (${d.approval.authority ?? 'authority not stated'}) on ${d.approval.at.slice(0, 10)}` : ''}${d.supersededBy ? `, replaced by ${d.supersededBy}` : ''}`, `    sources: ${d.sources.join(', ') || 'none recorded'}${d.artifact ? `; artifact ${d.artifact}` : ''}`]);
}

function securityReviewer(root: string): string[] {
  const snap = snapshot(root);
  const people = employees(root);
  const byId = new Map(people.map((p) => [p.githubId, p]));
  const high = (p: string): boolean => p === 'admin' || p === 'maintain';
  const excess: string[] = [];
  const lingering: string[] = [];
  for (const t of snap?.teams ?? []) {
    const strong = t.repos.filter((g) => high(g.permission));
    for (const m of t.members) {
      const e = byId.get(m);
      if (!e) { excess.push(`GitHub user ${m} is in team ${t.slug} but is not an employee`); continue; }
      if (e.status === 'offboarded') lingering.push(`${e.id} is offboarded and still in team ${t.slug}`);
      if ((e.authority === 'employee' || e.authority === 'auditor') && strong.length) excess.push(`${e.id} (${e.authority}) has ${strong.map((g) => `${g.permission} on ${g.repo}`).join(', ')} through ${t.slug}`);
    }
  }
  const restricted = links(root).filter((l) => l.role === 'restricted').map((l) => {
    const name = inventory(root).find((r) => r.id === l.repoId)?.fullName ?? String(l.repoId);
    const n = (snap?.teams ?? []).filter((t) => t.repos.some((g) => g.repo === name)).reduce((s, t) => s + t.members.length, 0);
    return `${name} is restricted and reachable by ${n} team memberships`;
  });
  // GitHub grants more than the company's scope policy allows: OneCrew holds them to the policy, but GitHub does not.
  const above = people.filter((e) => e.status === 'active').flatMap((e) => (resolve(root, e.id)?.capped ?? []).map((c) => `${e.id}: ${cappedLine(c)}`));
  const exposed: string[] = [];
  for (const dir of new Set([companyHome(root), root])) for (const n of companyFilesIn(dir)) { const text = readFileSync(join(dir, n), 'utf8'); for (const [re, what] of SECRET_PATTERNS) if (re.test(text)) exposed.push(`${n}: looks like ${what} (value not shown)`); }
  return [
    ...(snap ? [] : ['No org snapshot imported: access cannot be reviewed.']),
    ...section('Excess access: employee profile with admin or maintain', excess),
    ...section('Offboarded people still granted access', lingering),
    ...section('Restricted repositories and who reaches them', restricted),
    ...section('GitHub grants more than the scope policy allows: tighten the team', above),
    ...section('Possible secrets in the company records', exposed),
  ];
}

const RUN: Record<Role, (root: string) => string[]> = { 'chief-of-staff': chiefOfStaff, 'project-coordinator': projectCoordinator, 'knowledge-curator': knowledgeCurator, 'decision-analyst': decisionAnalyst, 'security-reviewer': securityReviewer };

/** A report. It reads and returns text; it never writes. */
export const report = (role: Role, root: string): string[] => [`${role} report (read only; a person decides what to do with it)`, ...RUN[role](root)];
