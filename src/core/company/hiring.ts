/**
 * Adding a person to the employee registry is hiring, a consequential action. Until the registry has an active company
 * owner, people are added freely: that is how a company sets itself up. From then on a person is added only by an active
 * employee whose authority may approve hiring, with an approved, current hiring decision that has not added anyone else.
 * A company owner hires on their own word unless the company asked for two people (`hiringRule`), and so does the only
 * person who may approve hiring. They name no decision: one is recorded for them, marked with why it had one approver.
 */
import { approve, archive, authorityFor, propose, requireDecision, hiresAlone } from './decisions.ts';
import { findDepartment } from './department-list.ts';
import { departments } from './departments.ts';
import { addEmployee, employees, deciding, type Employee } from './people.ts';

export function hire(root: string, e: Omit<Employee, 'status' | 'decision' | 'addedBy'>, o: { as?: string; decision?: string } = {}): Employee {
  const all = employees(root), recorded = findDepartment(departments(root).filter((d) => d.recorded), e.department);
  if (recorded) e = { ...e, department: recorded.id };
  if (!all.some((x) => x.status === 'active' && x.authority === 'company_owner')) return addEmployee(root, e);
  if (!o.as) throw new Error('refused: adding a person is hiring; say who you are with --as <your id>');
  const by = deciding(root, o.as);
  const may = authorityFor(root, 'hiring') ?? [];
  if (!may.includes(by.authority)) throw new Error(`refused: hiring is approved by ${may.join(' or ')}; ${o.as} is ${by.authority}`);
  const units = departments(root);
  if (units.some((d) => d.recorded) && !findDepartment(units, e.department)) throw new Error(`there is no department '${e.department}'; there ${units.length === 1 ? 'is' : 'are'} ${units.map((d) => d.id).join(', ')}. Add it first: onecrew company department add "${e.department}"`);
  const alone = o.decision ? undefined : hiresAlone(root, by.employee.id);
  if (alone) {
    const who = { id: by.employee.id, kind: 'human' as const };
    const made = propose(root, { title: `Hire ${e.id} as ${e.position}`, action: 'hiring', by: who });
    approve(root, made.id, who, alone === 'oneOwner' ? 'One company owner is enough to hire here.' : 'You are the only person who may approve hiring here.');
    try { return addEmployee(root, { ...e, decision: made.id, addedBy: by.employee.id }); } catch (err) { archive(root, made.id); throw err; }
  }
  const d = requireDecision(root, o.decision, 'hiring');
  const used = all.find((x) => x.decision === d.id);
  if (used) throw new Error(`refused: ${d.id} already added ${used.id}; each hire needs its own decision`);
  return addEmployee(root, { ...e, decision: d.id, addedBy: by.employee.id });
}
