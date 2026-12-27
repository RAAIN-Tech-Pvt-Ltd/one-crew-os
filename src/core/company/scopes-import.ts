/**
 * Filling in the scope tree from what the company records already say: departments from the people registry,
 * and a project for each known repository whose product is certain. Kept apart from scopes.ts, so the tree and its
 * policy do not depend on the people registry, which itself reads the policy.
 */
import { findDepartment, properName, standardOf } from './department-list.ts';
import { employees, snapshot } from './people.ts';
import { inventory, links } from './repos.ts';
import { editable, projectOf, save, tree } from './scopes.ts';

export interface ImportPlan {
  departments: string[];
  projects: { id: string; product: string; repo: string; because: string }[];
  questions: { repo: string; ask: string; choices: string[] }[];
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 63) || 'x';

/**
 * What the company records already say: a department for each employee department, and a project for each known
 * repository whose product is certain (a remembered answer, or the only product of the department it is linked to).
 * Every other repository becomes one question. Writes nothing.
 */
export function planImport(root: string): ImportPlan {
  const t = tree(root);
  const real = t.implicit ? { ...t, projects: [] } : t;
  const departments = [...new Set(employees(root).map((e) => standardOf(e.department)?.id ?? slug(e.department)))].filter((d) => d && !findDepartment(real.departments, d)).sort();
  const repos = new Set<string>();
  for (const r of inventory(root)) if (!r.archived) repos.add(r.fullName);
  for (const team of snapshot(root)?.teams ?? []) for (const g of team.repos) repos.add(g.repo);
  const byId = new Map(inventory(root).map((r) => [r.id, r.fullName]));
  const deptOfRepo = new Map<string, string>();
  // A repository linked as documents or restricted records holds company knowledge: it is not a product's code, so it is
  // neither inferred into a product nor asked about.
  const knowledge = new Set<string>();
  for (const l of links(root)) {
    const name = byId.get(l.repoId);
    if (!name) continue;
    if (l.role === 'documentation' || l.role === 'restricted') knowledge.add(name.toLowerCase());
    else if (l.unit.startsWith('department:')) deptOfRepo.set(name.toLowerCase(), slug(l.unit.slice(11)));
  }
  const plan: ImportPlan = { departments, projects: [], questions: [] };
  const taken = new Set(real.projects.map((p) => p.id));
  for (const repo of [...repos].sort()) {
    if (projectOf(real, repo) || knowledge.has(repo.toLowerCase())) continue;
    let product: string | undefined; let because = '';
    const remembered = real.answers[repo.toLowerCase()];
    if (remembered) { product = remembered.product; because = `answered by ${remembered.by}`; }
    else {
      const dept = deptOfRepo.get(repo.toLowerCase());
      const inDept = dept ? real.products.filter((p) => p.parent === dept) : [];
      if (inDept.length === 1) { product = inDept[0]!.id; because = `the only product of department:${dept}, which the repository is linked to`; }
      else plan.questions.push({ repo, ask: `Which product is ${repo} part of?`, choices: (inDept.length ? inDept : real.products).map((p) => p.id) });
    }
    if (!product) continue;
    let id = slug(repo.split('/').pop()!);
    while (taken.has(id)) id = `${id}-2`;
    taken.add(id);
    plan.projects.push({ id, product, repo, because });
  }
  return plan;
}

/** Writes the departments and certain projects of a plan. Returns what it added. */
export function applyImport(root: string, plan: ImportPlan): { departments: number; projects: number } {
  const t = editable(root);
  for (const d of plan.departments) if (!t.departments.some((x) => x.id === d)) t.departments.push({ id: d, name: properName(d) });
  let projects = 0;
  for (const p of plan.projects) {
    if (projectOf(t, p.repo) || t.projects.some((x) => x.id === p.id)) continue;
    t.projects.push({ id: p.id, name: p.repo.split('/').pop()!, parent: p.product, repos: [p.repo] });
    projects++;
  }
  save(root, t);
  return { departments: plan.departments.length, projects };
}
