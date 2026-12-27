/**
 * Who may approve one person's timesheet or leave. An approver is an active employee other than the person,
 * and is either the person's manager, or holds a profile the authority table lists for the action: a company owner for
 * anyone, any other listed profile only within the person's own department. Being signed in is never enough.
 */
import { authorities } from './decisions.ts';
import { sameDepartment } from './department-list.ts';
import { deciding, employees, type Employee, type Resolved } from './people.ts';

export type Approvable = 'timesheet' | 'leave';

/** The employee a record belongs to, or a refusal naming the id. */
export function employeeById(root: string, id: string): Employee {
  const e = employees(root).find((x) => x.id === id);
  if (!e) throw new Error(`refused: ${id} is not an employee in the registry`);
  return e;
}

/** Why `approver` may approve `person`'s `action`, or a refusal that says who can. */
export function mayApprove(root: string, approverId: string | undefined, personId: string, action: Approvable): { approver: Resolved; person: Employee; because: string } {
  const approver = deciding(root, approverId);
  const person = employeeById(root, personId);
  const what = action === 'leave' ? 'leave' : 'timesheet';
  if (approver.employee.id === person.id) throw new Error(`refused: nobody approves their own ${what}; ${person.manager ? `${person.manager}, their manager,` : 'their manager or a department lead'} can`);
  if (person.manager === approver.employee.id) return { approver, person, because: `${approver.employee.id} is ${person.id}'s manager` };
  const profiles = authorities(root).table[action] ?? [];
  if (profiles.includes(approver.authority) && (approver.authority === 'company_owner' || sameDepartment(approver.department, person.department))) {
    return { approver, person, because: `${approver.employee.id} is ${approver.authority}${approver.authority === 'company_owner' ? '' : ` of ${approver.department}`}` };
  }
  throw new Error(`refused: ${approver.employee.id} (${approver.authority}, ${approver.department}) may not approve ${person.id}'s ${what}. Approvers are their manager${person.manager ? ` (${person.manager})` : ''}, or ${profiles.join(' or ') || 'nobody the authority table names'}${profiles.some((p) => p !== 'company_owner') ? ` of ${person.department}` : ''}`);
}

/** Who can approve `personId`'s `action` now, in words for the person who asked. */
export function waitsFor(root: string, personId: string, action: Approvable): string {
  const can = employees(root).filter((e) => { try { mayApprove(root, e.id, personId, action); return true; } catch { return false; } }).map((e) => e.id);
  return can.length ? `It waits for ${can.length > 3 ? `one of ${can.length} people, such as ${can[0]}` : can.join(' or ')}` : 'Nobody can approve it yet: give them a manager (onecrew company people move <id> --manager <id>), or add another owner';
}
