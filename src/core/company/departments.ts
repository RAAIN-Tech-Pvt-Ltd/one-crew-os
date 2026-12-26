/**
 * Departments and who is in them. A department is a unit of the company (`scopes.ts`) with a name and a lead; a person
 * is in the one their registry entry names. This keeps the two together: a department is added, renamed, given a lead or
 * closed, and a person is moved, by a company owner or a system administrator. Moving someone changes no authority: what
 * they may reach still comes from their GitHub teams and the scope policy.
 */
import { setPlace, employees, deciding, type Employee } from './people.ts';
import { editable, save, tree, type Unit } from './scopes.ts';

export interface DepartmentPerson { id: string; login: string; position: string; status: Employee['status'] }
export interface Department {
  id: string;
  name: string;
  lead?: string;
  /** False while only people's entries name it: it has no unit of its own yet, so nothing can be filed under it. */
  recorded: boolean;
  people: DepartmentPerson[];
  products: string[];
}

export const departmentId = (name: string): string => name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|-+$/g, '').slice(0, 63);

/** Every department, by name, with its people: those who left are not in one. */
export function departments(root: string): Department[] {
  const t = tree(root), all = employees(root).filter((e) => e.status !== 'offboarded');
  const units: Unit[] = [...t.departments];
  for (const e of all) if (!units.some((u) => u.id === departmentId(e.department))) units.push({ id: departmentId(e.department), name: e.department });
  return units.map((u) => ({
    id: u.id, name: u.name, ...(u.lead ? { lead: u.lead } : {}), recorded: t.departments.some((d) => d.id === u.id),
    people: all.filter((e) => departmentId(e.department) === u.id).map((e) => ({ id: e.id, login: e.login, position: e.position, status: e.status })),
    products: t.products.filter((p) => p.parent === u.id).map((p) => p.name),
  })).sort((a, b) => a.name.localeCompare(b.name));
}

const MANAGERS = ['company_owner', 'system_administrator'];
/** The person making the change. A company with nobody in it yet has nobody to ask. */
function manager(root: string, as: string | undefined): void {
  if (!employees(root).some((e) => e.status === 'active' && MANAGERS.includes(e.authority))) return;
  if (!as) throw new Error('refused: say who you are with --as <your id>');
  const by = deciding(root, as);
  if (!MANAGERS.includes(by.authority)) throw new Error(`refused: departments are changed by a company owner or a system administrator; ${as} is ${by.authority.replace('_', ' ')}`);
}

const active = (root: string, id: string): Employee => {
  const e = employees(root).find((x) => x.id === id && x.status === 'active');
  if (!e) throw new Error(`no active employee ${id}`);
  return e;
};

const named = (t: { departments: Unit[] }, name: string, except?: string): void => {
  const taken = t.departments.find((d) => d.id !== except && d.name.trim().toLowerCase() === name.toLowerCase());
  if (taken) throw new Error(`there is already a department named ${taken.name}`);
};

/** Adds a department, and moves the people named into it. */
export function addDepartment(root: string, o: { name: string; id?: string; lead?: string; people?: string[] }, as?: string): Department {
  manager(root, as);
  const name = o.name.trim(), id = o.id?.trim() || departmentId(name);
  if (!name || !id) throw new Error('a department needs a name');
  if (o.lead) active(root, o.lead);
  for (const p of o.people ?? []) active(root, p);
  const t = editable(root);
  if (t.departments.some((d) => d.id === id)) throw new Error(`there is already a department ${id}`);
  named(t, name);
  t.departments.push({ id, name, ...(o.lead ? { lead: o.lead } : {}) });
  save(root, t);
  for (const p of new Set([...(o.people ?? []), ...(o.lead ? [o.lead] : [])])) setPlace(root, p, { department: id });
  return departments(root).find((d) => d.id === id)!;
}

/** Renames a department or sets its lead; an empty lead takes it away. One that only people's entries named is recorded. */
export function changeDepartment(root: string, id: string, o: { name?: string; lead?: string }, as?: string): Department {
  manager(root, as);
  const known = departments(root).find((d) => d.id === id);
  if (!known) throw new Error(`no department ${id}`);
  const t = editable(root);
  let u = t.departments.find((d) => d.id === id);
  if (!u) t.departments.push((u = { id, name: known.name }));
  if (o.name !== undefined) {
    const name = o.name.trim();
    if (!name) throw new Error('a department needs a name');
    named(t, name, id);
    u.name = name;
  }
  if (o.lead !== undefined) { if (o.lead) { active(root, o.lead); u.lead = o.lead; } else delete u.lead; }
  save(root, t);
  return departments(root).find((d) => d.id === id)!;
}

/** Closes a department. Its people and products need another to go to first, so nobody is left without one. */
export function removeDepartment(root: string, id: string, moveTo: string | undefined, as?: string): string {
  manager(root, as);
  const all = departments(root), d = all.find((x) => x.id === id);
  if (!d) throw new Error(`no department ${id}`);
  const t = editable(root), products = t.products.filter((p) => p.parent === id);
  if (d.people.length || products.length) {
    const has = [d.people.length ? `${d.people.length} ${d.people.length === 1 ? 'person' : 'people'}` : '', products.length ? `${products.length} product${products.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
    if (!moveTo) throw new Error(`${d.name} has ${has}: say which department takes them`);
    const to = all.find((x) => x.id === moveTo && x.id !== id);
    if (!to) throw new Error(`no other department ${moveTo}`);
    if (products.length && !to.recorded) t.departments.push({ id: to.id, name: to.name });
    for (const p of products) p.parent = moveTo;
  }
  t.departments = t.departments.filter((x) => x.id !== id);
  // Saved first: if the units would be invalid nobody has been moved.
  save(root, t);
  for (const p of d.people) setPlace(root, p.id, { department: moveTo! });
  return d.people.length || products.length ? `${d.name} is closed; what it had is in ${all.find((x) => x.id === moveTo)!.name}.` : `${d.name} is closed.`;
}

/** Moves a person to a department, or changes their position or who they report to. */
export function movePerson(root: string, id: string, o: { department?: string; position?: string; manager?: string }, as?: string): Employee {
  manager(root, as);
  active(root, id);
  if (o.department !== undefined && !departments(root).some((d) => d.id === o.department)) throw new Error(`no department ${o.department}; add it first`);
  if (o.position !== undefined && !o.position.trim()) throw new Error('a position is required');
  if (o.manager) {
    // A chain of managers that comes back to the person would have nobody at the top.
    const all = employees(root);
    for (let up: string | undefined = active(root, o.manager).id, n = 0; up && n <= all.length; n++) {
      if (up === id) throw new Error(`${o.manager} reports to ${id}, so ${id} cannot report to them`);
      up = all.find((e) => e.id === up)?.manager;
    }
  }
  return setPlace(root, id, o);
}
