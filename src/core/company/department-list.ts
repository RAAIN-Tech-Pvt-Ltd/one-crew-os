/**
 * The departments a company usually has: one list for setup, the People page, the sync from GitHub and the company Drive,
 * so all four mean the same thing by a name. A person's department is held as an id (`hr`); people read its name.
 */
export interface Standard {
  id: string;
  name: string;
  about: string;
  /** Set up from the start. The others are offered, for companies that need them. */
  usual: boolean;
  /** GitHub team names, and positions, that say someone works here. */
  teams: RegExp;
  positions: RegExp;
}
const team = (words: string): RegExp => new RegExp(`(^|[-_ ])(${words})($|[-_ ])`, 'i');
export const STANDARD: readonly Standard[] = [
  { id: 'leadership', name: 'Leadership', about: 'Sets direction and decides: owners, founders and executives', usual: true, teams: team('leadership|leaders|founders?|executives?|exec|management|board'), positions: /\b(ceo|cto|coo|cfo|cmo|cpo|founder|co-?founder|president|managing director|chief \w+ officer|(?<!product )owner)\b/i },
  { id: 'engineering', name: 'Engineering', about: 'Builds and runs the product', usual: true, teams: team('eng|engineers?|engineering|devs?|developers?|development|backend|frontend|full-?stack|mobile|platform|devops|sre|infra|infrastructure|qa|testers?'), positions: /\b(engineer|engineering|developer|programmer|architect|devops|sre|qa|tester|tech(nical)? lead)\b/i },
  { id: 'product', name: 'Product', about: 'Decides what is built, for whom and why', usual: true, teams: team('product|products|pm|pms'), positions: /\bproduct (manager|owner|lead|analyst|director)\b|\bhead of product\b/i },
  { id: 'design', name: 'Design', about: 'How the product looks and works for people', usual: true, teams: team('design|designers?|ux|ui'), positions: /\b(designer|design lead|head of design|ux|ui)\b/i },
  { id: 'marketing', name: 'Marketing', about: 'Brings people to the product: brand, content and campaigns', usual: true, teams: team('marketing|growth|content|brand|social'), positions: /\b(marketing|marketer|growth|content|brand|social media|seo|copywriter)\b/i },
  { id: 'sales', name: 'Sales', about: 'Wins customers and partners', usual: true, teams: team('sales|bizdev|partnerships?'), positions: /\b(sales|account executive|business development|partnerships?)\b/i },
  { id: 'customer-success', name: 'Customer Success', about: 'Helps customers get started, and answers when they need help', usual: true, teams: team('support|customer-?(success|support|care)|success|helpdesk'), positions: /\b(customer (success|support|service|care)|support (agent|specialist|lead|manager))\b/i },
  { id: 'operations', name: 'Operations', about: 'Keeps the company running day to day', usual: true, teams: team('ops|operations'), positions: /\b(operations|office manager|project coordinator|administrative)\b/i },
  { id: 'finance', name: 'Finance', about: 'Budgets, invoices, tax and pay', usual: true, teams: team('finance|accounting|accounts|billing-team'), positions: /\b(finance|financial|accountant|accounting|bookkeeper|controller)\b/i },
  { id: 'hr', name: 'Human Resources', about: 'Hiring, contracts, leave and the people who work here', usual: true, teams: team('hr|human-?resources|people-?(ops|team)|recruiting|talent'), positions: /\b(hr|human resources|people (operations|partner|manager)|recruiter|talent)\b/i },
  { id: 'legal', name: 'Legal', about: 'Contracts, compliance and company papers', usual: false, teams: team('legal|compliance'), positions: /\b(legal|lawyer|counsel|compliance|paralegal)\b/i },
  { id: 'it', name: 'IT and Security', about: 'Computers, accounts and keeping them safe', usual: false, teams: team('it|security|sysadmins?|helpdesk-it'), positions: /\b(it (manager|support|administrator)|system(s)? administrator|security (officer|analyst|lead))\b/i },
];

export const departmentId = (name: string): string => name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|-+$/g, '').slice(0, 63);
/** One id for a department however it was written: `HR`, `Human Resources` and `hr` are one. */
const key = (text: string): string => { const id = departmentId(text); return STANDARD.find((s) => s.id === id || departmentId(s.name) === id)?.id ?? id; };
export const sameDepartment = (a: string, b: string): boolean => key(a) !== '' && key(a) === key(b);
export const standardOf = (text: string): Standard | undefined => STANDARD.find((s) => s.id === key(text));

/** A department's name as people write it. One that is only an id, or all in small letters, gets its capitals. */
export function properName(name: string): string {
  const n = name.trim();
  if (n !== n.toLowerCase()) return n;
  return standardOf(n)?.name ?? n.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

export interface Named { id: string; name: string }
export const findDepartment = <T extends Named>(units: readonly T[], text: string): T | undefined =>
  units.find((u) => u.id === departmentId(text)) ?? units.find((u) => u.name.trim().toLowerCase() === text.trim().toLowerCase()) ?? units.find((u) => sameDepartment(u.id, text));

/** The department a person's position or GitHub teams point to; none when they point to more than one, or to none. */
export function suggestDepartment(units: readonly Named[], of: { position?: string; teams?: readonly string[] }): { id: string; name: string; why: string } | undefined {
  const one = (all: (Named | undefined)[]): Named | undefined => { const found = [...new Set(all.filter((u) => u !== undefined))]; return found.length === 1 ? found[0] : undefined; };
  const unit = (s: Standard): Named | undefined => findDepartment(units, s.id), position = of.position?.trim() ?? '';
  const byPosition = position ? one(STANDARD.filter((s) => s.positions.test(position)).map(unit)) : undefined;
  if (byPosition) return { id: byPosition.id, name: byPosition.name, why: `their position is ${position}` };
  const hits = (of.teams ?? []).map((t) => ({ t, u: findDepartment(units, t) ?? one(STANDARD.filter((s) => s.teams.test(t)).map(unit)) })).filter((x) => x.u), byTeam = one(hits.map((h) => h.u));
  return byTeam && { id: byTeam.id, name: byTeam.name, why: `they are in the GitHub team ${hits.map((h) => h.t).join(', ')}` };
}
