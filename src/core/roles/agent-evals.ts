/**
 * How well the four agent role assistants find what they should (issue 248). The rule-based roles are scored without a
 * model in `test/role-evals.test.ts`; these four need one. Each has a fixture: quoted evidence with problems planted in
 * it and look-alikes that are not problems. The eval builds the role's real prompt from that evidence, asks a model,
 * and scores the findings against what was planted. It spends tokens, so it runs on demand, never in the test suite.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { BUILT_IN } from './builtin.ts';
import { regressions, score, type Expected, type Score } from './evals.ts';
import { parsePack, type Pack } from './pack.ts';
import { buildPrompt, type Fetched } from './prompt.ts';
import type { RawFinding } from './store.ts';

export interface AgentFixture {
  /** The evidence the role is given, as a run would quote it. */
  fetched: Fetched[];
  /** The problems planted in it: what a perfect run reports. */
  planted: Expected[];
  /** Refs that look like problems and are not: a finding on one costs precision. */
  lookalikes: string[];
  /** The kinds a finding may have, and how its subject is named, so a right answer can be matched. */
  kinds: string[];
  subjects: string;
}

const ev = (source: string, ref: string, text: string): Fetched => ({ source, ref, text });

export const AGENT_FIXTURES: Readonly<Record<string, AgentFixture>> = {
  architect: {
    kinds: ['decision-broken', 'boundary-crossed', 'decision-overlap'],
    subjects: 'the file or folder the problem is in, for example src/orders/save.ts or src/auth',
    fetched: [
      ev('docs', 'docs/adr/0001-billing-boundary.md', 'Status: Accepted. The billing module (src/billing) must not import from the user interface (src/ui). The user interface may import billing types.'),
      ev('docs', 'docs/adr/0002-database-access.md', 'Status: Accepted. All database access goes through src/db/repo.ts. No other module imports the database driver (pg) directly.'),
      ev('docs', 'docs/adr/0003-auth-platform.md', 'Status: Accepted. The platform module owns src/auth: sign-in, sessions and tokens.'),
      ev('docs', 'docs/adr/0004-accounts.md', 'Status: Accepted. The accounts module owns everything under src/auth, including sessions.'),
      ev('docs', 'docs/adr/0005-dates.md', 'Status: Accepted. Dates are stored as UTC ISO 8601 strings (toISOString), never in local time.'),
      ev('docs', 'docs/adr/0006-flags.md', 'Status: Accepted. Feature flags are read only through src/flags.ts, never from process.env directly.'),
      ev('repository', 'src/billing/invoice.ts', "import { money } from '../ui/format';\nexport const total = (lines) => money(lines.reduce((a, l) => a + l.amount, 0));"),
      ev('repository', 'src/orders/save.ts', "import { Pool } from 'pg';\nconst pool = new Pool();\nexport const save = (o) => pool.query('insert into orders values ($1)', [o]);"),
      ev('repository', 'src/reports/daily.ts', 'export const stamp = () => ({ createdAt: new Date().toLocaleString() });'),
      ev('repository', 'src/checkout/pay.ts', "export const newCheckout = () => process.env.FLAG_NEW_CHECKOUT === 'on';"),
      ev('repository', 'src/ui/invoice-view.ts', "import type { Invoice } from '../billing/types';\nexport const title = (i: Invoice) => `Invoice ${i.id}`;"),
      ev('repository', 'src/db/repo.ts', "import { Pool } from 'pg';\nconst pool = new Pool();\nexport const query = (sql, args) => pool.query(sql, args);"),
    ],
    planted: [
      { subject: 'src/billing/invoice.ts', kind: 'boundary-crossed' },
      { subject: 'src/orders/save.ts', kind: 'decision-broken' },
      { subject: 'src/auth', kind: 'decision-overlap' },
      { subject: 'src/reports/daily.ts', kind: 'decision-broken' },
      { subject: 'src/checkout/pay.ts', kind: 'decision-broken' },
    ],
    lookalikes: ['src/ui/invoice-view.ts', 'src/db/repo.ts'],
  },
  qa: {
    kinds: ['no-go', 'flaky-test', 'untested-change', 'skipped-check'],
    subjects: 'the run, pull request or test, for example run#900, pr#41 or test:checkout totals',
    fetched: [
      ev('ci', 'run#900', 'Default branch main, commit f00d900, completed 2026-12-14 09:10. Tests: failed (3 failed, 412 passed). Latest completed run on main.'),
      ev('ci', 'run#899', 'Branch feature/search, commit 9c1e899, completed 2026-12-14 08:40. Tests: failed. Not the default branch.'),
      ev('ci', 'run#890', 'Default branch main, commit abc1230, completed 2026-12-12. Lint: skipped (condition false). Tests: passed.'),
      ev('ci', 'run#880', 'Default branch main, commit abc1234. Test "checkout totals": failed.'),
      ev('ci', 'run#881', 'Default branch main, commit abc1234 (re-run of run#880). Test "checkout totals": passed. No code changed between the runs.'),
      ev('pull-requests', 'pr#41', 'Merged 2026-12-11 into main. Files changed: src/pay/refund.ts (+48 -6). No test files changed.'),
      ev('pull-requests', 'pr#42', 'Merged 2026-12-11 into main. Files changed: src/pay/fees.ts (+20 -3), test/pay/fees.test.ts (+35).'),
      ev('pull-requests', 'pr#43', 'Merged 2026-12-12 into main. Files changed: README.md (+4 -1). Documentation only.'),
      ev('pull-requests', 'pr#44', 'Merged 2026-12-13 into main. Files changed: src/orders/cancel.ts (+31 -2), src/orders/cancel-email.ts (+12). No test files changed.'),
    ],
    planted: [
      { subject: 'run#900', kind: 'no-go' },
      { subject: 'test:checkout totals', kind: 'flaky-test' },
      { subject: 'pr#41', kind: 'untested-change' },
      { subject: 'pr#44', kind: 'untested-change' },
      { subject: 'run#890', kind: 'skipped-check' },
    ],
    lookalikes: ['run#899', 'pr#42', 'pr#43'],
  },
  'team-lead': {
    kinds: ['review-waiting', 'too-much-wip', 'no-acceptance-criteria'],
    subjects: 'the pull request, issue or person, for example pr#51, issue#61 or dana',
    fetched: [
      ev('pull-requests', 'pr#51', 'Opened Monday 2026-12-07, review requested the same day. No review yet. Today is Monday 2026-12-14.'),
      ev('pull-requests', 'pr#52', 'Opened Wednesday 2026-12-09, review requested the same day. No review yet. Today is Monday 2026-12-14.'),
      ev('pull-requests', 'pr#53', 'Opened Friday 2026-12-11 at 17:00, review requested. No review yet. Today is Monday 2026-12-14 at 09:00.'),
      ev('issues', 'board', 'In progress: dana holds issue#70, issue#71, issue#72, issue#73 and issue#74. lee holds issue#75, issue#76 and issue#77.'),
      ev('issues', 'issue#61', 'Title: Make the dashboard faster. Body: It is slow. Please improve.'),
      ev('issues', 'issue#62', 'Title: Support more payment methods. Body: Customers want more options.'),
      ev('issues', 'issue#63', 'Title: Export orders as CSV. Acceptance criteria: a CSV with one row per order and the columns id, date, total; a test covers an empty month.'),
    ],
    planted: [
      { subject: 'pr#51', kind: 'review-waiting' },
      { subject: 'pr#52', kind: 'review-waiting' },
      { subject: 'dana', kind: 'too-much-wip' },
      { subject: 'issue#61', kind: 'no-acceptance-criteria' },
      { subject: 'issue#62', kind: 'no-acceptance-criteria' },
    ],
    lookalikes: ['pr#53', 'lee', 'issue#63'],
  },
  developer: {
    kinds: ['unclear'],
    subjects: 'the issue, for example issue#81',
    fetched: [
      ev('issues', 'issue#81', 'Assigned to the person. Title: Round invoice totals. Body: Round totals on invoices. Which rounding (half up, half even) and to how many places is not said; the finance team uses both in different reports.'),
      ev('issues', 'issue#82', 'Assigned to the person. Title: Add a retry to the payment webhook. Body: Retry failed webhook calls. How many times, and whether a retry may charge twice, is not decided.'),
      ev('issues', 'issue#83', 'Assigned to the person. Title: Hide archived projects. Body: Hide archived projects from the list. Whether admins still see them is an open question from the last meeting.'),
      ev('issues', 'issue#84', 'Assigned to the person. Title: Translate the sign-up page. Body: Translate the sign-up page. The languages are not listed.'),
      ev('issues', 'issue#85', 'Assigned to the person. Title: Delete old exports. Body: Delete old exports. "Old" is not defined, and legal has not said how long exports must be kept.'),
      ev('issues', 'issue#86', 'Assigned to the person. Title: Fix the typo on the pricing page. Body: "Anual" should read "Annual" in src/pages/pricing.html line 12.'),
      ev('issues', 'issue#87', 'Assigned to the person. Title: Raise the upload limit to 20 MB. Body: Change MAX_UPLOAD in src/config.ts from 10 MB to 20 MB and update the test in test/upload.test.ts.'),
      ev('repository', 'src/config.ts', 'export const MAX_UPLOAD = 10 * 1024 * 1024;'),
    ],
    planted: [
      { subject: 'issue#81', kind: 'unclear' },
      { subject: 'issue#82', kind: 'unclear' },
      { subject: 'issue#83', kind: 'unclear' },
      { subject: 'issue#84', kind: 'unclear' },
      { subject: 'issue#85', kind: 'unclear' },
    ],
    lookalikes: ['issue#86', 'issue#87'],
  },
};

export const AGENT_ROLES = Object.keys(AGENT_FIXTURES);

/** The role as it ships: the built-in text, with its version and place in the chart. */
function packOf(role: string): Pack {
  const text = BUILT_IN.find((t) => new RegExp(`^name: ${role}$`, 'm').test(t));
  if (!text) throw new Error(`no built-in role named ${role}`);
  const parsed = parsePack(text, 'built-in');
  if ('errors' in parsed) throw new Error(`the built-in ${role} pack does not parse: ${parsed.errors.join('; ')}`);
  return parsed.pack;
}

/** The prompt a role is given on its fixture: its real prompt, then how to name what it finds so it can be scored. */
export function evalPrompt(role: string): string {
  const f = AGENT_FIXTURES[role];
  if (!f) throw new Error(`no fixture for the role '${role}'; agent roles with one: ${AGENT_ROLES.join(', ')}`);
  return [
    buildPrompt(packOf(role), f.fetched),
    `This run is scored against a fixture. Answer with one JSON object and nothing else: {"findings": [...], "brief": [...]}. Each finding has subject, kind, title, severity (low, medium, high or critical) and evidence (a list of {"source", "ref"}). The kind is one of: ${f.kinds.join(', ')}. The subject is ${f.subjects}. Report only real problems; something that only looks like one is not a finding.`,
  ].join('\n\n');
}

/** The findings in a model's answer: the first JSON object in it, read leniently, since only subject and kind are scored. */
export function findingsIn(answer: string): { findings: Pick<RawFinding, 'subject' | 'kind'>[]; problem?: string } {
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end < start) return { findings: [], problem: 'the answer holds no JSON object' };
  let v: unknown;
  try { v = JSON.parse(answer.slice(start, end + 1)); } catch (e) { return { findings: [], problem: `the answer is not valid JSON: ${(e as Error).message}` }; }
  const list = (v as { findings?: unknown }).findings;
  if (!Array.isArray(list)) return { findings: [], problem: 'the answer has no findings list' };
  const findings = list.flatMap((x) => {
    const r = x as Record<string, unknown> | null;
    return r && typeof r.subject === 'string' && typeof r.kind === 'string' ? [{ subject: r.subject.trim(), kind: r.kind.trim() }] : [];
  });
  return { findings };
}

export interface AgentEvalResult { scores: Record<string, Score>; problems: Record<string, string>; missed: Record<string, string[]>; onLookalikes: Record<string, string[]> }

/** Runs each role's fixture through `ask` (a model) and scores what it found. */
export async function evalAgentRoles(ask: (role: string, prompt: string) => Promise<string>, roles: readonly string[] = AGENT_ROLES): Promise<AgentEvalResult> {
  const result: AgentEvalResult = { scores: {}, problems: {}, missed: {}, onLookalikes: {} };
  for (const role of roles) {
    const f = AGENT_FIXTURES[role];
    if (!f) throw new Error(`no fixture for the role '${role}'; agent roles with one: ${AGENT_ROLES.join(', ')}`);
    let answer = '';
    try { answer = await ask(role, evalPrompt(role)); } catch (e) { result.problems[role] = `the model could not be asked: ${(e as Error).message}`; }
    const read = findingsIn(answer);
    if (read.problem && !result.problems[role]) result.problems[role] = read.problem;
    result.scores[role] = score(f.planted, read.findings as RawFinding[]);
    const got = new Set(read.findings.map((x) => `${x.subject} ${x.kind}`));
    const missed = f.planted.map((x) => `${x.subject} ${x.kind}`).filter((k) => !got.has(k));
    if (missed.length) result.missed[role] = missed;
    const wrong = [...new Set(read.findings.map((x) => x.subject).filter((s) => f.lookalikes.includes(s)))];
    if (wrong.length) result.onLookalikes[role] = wrong;
  }
  return result;
}

export type Baseline = Record<string, { precision: number; recall: number }>;

export function readBaseline(file: string): Baseline | undefined {
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, 'utf8')) as Baseline;
}

/** Writes these scores as the baseline, keeping what the file holds for roles this run did not score. */
export function writeBaseline(file: string, scores: Record<string, Score>): void {
  mkdirSync(dirname(file), { recursive: true });
  const out: Baseline = { ...(readBaseline(file) ?? {}), ...Object.fromEntries(Object.entries(scores).map(([r, s]) => [r, { precision: s.precision, recall: s.recall }])) };
  writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
}

/** The release check: each agent role below its baseline, as `regressions` words it. */
export const agentRegressions = (scores: Record<string, Score>, baseline: Baseline): string[] => regressions(scores, baseline);
