/**
 * Who someone is to the company, in lines an agent is given: the chat, the assistants and the agents that run a
 * person's own jobs all start from the same facts, so none has to guess whose work it does or what that person may do.
 * It comes from the employee registry and GitHub's grants, never from what someone typed about themselves.
 */
import { departmentName } from './departments.ts';
import { employees, type Profile, type Resolved } from './people.ts';
import { tree } from './scopes.ts';

const MAY: Record<Profile, string> = {
  company_owner: 'runs the company: sees all of it, approves decisions, hires, and sets up connections and assistants',
  system_administrator: 'runs the company\'s systems: sees all of it, and manages people, connections and assistants',
  department_lead: 'leads a department: sees its work and approves what the company lets a lead approve',
  project_owner: 'owns projects: sees their work and approves what the company lets a project owner approve',
  employee: 'works in the repositories below, proposes decisions, and does not approve company matters',
  auditor: 'reads the company\'s records and changes nothing',
};

export function aboutPerson(root: string, p: Resolved): string[] {
  const e = p.employee, all = employees(root).filter((x) => x.status === 'active'), t = tree(root);
  const reports = all.filter((x) => x.manager === e.id).map((x) => `${x.id} (${x.position})`);
  const leads = [...t.departments, ...t.products, ...t.projects].filter((u) => u.lead === e.id).map((u) => u.name);
  const access = Object.entries(p.access);
  return [
    `${e.id} (GitHub ${e.login}) is ${e.position} in ${departmentName(root, e.department)}${e.manager ? `, and reports to ${e.manager}` : ''}.`,
    `Their authority is ${e.authority.replaceAll('_', ' ')}: ${MAY[p.authority]}.`,
    ...(leads.length ? [`They lead: ${leads.join(', ')}.`] : []),
    ...(reports.length ? [`People who report to them: ${reports.join(', ')}.`] : []),
    `Their teams: ${p.teams.join(', ') || 'none'}.`,
    `Repositories they may reach: ${access.slice(0, 60).map(([r, v]) => `${r} (${v})`).join(', ') || 'none'}${access.length > 60 ? `, and ${access.length - 60} more` : ''}.`,
  ];
}

/** Who runs the company, for an assistant that works for all of it. */
export const aboutCompany = (root: string, name?: string): string[] => {
  const lead = employees(root).filter((e) => e.status === 'active' && ['company_owner', 'system_administrator', 'department_lead', 'project_owner'].includes(e.authority)).slice(0, 30);
  return [...(name ? [`The company is ${name}.`] : []), ...(lead.length ? [`Who runs it: ${lead.map((e) => `${e.id}, ${e.position} in ${departmentName(root, e.department)} (${e.authority.replaceAll('_', ' ')})`).join('; ')}.`] : [])];
};
