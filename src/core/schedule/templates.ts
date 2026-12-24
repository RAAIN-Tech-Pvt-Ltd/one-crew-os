/**
 * Job templates: a job's settings without its name and its time, so a good setup is made once. Three places, the
 * nearest wins: the repository (`.onecrew/job-templates.json`, shared with the team), the person (their data folder,
 * every repository), and the ones that ship with the product. A template names no secret and no account that
 * only one person has unless the person put it there; `schedule template show` prints exactly what it holds.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dataHome } from '../paths.ts';
import { readJson, writeJsonAtomic } from '../state.ts';
import type { Job } from './schedule.ts';

export type Template = Partial<Omit<Job, 'id' | 'at' | 'paused' | 'lastRun'>> & { description?: string };
export type Scope = 'repo' | 'user' | 'built-in';

/** What every research template asks of the agent, so the result can be trusted and checked. */
const RESEARCH = 'Search the web and read the sources yourself. Every figure and claim names its source (a link and the date you read it); what you could not find is written as missing, never invented; an estimate is labelled an assumption. Write the result as one markdown document under .docs/research/, with a short summary first, the findings, the options with a recommendation, and the open questions a person must decide. Change nothing else.';
const study = (what: string, extra = ''): Template => ({ description: what, check: 'agent', agent: 'any', mode: 'propose', budgetUsd: 4, maxFiles: 5, autonomy: 'guarded', timeoutMinutes: 60, routes: { plan: { model: 'heavy' }, implement: { model: 'standard' }, review: { model: 'heavy' } }, prompt: `${what}. ${extra} ${RESEARCH}`.replace(/\s+/g, ' ').trim() });

/** What ships with the product. Each is a starting point to change, not a promise about a repository. */
export const BUILT_IN: Readonly<Record<string, Template>> = {
  'fix-audit-findings': { description: 'Find and fix what the audit reports, as a draft pull request, within a small budget', check: 'agent', agent: 'any', fromCheck: 'audit', mode: 'propose', budgetUsd: 2, maxFiles: 10, autonomy: 'guarded' },
  'todo-burndown': { description: 'Work through the open items of a todo document, as a draft pull request', check: 'agent', agent: 'any', files: ['TODO.md'], mode: 'propose', budgetUsd: 3, maxFiles: 15, autonomy: 'guarded' },
  'issue-fixer': { description: 'Take GitHub issues (add --issue 12,15), plan, implement and have the change reviewed, as a draft pull request', check: 'agent', agent: 'any', mode: 'propose', budgetUsd: 5, maxFiles: 15, autonomy: 'guarded', routes: { plan: { model: 'heavy' }, implement: { model: 'standard' }, review: { model: 'heavy' } } },
  'overnight-unattended': { description: 'Runs without you: decides for itself, switches accounts and providers at a limit, waits for a reset, delivers a branch with a change record', check: 'agent', agent: 'any', mode: 'branch', budgetUsd: 10, maxFiles: 20, autonomy: 'autonomous', timeoutMinutes: 120, verify: 'node bin/onecrew.js standards check' },
  'fix-failing-tests': { description: 'Run every test suite, find what fails and fix the cause (never the test), as a draft pull request', check: 'agent', agent: 'any', fromCheck: 'tests', mode: 'propose', budgetUsd: 4, maxFiles: 10, autonomy: 'guarded', verify: 'node bin/onecrew.js standards check' },
  'fix-security-findings': { description: 'Fix secrets, risky patterns and vulnerable dependencies the security check reports, as a draft pull request', check: 'agent', agent: 'any', fromCheck: 'security', mode: 'propose', budgetUsd: 3, maxFiles: 10, autonomy: 'guarded' },
  'fix-governance-drift': { description: 'Restore rules, hooks and checks that are no longer wired, as a draft pull request', check: 'agent', agent: 'any', fromCheck: 'governance', mode: 'propose', budgetUsd: 2, maxFiles: 10, autonomy: 'guarded' },
  'resolve-todo-comments': { description: 'Fix the clear TODO, FIXME and HACK comments in the code, and say why for the rest', check: 'agent', agent: 'any', fromCheck: 'todos', mode: 'propose', budgetUsd: 3, maxFiles: 15, autonomy: 'guarded' },
  'fix-code-insights': { description: 'Remove conflict markers, focused tests and unexplained suppressions; document undocumented variables', check: 'agent', agent: 'any', fromCheck: 'insights', mode: 'propose', budgetUsd: 3, maxFiles: 15, autonomy: 'guarded' },
  'upgrade-dependencies': { description: 'Update dependencies one at a time, run the checks after each, keep only the updates that pass', check: 'agent', agent: 'any', prompt: 'Update this repository dependencies one at a time, smallest risk first. After each update run the repository checks; keep it only if they pass, otherwise revert it and note why.', mode: 'propose', budgetUsd: 4, maxFiles: 15, autonomy: 'guarded', verify: 'node bin/onecrew.js standards check' },
  'write-missing-tests': { description: 'Find important code with no test and write tests that fail when its behavior breaks', check: 'agent', agent: 'any', prompt: 'Find the least tested, most important code in this repository and add tests for its real behavior. Each new test must fail when the behavior it guards is broken.', mode: 'propose', budgetUsd: 4, maxFiles: 15, autonomy: 'guarded' },
  'refresh-docs': { description: 'Make the documentation match the code: wrong commands, flags, paths and examples', check: 'agent', agent: 'any', prompt: 'Compare the documentation with the code. Fix every claim that no longer matches, and say what you could not verify.', mode: 'propose', budgetUsd: 3, maxFiles: 20, autonomy: 'guarded' },
  'review-latest-changes': { description: 'Read the latest commits as a reviewer would and report problems, changing nothing', check: 'agent', agent: 'any', prompt: 'Review the most recent commits for correctness, tests, security and documentation. Report findings with evidence; do not change files.', mode: 'report', budgetUsd: 2, maxFiles: 10, autonomy: 'ask', routes: { implement: { model: 'heavy' } } },
  'triage-issues': { description: 'Read the open issues, group duplicates, say which are ready and which need a decision; changes nothing', check: 'agent', agent: 'any', prompt: 'Read the open GitHub issues. Group duplicates, say which are ready to build and which need a decision from a person, and give a suggested order.', mode: 'report', budgetUsd: 2, maxFiles: 10, autonomy: 'ask' },
  'weekly-health-report': { description: 'Once a week: what changed, what is failing, and what to do first; reports only', check: 'agent', agent: 'any', fromCheck: 'checks-full', mode: 'report', budgetUsd: 2, maxFiles: 10, autonomy: 'ask' },
  'plan-first-feature': { description: 'Plan with a heavy-tier model, build with a standard one, review with a heavy one, each on whichever provider has room; add what to build with --prompt or --issue', check: 'agent', agent: 'any', mode: 'propose', budgetUsd: 8, maxFiles: 25, autonomy: 'guarded', routes: { plan: { model: 'heavy' }, implement: { model: 'standard' }, review: { model: 'heavy' } } },
  'cheap-and-steady': { description: 'A standard-tier model for every step, on any account of any provider, switching at limits: long, low-risk work; add what to do with --prompt', check: 'agent', agent: 'any', mode: 'branch', budgetUsd: 6, maxFiles: 20, autonomy: 'guarded', routes: { implement: { model: 'standard' } } },
  'report-only': { description: 'Says what an agent would change and keeps nothing: a safe first run', check: 'agent', agent: 'any', mode: 'report', budgetUsd: 1, maxFiles: 10, autonomy: 'ask' },
  'research-market': study('Research the market for this product: size, segments, trends, demand and who pays', 'Add your own task with --task.'),
  'research-competitors': study('Analyze the competitors and substitutes: what they offer, pricing, strengths, gaps and how this product differs', 'Add the product or market with --task.'),
  'analyze-finances': study('Analyze the finances: revenue, costs, unit economics, runway and the assumptions behind each number', 'Read the finance models in this repository first; add your own question with --task.'),
  'analyze-customers': study('Find and summarize who the customers are, what they ask for, what they complain about and what they would pay for', 'Use public reviews, forums and issues; add your own question with --task.'),
  'plan-business': study('Plan the business: the offer, customers, channels, pricing, costs and the first ninety days', 'Add what the business is with --task.'),
  'plan-product-features': study('Plan the features: what to build first and why, with the evidence for each, its effort and its risks', 'Read the open issues and the work map; add your goal with --task.'),
  'analyze-issues': study('Analyze the open issues: group them by cause, rank them by impact, and say what to fix first and what to drop', 'Read the issues with gh; add your own question with --task.'),
  'research-technology': study('Compare the technical options for a decision: how each works, cost, maturity, risk and a recommendation', 'Add the decision with --task.'),
  'plan-development': study('Make an end to end development plan: the stages, the order, who or what is needed, the checks and the risks', 'Read the repository first; add the goal with --task.'),
  'research-end-to-end': study('Research, analyze and plan end to end: the market, the competitors, the money, the customers, the features and the plan, each with its sources', 'Add the product or idea with --task.'),
};

/** How the Templates screen groups the built-in ones; a person's own come under their own headings. */
export const GROUPS: readonly { name: string; about: string; members: readonly string[] }[] = [
  { name: 'Fix what a check finds', about: 'An agent reads a check and fixes the cause, as a draft pull request', members: ['fix-audit-findings', 'fix-failing-tests', 'fix-security-findings', 'fix-governance-drift', 'resolve-todo-comments', 'fix-code-insights'] },
  { name: 'Keep the code healthy', about: 'Regular upkeep that nobody wants to do by hand', members: ['upgrade-dependencies', 'write-missing-tests', 'refresh-docs'] },
  { name: 'Build from a list', about: 'Work from issues, a todo document or a plan', members: ['issue-fixer', 'todo-burndown', 'plan-first-feature', 'cheap-and-steady'] },
  { name: 'Read and report only', about: 'Changes nothing: safe first runs and regular reports', members: ['report-only', 'review-latest-changes', 'triage-issues', 'weekly-health-report'] },
  { name: 'Research, analyze and plan', about: 'Searches the web and your repository, cites every source, and delivers a document: market, competitors, finances, customers, features, issues, technology, plans. Add your task with --task', members: ['research-end-to-end', 'research-market', 'research-competitors', 'analyze-finances', 'analyze-customers', 'plan-business', 'plan-product-features', 'analyze-issues', 'research-technology', 'plan-development'] },
  { name: 'Run without you', about: 'Decides for itself, continues through limits and outages, leaves a record', members: ['overnight-unattended'] },
];

export const groupOf = (f: { name: string; scope: Scope }): string => (f.scope === 'user' ? 'Yours, on every repository' : f.scope === 'repo' ? 'Saved in this repository' : (GROUPS.find((g) => g.members.includes(f.name))?.name ?? 'Other'));

const userFile = (home?: string): string => join(home ?? dataHome(), 'job-templates.json');
const repoFile = (root: string): string => join(root, '.onecrew', 'job-templates.json');

type Store = Record<string, Template>;
const read = (file: string): Store => readJson<Store>(file, {});

export interface Found { name: string; scope: Scope; template: Template }

/** Every template visible here: the repository's over the person's over the built-in ones. */
export function listTemplates(root: string, home?: string): Found[] {
  const seen = new Map<string, Found>();
  for (const [name, template] of Object.entries(BUILT_IN)) seen.set(name, { name, scope: 'built-in', template });
  for (const [name, template] of Object.entries(read(userFile(home)))) seen.set(name, { name, scope: 'user', template });
  for (const [name, template] of Object.entries(read(repoFile(root)))) seen.set(name, { name, scope: 'repo', template });
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const findTemplate = (root: string, name: string, home?: string): Found | undefined => listTemplates(root, home).find((t) => t.name === name);

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The settings of a job worth keeping: no name, no time, no pause, no run state. */
export function templateOf(job: Job, description?: string): Template {
  const { id: _id, at: _at, paused: _paused, ...rest } = job as Job & { lastRun?: unknown };
  delete (rest as { lastRun?: unknown }).lastRun;
  return { ...(description ? { description } : {}), ...rest };
}

export function saveTemplate(root: string, name: string, template: Template, scope: 'repo' | 'user', home?: string): string {
  if (!NAME.test(name)) throw new Error('a template name is lowercase letters, digits and dashes');
  const file = scope === 'repo' ? repoFile(root) : userFile(home);
  mkdirSync(join(file, '..'), { recursive: true });
  const all = read(file);
  all[name] = template;
  writeJsonAtomic(file, all);
  return file;
}

export function removeTemplate(root: string, name: string, scope: 'repo' | 'user', home?: string): boolean {
  const file = scope === 'repo' ? repoFile(root) : userFile(home);
  if (!existsSync(file)) return false;
  const all = read(file);
  if (!(name in all)) return false;
  delete all[name];
  writeJsonAtomic(file, all);
  return true;
}
