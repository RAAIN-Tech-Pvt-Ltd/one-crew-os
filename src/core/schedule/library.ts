/**
 * Ready-made jobs, for every department: what each gives, an example of the result, what it needs, and one to four plain
 * questions whose answers complete its task. A `briefing` reads what the person may read and writes a report; it needs no
 * repository and changes nothing. An `agent` works in a repository. The company adds its own (`shared.ts`).
 */
import { createHash } from 'node:crypto';
import { BUILT_IN, GROUPS } from './templates.ts';

export type Need = 'repository' | 'github' | 'drive';
export interface Question {
  name: string; label: string;
  kind: 'text' | 'area' | 'number' | 'choice' | 'repository' | 'person' | 'folder';
  example?: string; options?: readonly string[]; value?: string;
  /** Left out of the task when nothing is answered; without it an answer is required. */
  optional?: boolean;
}
export const KINDS = ['briefing', 'agent', 'check', 'pulls'] as const;
export type Kind = (typeof KINDS)[number];
export interface Ready {
  name: string; title: string;
  /** What the person gets, in one sentence. */
  gives: string;
  sample: readonly string[];
  /** Department ids; none means everyone. */
  departments: readonly string[];
  kind: Kind;
  needs: readonly Need[];
  at: string;
  /** The most one run may spend, in US dollars. */
  budget: number;
  mode?: 'report' | 'propose' | 'branch';
  check?: string;
  questions: readonly Question[];
  /** The instruction, with `{name}` where an answer goes. A sentence in `[[ ]]` is left out when its answer is empty. */
  task: string;
  /** Part of the set a new person of these departments can add in one step. */
  starter?: boolean;
}

const REPORT = 'Lead with what needs a decision or an answer. Name the person and the date for each item where the sources give them. Leave out a heading that has nothing under it, and say plainly when nothing needs attention.';
type Extra = Partial<Pick<Ready, 'needs' | 'questions' | 'at' | 'budget' | 'starter'>>;
const brief = (name: string, title: string, departments: readonly string[], gives: string, sample: readonly string[], task: string, o: Extra = {}): Ready =>
  ({ name, title, gives, sample, departments, kind: 'briefing', needs: [], at: 'weekly mon 08:00', budget: 0.5, questions: [], ...o, task: `${task} ${REPORT}` });
const code = (name: string, title: string, departments: readonly string[], gives: string, sample: readonly string[], task: string, o: Extra & { mode?: Ready['mode'] } = {}): Ready =>
  ({ name, title, gives, sample, departments, kind: 'agent', needs: ['repository'], at: 'daily 02:00', budget: 2, mode: 'report', questions: [], ...o, task });

const E = ['engineering'], P = ['product', 'design'], L = ['leadership'], M = ['marketing'], S = ['sales'], C = ['customer-success'], O = ['operations'], H = ['hr'], F = ['finance'];
const topic = (label: string, example: string): Question => ({ name: 'topic', label, kind: 'text', example });
const folder: Question = { name: 'folder', label: 'Folder to look in', kind: 'folder', optional: true };

const BRIEFINGS: readonly Ready[] = [
  brief('my-day', 'My day', [], 'What waits for you today and what changed since yesterday.', ['Two things wait for you', '- Review #214 "New checkout" (asked by Sam yesterday)', '- Issue #198 is due today'], 'Write my plan for today: the issues and pull requests assigned to me or waiting for my review, what is due today or late, and what changed since yesterday in the work I follow.', { at: 'weekdays 08:30', starter: true }),
  brief('my-week', 'My week', [], 'What you finished, what is still open and what comes next.', ['Finished: 6 issues, 4 pull requests', 'Still open: #187, no change for 5 days'], 'Sum up my week: what I finished, what is still open and for how long, and what should come first next week.', { at: 'weekly fri 16:00', starter: true }),
  brief('waiting-on-me', 'Waiting on me', [], 'Everything that others cannot finish until you answer.', ['3 people wait for you', '- Decision D-12: approve the contractor (Dana, 4 days)'], 'List everything that waits for an answer, a review or a decision from me, the longest wait first, with who waits and what they need.', { at: 'weekdays 13:00', starter: true }),
  brief('meeting-preparation', 'Meeting preparation', [], 'One page to read before a meeting: where things stand, open questions, what to decide.', ['To decide: move the launch to 14 May?', 'Last agreed: Lee sends the prices'], 'Prepare one page for a meeting about {topic}: where it stands, what was agreed before, what is open, and what should be decided. [[The meeting is with {people}.]]', { at: 'weekly mon 07:30', questions: [topic('What the meeting is about', 'Weekly product meeting'), { name: 'people', label: 'Who is there', kind: 'text', example: 'Sam, Dana and the design team', optional: true }] }),
  brief('project-changes', 'What changed in my projects', [], 'The issues, pull requests and documents that changed, project by project.', ['Shop: 5 changes', '- "Refunds" is done; "Gift cards" was opened'], 'Tell me what changed in the last week in the projects and repositories I may read, project by project. [[Look mainly at {topic}.]]', { questions: [{ ...topic('Only one project', 'Shop'), optional: true }] }),

  brief('company-brief', 'Monday company brief', L, 'The state of the company on one page.', ['On track: 4 of 6 projects', 'Needs you: the hiring decision for support'], 'Write a one-page brief of the company: each project and whether it moves, what was finished last week, what is late, the decisions that are open, and what the assistants reported.', { starter: true }),
  brief('decisions-waiting', 'Decisions waiting', [...L, ...O], 'Every open decision, how long it waits and who must answer.', ['D-14 New office lease: waits 6 days for an owner'], 'List the decisions that are proposed and not yet answered, the longest wait first: what is asked, who proposed it, who may answer and what depends on it.', { at: 'weekdays 09:00', starter: true }),
  brief('spending-review', 'Spending against limits', [...L, ...F], 'What was spent, compared with the limits written in your documents.', ['Software: 82% of the year used in 60% of the time'], 'Compare the spending in the documents and records I may read with the limits or budgets they set. Say which figures have no limit and which limits have no figure. [[Start with {folder}.]]', { at: 'monthly 2 08:00', needs: ['drive'], questions: [folder] }),
  brief('risks', 'Risks this week', [...L, ...O], 'What could go wrong soon, with the evidence for each.', ['High: one person knows the billing code (3 late issues)'], 'List what could go wrong in the next weeks: late work, work nobody holds, repeated failures and decisions that block others. Give the evidence and a next step for each, the most serious first.', { starter: true }),
  brief('monthly-review', 'Monthly review draft', L, 'A first draft of the monthly review for you to finish.', ['Highlights / What we missed / Next month'], 'Draft the monthly review: highlights, what was missed and why, numbers found in the documents, and the plan for next month. Mark each gap a person must fill in.', { at: 'monthly 1 08:00' }),

  brief('team-standup', 'Team standup', [...E, ...P], 'What the team did since the last working day and what is stuck.', ['Done: #201, #204', 'Stuck: #199, waits for a review for 3 days'], 'Write the standup of the team: what was finished since the last working day, what each person works on, and what is stuck and why.', { at: 'weekdays 09:15', needs: ['github'], starter: true }),
  brief('stale-pull-requests', 'Pull requests that wait', E, 'Pull requests nobody touched for some days, and whose turn it is.', ['#187 waits 6 days for Sam to review'], 'List the open pull requests with no change for {days} days or more: whose turn it is, what blocks each, and which should be closed.', { at: 'weekdays 10:00', needs: ['github'], questions: [{ name: 'days', label: 'Days without a change', kind: 'number', value: '3' }], starter: true }),
  brief('release-readiness', 'Ready to release?', [...E, ...P], 'What still stands between you and the next release.', ['Not ready: 2 open bugs marked for this release'], 'Say whether the next release is ready: open bugs and pull requests meant for it, failing checks and missing notes. [[The release is {topic}.]] End with what is left to do, in order.', { at: 'weekly thu 09:00', needs: ['github'], questions: [{ ...topic('Which release', 'Version 2.4'), optional: true }] }),
  brief('incident-summary', 'Incident summary draft', [...E, 'it'], 'A timeline and causes from the issues and documents about one incident.', ['14:05 payments fail / 14:20 reverted'], 'Draft an incident summary about {topic}: timeline, effect on customers, cause, what fixed it, and follow-up actions with a suggested owner. Do not guess a cause that no source gives.', { at: 'weekly fri 15:00', needs: ['github'], questions: [topic('Which incident', 'Payments failed on 3 May')] }),

  brief('feedback-themes', 'Feedback themes', [...P, ...C], 'What people ask for and complain about, grouped and counted.', ['Export to Excel: 7 requests (up from 3)'], 'Group the feedback in issues and documents by theme. For each: how many mentions, two short examples with their source, and whether an issue exists. [[Look mainly at {topic}.]]', { needs: ['github'], questions: [{ ...topic('Only one area', 'Checkout'), optional: true }], starter: true }),
  brief('backlog-tidy-up', 'Backlog tidy-up', P, 'Issues to close, join or rewrite, as a list you can work through.', ['Join #88 and #131: both ask for dark mode'], 'Go through the open issues and list which are duplicates, which are out of date, which lack what is needed to start, and which five matter most. Change nothing.', { needs: ['github'], at: 'monthly 1 09:00', starter: true }),
  brief('release-notes', 'Release notes draft', [...P, ...M], 'Notes that customers understand, from what was merged.', ['New: pay with a gift card'], 'Draft release notes for customers from the pull requests merged in the last {days} days: what is new, what is better, what was fixed. Plain words, no internal names, and a list of items you left out.', { needs: ['github'], questions: [{ name: 'days', label: 'Days to look back', kind: 'number', value: '14' }] }),
  brief('specification-gaps', 'Gaps in a specification', P, 'Questions a specification leaves open before work starts.', ['Not said: what happens when a card expires'], 'Read the documents and issues about {topic} and list what they leave open: missing cases, contradictions, and words that can be read in two ways. Put each as a question to answer.', { questions: [topic('What the specification is about', 'Refunds')] }),

  brief('content-calendar', 'Content calendar', M, 'Ideas for the coming week, each tied to something that really happened.', ['Tue: how gift cards work (released last week)'], 'Propose a content calendar for next week for {channel}: one idea for each working day, what in the sources it is based on, and who could check it.', { at: 'weekly thu 10:00', questions: [{ name: 'channel', label: 'Where it is published', kind: 'text', example: 'LinkedIn and the blog' }] }),
  brief('post-drafts', 'Post drafts', M, 'Three drafts to choose from. Nothing is published.', ['Draft 1 (short): "You can now..."'], 'Write three drafts of a post about {topic} for {channel}, in a {tone} tone, using only facts from the sources. Mark any claim a person must check. Publish nothing.', { questions: [topic('What it is about', 'Our newest feature'), { name: 'channel', label: 'Where it is published', kind: 'choice', options: ['LinkedIn', 'X', 'Facebook', 'Instagram', 'the blog'] }, { name: 'tone', label: 'Tone', kind: 'choice', options: ['friendly', 'factual', 'playful'] }] }),
  brief('competitor-notes', 'Competitor notes', [...M, ...S, ...P], 'What your own notes say about competitors, and what is out of date.', ['Northwind: price noted in January, check again'], 'Sum up what our documents and issues say about our competitors: what they offer, prices, where we win and lose, and which notes are older than three months. [[Look mainly at {topic}.]]', { at: 'monthly 1 10:00', questions: [{ ...topic('Only one competitor', 'Northwind'), optional: true }] }),
  brief('account-research', 'Before a customer call', [...S, ...C], 'Everything your records say about one customer, on one page.', ['Asked twice for an export; contract until June'], 'Prepare me for a call with {topic}: what our records and documents say about them, what they asked for, what is open, and three questions worth asking.', { questions: [topic('Customer', 'Northwind Traders')] }),
  brief('follow-ups', 'Follow-up list', S, 'Who should hear from you this week, and about what.', ['Northwind: promised prices on 2 May, not sent'], 'List the customers and leads in the documents I may read where something was promised or nobody wrote for {days} days, with a suggested next step. Send nothing.', { at: 'weekdays 08:45', needs: ['drive'], questions: [{ name: 'days', label: 'Days without contact', kind: 'number', value: '7' }], starter: true }),
  brief('proposal-draft', 'Proposal draft', S, 'A first draft from your earlier proposals and price lists.', ['1. What you need 2. What we offer 3. Price'], 'Draft a proposal for {topic} about {need}, in the form of our earlier proposals. Take prices only from the sources, and mark what is missing.', { needs: ['drive'], questions: [topic('Customer', 'Northwind Traders'), { name: 'need', label: 'What they need', kind: 'area', example: 'A web shop with two languages by June' }] }),

  brief('repeated-questions', 'Repeated questions', C, 'What customers ask again and again, with an answer to reuse.', ['How do I change my plan? Asked 5 times'], 'Find questions that come up more than once in issues and documents. For each: how often, the best answer the sources give, and whether a help article exists.', { needs: ['github'], starter: true }),
  brief('help-article-gaps', 'Missing help articles', C, 'Articles that should exist, the most needed first.', ['Missing: how refunds work (4 questions)'], 'Compare what customers ask with the help documents we have. List missing or outdated articles, the most needed first, with an outline for the first three.', { at: 'monthly 1 09:00' }),
  brief('customers-at-risk', 'Customers at risk', [...C, ...S], 'Customers whose records show trouble, and why.', ['Northwind: 3 open problems, last reply 12 days ago'], 'From the records and documents I may read, list customers who show signs of trouble: open problems, complaints, no contact. Give the evidence for each and a next step. Do not score people.', { needs: ['drive'] }),

  brief('overdue-work', 'Overdue work', [...O, ...L], 'What is late, by how much, and who can move it.', ['Office move plan: 4 days late, Dana'], 'List work that is past its date or has not changed for two weeks, with who holds it and what it blocks. Say which dates look wrong.', { at: 'weekdays 09:00', starter: true }),
  brief('policy-review-dates', 'Policies to review', [...O, ...H, 'legal'], 'Policies past their review date, or with none.', ['Leave policy: reviewed 14 months ago'], 'List the policies and handbooks I may read with their last review date. Put first those older than a year or with no date or owner.', { at: 'monthly 1 09:00', starter: true }),
  brief('onboarding-progress', 'Onboarding progress', [...H, ...O], 'Where each new person stands and what is missing.', ['Lee: laptop yes, handbook not read'], 'From the records and documents I may read, say where each person who joined lately stands with their onboarding: what is done, what is missing and who should do it.', { starter: true }),
  brief('leave-overview', 'Leave overview', [...H, ...O], 'Who is away soon, and where cover is missing, from your leave documents.', ['12 to 16 May: Sam away, no cover for support'], 'From the leave documents I may read, list who is away in the next four weeks and where nobody covers their work. Give no reasons for anybody\'s leave.', { needs: ['drive'] }),
  brief('job-post-draft', 'Job post draft', H, 'A job post in the form of your earlier ones.', ['What you will do / What you bring / What we offer'], 'Draft a job post for {topic}, in the form of our earlier posts. [[It must say: {need}.]] Keep it free of wording that shuts people out, and mark what is missing.', { questions: [topic('Position', 'Customer support lead'), { name: 'need', label: 'What it must say', kind: 'area', example: 'Full time, remote, starts in June', optional: true }] }),

  brief('budget-review', 'Budget review', F, 'Figures that moved, with the document each comes from.', ['Hosting: +18% since last month'], 'Review the budget documents I may read: what changed since the last version, what is over its limit, and which figures do not add up. Show the sum for each. [[Start with {folder}.]]', { at: 'monthly 3 08:00', needs: ['drive'], questions: [folder] }),
  brief('renewals', 'Renewals coming up', [...F, 'legal', 'it', ...O], 'Contracts and subscriptions that renew or end soon.', ['Design tool: renews 1 June, notice by 1 May'], 'List contracts, licences and subscriptions in the documents I may read that renew or end in the next {days} days, with the date by which notice must be given.', { needs: ['drive'], questions: [{ name: 'days', label: 'Days to look ahead', kind: 'number', value: '60' }], starter: true }),
  brief('invoice-checklist', 'Invoice checklist', F, 'Invoices that are missing, late or do not match.', ['April invoice of Contoso: not found'], 'From the documents I may read, list invoices that look missing, unpaid past their date, entered twice, or different from the agreed price. Pay and send nothing.', { at: 'monthly 5 09:00', needs: ['drive'], starter: true }),
  brief('contract-dates', 'Contract dates and duties', ['legal'], 'Dates and duties in contracts that need action.', ['Contoso: report due each quarter, next 30 June'], 'List the dates and duties in the contracts I may read that need action in the next three months, with the clause each comes from. This is a list, not legal advice.', { at: 'monthly 1 09:00', needs: ['drive'], starter: true }),
  brief('access-review', 'Access review', ['it', ...L], 'Access that looks wrong for somebody\'s role, to check by hand.', ['Lee moved to Sales and still leads the project Shop'], 'From the company structure, the employee directory and the decisions I may read, list responsibilities and access that no longer fit somebody\'s position, and projects or departments without a lead. Change nothing.', { at: 'monthly 1 09:00', starter: true }),
];

const CODE: readonly Ready[] = [
  code('flaky-tests', 'Flaky tests', E, 'Tests that fail now and then, with the likely cause.', ['cart.test: fails 1 run in 8, depends on the clock'], 'Find tests in this repository that can fail without a code change: dependence on time, order, network or shared state. Run suspicious ones a few times. Report each with its evidence and a fix. Change no files.'),
  code('licence-check', 'Licence check', [...E, 'legal'], 'Dependencies whose licence needs a decision.', ['chart-lib: GPL-3.0, used in the shipped app'], 'List the licences of this repository\'s dependencies. Report the ones that are unknown or that put conditions on a product that is sold, and where each is used. Change no files.', { at: 'monthly 1 02:00' }),
  code('accessibility-review', 'Accessibility and wording review', [...P, ...E], 'Screens that are hard to use or to understand, with a fix for each.', ['The Pay button has no name for a screen reader'], 'Review the user interface code of this repository for accessibility problems (names, contrast, keyboard, focus) and for unclear wording. Report each with its file, who it affects and a fix. Change no files.', { at: 'weekly mon 02:00' }),
  code('vulnerable-packages', 'Vulnerable packages', ['it', ...E], 'Packages with a known security problem, updated in a draft pull request.', ['Draft pull request: update 2 packages, tests pass'], 'Find dependencies of this repository with a known security problem. Update each to the smallest version that fixes it, run the repository\'s checks after each, keep only updates that pass, and say what is left.', { mode: 'propose', at: 'weekdays 02:00', starter: true }),
  { name: 'pull-request-tests', title: 'Test every open pull request', gives: 'Each open pull request is tested at its newest commit, with the result on it.', sample: ['#214: 12 cases passed, 1 failed'], departments: E, kind: 'pulls', needs: ['repository', 'github'], at: 'every 30m', budget: 0, questions: [], task: '' },
  { name: 'nightly-audit', title: 'Nightly repository audit', gives: 'Secrets, dependencies, licence and automation checked every night.', sample: ['Found: 1 dependency with a security notice'], departments: E, kind: 'check', check: 'audit', needs: ['repository'], at: 'daily 02:00', budget: 0, questions: [], task: '' },
];

/** What a built-in template asks for when it says nothing by itself; the answer becomes part of the task. */
const ASKS: Readonly<Record<string, { title?: string; q: Question; task: string }>> = {
  'todo-burndown': { q: { name: 'file', label: 'The list to work from', kind: 'text', value: 'TODO.md' }, task: 'Work through the open items in {file}, the most important first. Tick each one you finish.' },
  'issue-fixer': { title: 'Fix GitHub issues', q: { name: 'issues', label: 'Issue numbers', kind: 'text', example: '12, 15' }, task: 'Read GitHub issues {issues}. Plan, implement and test a fix for each, one at a time.' },
  'overnight-unattended': { title: 'Work through the night', q: { name: 'goal', label: 'What it should do', kind: 'area', example: 'Finish the settings page described in docs/settings.md' }, task: '{goal}' },
  'plan-first-feature': { title: 'Plan, build and review a feature', q: { name: 'goal', label: 'What to build', kind: 'area', example: 'Let customers export their orders to a file' }, task: 'Plan first, then build and test this: {goal}' },
  'cheap-and-steady': { title: 'Long, simple work at low cost', q: { name: 'goal', label: 'What it should do', kind: 'area', example: 'Move the remaining pages to the new layout' }, task: '{goal}' },
  'report-only': { title: 'Try it without changing anything', q: { name: 'goal', label: 'What to look at', kind: 'area', example: 'How hard would it be to add a second language?' }, task: 'Look at this and report what you would change. Change no files: {goal}' },
};
/** The task of a template that otherwise starts from a check's finding. */
const FROM: Readonly<Record<string, string>> = {
  'fix-audit-findings': 'Audit this repository: secrets, dependencies, licence and automation. Fix the cause of what you find, run the checks, and say what you left.',
  'fix-failing-tests': 'Run every test of this repository. Fix the cause of each failure in the code, never by weakening the test.',
  'fix-security-findings': 'Look for secrets, risky patterns and vulnerable dependencies in this repository. Fix each at its cause and run the checks.',
  'fix-governance-drift': 'Check that the rules, hooks and automatic checks of this repository are still connected. Restore those that are not.',
  'resolve-todo-comments': 'Go through the TODO, FIXME and HACK comments. Fix the clear ones and say why for the rest.',
  'fix-code-insights': 'Remove leftover conflict markers and tests that switch others off, explain or remove suppressed warnings, and document undocumented variables.',
  'weekly-health-report': 'Report on the health of this repository: what changed this week, which checks and tests fail, and what to do first. Change no files.',
};
const FOR: Readonly<Record<string, readonly string[]>> = {
  'research-market': [...M, ...L, ...S], 'research-competitors': [...M, ...S, ...P], 'analyze-finances': [...F, ...L], 'analyze-customers': [...M, ...C, ...S], 'plan-business': L,
  'plan-product-features': P, 'analyze-issues': [...P, ...E], 'research-technology': E, 'plan-development': E, 'research-end-to-end': [...L, ...P], 'triage-issues': [...E, ...P],
};
const LEFT: Record<string, string[]> = { report: ['A report of what was found; no file is changed'], propose: ['A draft pull request with the change, what was checked and what is left'], branch: ['A branch with the change and a record of what was done'] };

function builtIn(): Ready[] {
  return Object.entries(BUILT_IN).map(([name, t]) => {
    const asks = ASKS[name], study = GROUPS.find((g) => g.members.includes(name))?.name.startsWith('Research') === true;
    const questions: Question[] = asks ? [asks.q] : study ? [topic('What it is about', 'Our web shop for small bakeries')] : [];
    const mode = t.mode === 'push' ? 'branch' : t.mode ?? 'report', words = name.replace(/-/g, ' ');
    return {
      name, title: asks?.title ?? words.charAt(0).toUpperCase() + words.slice(1), gives: (t.description ?? words).replace(/ ?\(add [^)]*\)|[;,] add what[^;,]*$/g, ''), sample: LEFT[mode]!, departments: FOR[name] ?? E, kind: 'agent' as const,
      needs: ['repository' as const], at: study ? 'weekly mon 02:00' : 'daily 02:00', budget: t.budgetUsd ?? 2, mode, questions,
      task: asks?.task ?? FROM[name] ?? (study ? `${(t.prompt ?? '').replace(/;? ?\b[Aa]dd [^.]*with --task(?=\.)/, '').replace(/\s+\.|\s+/g, ' ')} It is about: {topic}` : t.prompt ?? words),
    };
  });
}

export const LIBRARY: readonly Ready[] = [...BRIEFINGS, ...CODE, ...builtIn()];

/** What identifies the words of a template, so a job made from it can tell that they changed since. */
export const wordsOf = (t: Pick<Ready, 'task' | 'questions'>): string => createHash('sha256').update(JSON.stringify([t.task, t.questions.map((q) => q.name)])).digest('hex').slice(0, 12);

const LONGEST = 1_500;
/** The answers a template needs, checked and with its own values where nothing was typed. */
export function answersFor(t: Pick<Ready, 'questions'>, given: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of t.questions) {
    const raw = given[q.name], v = (typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '').trim() || (q.value ?? '');
    if (!v) { if (q.optional) continue; throw new Error(`answer first: ${q.label}`); }
    if (v.length > LONGEST) throw new Error(`${q.label}: at most ${LONGEST} characters`);
    if (q.kind === 'number' && !/^\d{1,4}$/.test(v)) throw new Error(`${q.label}: a whole number, such as ${q.value ?? q.example ?? '7'}`);
    if (q.kind === 'choice' && !q.options?.includes(v)) throw new Error(`${q.label}: one of ${q.options?.join(', ')}`);
    out[q.name] = v;
  }
  return out;
}

/** The whole instruction. Answers are put in once, so one that looks like a placeholder stays as it was typed. */
export function fill(t: Pick<Ready, 'task' | 'questions'>, given: Readonly<Record<string, unknown>>): string {
  const a = answersFor(t, given), put = (s: string): string => s.replace(/\{(\w+)\}/g, (all, n: string) => (t.questions.some((q) => q.name === n) ? a[n] ?? '' : all));
  return t.task.replace(/\[\[(.+?)\]\]/g, (_, s: string) => ([...s.matchAll(/\{(\w+)\}/g)].every((m) => a[m[1]!]) ? s : '')).replace(/[^\S\n]{2,}/g, ' ').split('\n').map(put).join('\n').trim();
}
