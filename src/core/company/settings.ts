/**
 * The settings of the company, in one list: its name, its rules for people, and what its assistants work from. They are
 * kept with the company's records, so every computer and the server read the same ones. What is only one person's (the
 * agents, the keys, the start options of a computer) is not here: it stays in that person's own settings, and wins there.
 * Each change goes through the function that already owns the rule, so a page and a command cannot differ.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { deadlines } from '../roles/deadlines.ts';
import type { GitHubApi } from '../roles/github.ts';
import { readSettings, writeSettings } from '../roles/pack.ts';
import { setObjectives } from '../roles/profile.ts';
import { setRepositories } from '../roles/service.ts';
import { hiringApprovals, setHiringApprovals } from './decisions.ts';
import { hasRegistry, deciding } from './people.ts';
import { setSignInRequired, SIGN_IN_OWNERS, signInRequired } from './signin-rule.ts';
import { companyRecord } from './home.ts';
import { CONFIRM, sessionRule, setSessionRule, STAY } from '../hub/session-rule.ts';
import { agentWorkKept, keepAgentWork } from '../runs/team.ts';

export interface CompanySetting {
  key: string;
  group: 'Company' | 'People' | 'Assistants';
  label: string;
  about: string;
  kind: 'text' | 'choice' | 'lines' | 'amount';
  options?: { value: string; label: string }[];
  /** What is set, as it is typed; a list has one entry to a line. */
  value: string;
  placeholder?: string;
}

export const companyNameFile = (root: string): string => companyRecord(root, 'company.json');
const URGENT = ['critical', 'high', 'medium', 'low'] as const;
const linesOf = (v: string): string[] => v.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
/** "name amount" to a line, as a record. */
const pairs = (v: string, what: string): [string, string][] => linesOf(v).map((l) => {
  const m = /^([\w-]+)\s*[:=\s]\s*(\S+)$/.exec(l);
  if (!m) throw new Error(`'${l}' is not ${what}`);
  return [m[1]!, m[2]!];
});

export function companySettings(root: string): CompanySetting[] {
  const s = readSettings(root);
  return [
    { key: 'name', group: 'Company', label: 'Company name', about: 'Shown at the top of the server and in reports.', kind: 'text', value: readRecord<{ name?: string }>(companyNameFile(root), {}).name ?? '' },
    { key: 'objectives', group: 'Company', label: 'What the company works toward', about: 'One objective to a line. The CPO and CEO assistants measure the work against them.', kind: 'lines', value: (s.objectives ?? []).join('\n'), placeholder: 'Ten paying customers by March' },
    { key: 'sign-in', group: 'People', label: 'Who somebody is', about: 'Whether a command that names a person needs that person\'s GitHub sign-in.', kind: 'choice', value: signInRequired(root) ? 'required' : 'optional', options: [{ value: 'required', label: 'Proven by their GitHub sign-in' }, { value: 'optional', label: 'Taken from what is typed' }] },
    { key: 'hiring', group: 'People', label: 'Adding a person needs', about: 'Each one is recorded either way.', kind: 'choice', value: String(hiringApprovals(root)), options: [{ value: '1', label: 'Any one company owner' }, { value: '2', label: 'Two people: one proposes, another approves' }] },
    { key: 'stay-signed-in', group: 'People', label: 'Staying signed in to the server', about: 'After this a person signs in with GitHub again. Someone who leaves is signed out at once, whatever is chosen.', kind: 'choice', value: sessionRule(root).stay, options: Object.entries(STAY).map(([value, o]) => ({ value, label: o.label })) },
    { key: 'terminal-sign-in', group: 'People', label: 'Opening the server\'s terminal', about: 'It can run anything on the server, so owners and system administrators confirm who they are when the sign-in is older.', kind: 'choice', value: sessionRule(root).terminal, options: Object.entries(CONFIRM).map(([value, o]) => ({ value, label: o.label })) },
    { key: 'agent-work', group: 'People', label: 'Record of agent work', about: 'One line for each finished run of a coding agent, in the company\'s records: who, which agent and repository, how long, how the checks went, the cost and the commits. Never what was said.', kind: 'choice', value: agentWorkKept(root) ? 'kept' : 'off', options: [{ value: 'off', label: 'Not kept' }, { value: 'kept', label: 'Kept for the company' }] },
    { key: 'repositories', group: 'Assistants', label: 'Repositories they read', about: 'owner/name, one to a line. The first is where they propose issues.', kind: 'lines', value: (s.repositories ?? []).join('\n'), placeholder: 'your-org/your-app' },
    ...(s.finance ? [{ key: 'month-budget', group: 'Assistants' as const, label: 'The company\'s monthly budget', about: `The CFO assistant compares ${s.finance.file} with it.`, kind: 'amount' as const, value: String(s.finance.monthBudget) }] : []),
    { key: 'budgets', group: 'Assistants', label: 'Most an assistant may spend a month', about: 'An assistant\'s name and US dollars, one to a line. Empty keeps each one\'s own limit; a higher amount changes nothing.', kind: 'lines', value: Object.entries(s.budgets ?? {}).map(([k, v]) => `${k} ${v}`).join('\n'), placeholder: 'architect 5' },
    { key: 'answer-within', group: 'Assistants', label: 'When an unanswered note moves up', about: 'By urgency, as 30m, 4h or 2d, one to a line. Empty is critical 4h, high 24h, medium 3d, low 7d.', kind: 'lines', value: Object.entries(s.escalation ?? {}).map(([k, v]) => `${k} ${v}`).join('\n'), placeholder: 'high 12h' },
  ];
}

/** Changes one. With people registered, only an owner or a system administrator does, and `as` is who. */
export function setCompanySetting(root: string, key: string, value: string, as: string | undefined, api: GitHubApi): string {
  const one = companySettings(root).find((x) => x.key === key);
  if (!one) throw new Error(`there is no company setting '${key}'; onecrew company settings lists them`);
  if (hasRegistry(root)) {
    const who = deciding(root, as);
    if (!(SIGN_IN_OWNERS as readonly string[]).includes(who.authority)) throw new Error(`refused: only ${SIGN_IN_OWNERS.join(' or ')} may change the company's settings; ${who.employee.id} is ${who.authority}`);
  }
  if (one.options && !one.options.some((o) => o.value === value)) throw new Error(`${key} is ${one.options.map((o) => o.value).join(' or ')}`);
  const roles = (change: object): void => writeSettings(root, { ...readSettings(root), ...change });
  if (key === 'name') {
    const name = value.trim();
    if (!name || name.length > 100) throw new Error('the company name is 1 to 100 characters');
    mkdirSync(dirname(companyNameFile(root)), { recursive: true });
    writeJsonAtomic(companyNameFile(root), { version: 1, ...readRecord<object>(companyNameFile(root), {}), name });
  }
  if (key === 'objectives') setObjectives(root, linesOf(value));
  if (key === 'sign-in') setSignInRequired(root, value === 'required', 'me', api);
  if (key === 'hiring') { if (!as) throw new Error('refused: say who you are with --as <your id>'); setHiringApprovals(root, value === '1' ? 1 : 2, as); }
  if (key === 'stay-signed-in') setSessionRule(root, { stay: value });
  if (key === 'terminal-sign-in') setSessionRule(root, { terminal: value });
  if (key === 'agent-work') keepAgentWork(root, value === 'kept', as);
  if (key === 'repositories') setRepositories(root, linesOf(value));
  if (key === 'month-budget') { const n = Number(value); if (!(n > 0)) throw new Error('the monthly budget is an amount above 0'); roles({ finance: { ...readSettings(root).finance!, monthBudget: n } }); }
  if (key === 'budgets') {
    const all = Object.fromEntries(pairs(value, 'an assistant and an amount, such as architect 5').map(([k, v]) => { if (!(Number(v) >= 0)) throw new Error(`'${v}' is not an amount`); return [k, Number(v)]; }));
    roles({ budgets: all });
  }
  if (key === 'answer-within') {
    const all = Object.fromEntries(pairs(value, 'an urgency and a time, such as high 12h'));
    for (const k of Object.keys(all)) if (!(URGENT as readonly string[]).includes(k)) throw new Error(`'${k}' is not one of ${URGENT.join(', ')}`);
    // Read by the rule itself first, so what it would refuse is never saved.
    deadlines({ escalation: all });
    roles({ escalation: Object.keys(all).length ? all : undefined });
  }
  return `${one.label}: ${linesOf(value).join(', ') || 'not set'}.`;
}
