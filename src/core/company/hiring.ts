/**
 * Adding a person to the employee registry is hiring, a consequential action. Until the registry has an active company
 * owner, people are added freely: that is how a company sets itself up. From then on a person is added only by an active
 * employee whose authority may approve hiring, with an approved, current hiring decision that has not added anyone else.
 */
import { authorityFor, requireDecision } from './decisions.ts';
import { addEmployee, employees, verified, type Employee } from './people.ts';

export function hire(root: string, e: Omit<Employee, 'status' | 'decision' | 'addedBy'>, o: { as?: string; decision?: string } = {}): Employee {
  const all = employees(root);
  if (!all.some((x) => x.status === 'active' && x.authority === 'company_owner')) return addEmployee(root, e);
  if (!o.as) throw new Error('refused: adding a person is hiring; say who you are with --as <your id>');
  const by = verified(root, o.as)!;
  const may = authorityFor(root, 'hiring') ?? [];
  if (!may.includes(by.authority)) throw new Error(`refused: hiring is approved by ${may.join(' or ')}; ${o.as} is ${by.authority}`);
  const d = requireDecision(root, o.decision, 'hiring');
  const used = all.find((x) => x.decision === d.id);
  if (used) throw new Error(`refused: ${d.id} already added ${used.id}; each hire needs its own decision`);
  return addEmployee(root, { ...e, decision: d.id, addedBy: by.employee.id });
}
