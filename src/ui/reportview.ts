/**
 * What the Audit and Reports tabs show: the product's own read-only commands, each under a heading, with its last
 * answer. Pure; the deck runs the commands. The tabs add no second way to compute anything, so the screen and the
 * typed command cannot disagree.
 */
export interface Section {
  command: string;
  title: string;
  /** The name on its sub-tab. */
  short: string;
  /** Run when the tab opens. A command that takes a minute or more waits to be asked for. */
  auto: boolean;
  /** One line on where the part stands, read from its whole answer; the answer's first line otherwise. */
  summary?: (lines: string[]) => string;
}

/** Work: the overview is the ordered list; these follow it. */
export const WORK_SECTIONS: readonly Section[] = [
  { command: 'resume', short: 'Handoff', title: 'Where the work stands, and the last handoff', auto: true },
  { command: 'work list', short: 'All items', title: 'Every item of the work map', auto: true },
  { command: 'schedule list', short: 'Jobs', title: 'Automations: every job, where it runs, and how many are on our platform of the cap', auto: true },
  { command: 'schedule history 20', short: 'Runs', title: 'The latest automation runs; schedule history --show <n> reads one in full', auto: true },
  { command: 'runs', short: 'Agent runs', title: 'Agent runs: what is running and what state each is in; runs show <run|last> reads one in full', auto: true },
  { command: 'schedule template list', short: 'Templates', title: 'Ready-made job settings: start a job from one, or save your own', auto: true },
  { command: 'usage report --by task,account --only-task schedule:*', short: 'Usage', title: 'Automation usage only: what each scheduled job spent, and on which account. All agent usage is on the Agents tab', auto: true },
];

/** Git: the overview is the branch and the changes; these follow it. */
export const GIT_SECTIONS: readonly Section[] = [
  { command: 'git diff', short: 'Changes', title: 'What changed since the last commit', auto: false },
  { command: 'git log 30', short: 'History', title: 'The latest commits', auto: false },
  { command: 'git branches', short: 'Branches', title: 'Branches, and which are merged', auto: false },
  { command: 'pr list', short: 'Pull requests', title: 'Open pull requests with their checks and reviews, your issues, and what changed since you last looked', auto: false },
  { command: 'board overview', short: 'Board', title: 'The project board: open issues by status, and the moves it is missing. Reads only; board map and board apply change it', auto: false },
  { command: 'review', short: 'Review', title: 'A review of your uncommitted changes (takes a while)', auto: false },
];

/** Quality: the overview is the verification state and one line for each of these. */
export const QUALITY_SECTIONS: readonly Section[] = [
  { command: 'tests list', short: 'Tests', title: 'The test suites found, by kind; tests runs them, tests --changed only those touched', auto: true },
  { command: 'tests history', short: 'Test runs', title: 'Earlier test runs and how each ended', auto: true },
  { command: 'tests report', short: 'Test health', title: 'Suites that grow slower, flaky and failing test files, and tests the choice missed', auto: true },
  { command: 'standards check', short: 'Checks', title: "The repository's checks (takes a while)", auto: false },
  { command: 'audit', short: 'Audit', title: 'Security, dependencies, secrets and repository hygiene (takes a minute or more)', auto: false },
  { command: 'governance', short: 'Governance', title: 'Rules, hooks and agent instructions are in place', auto: true },
  { command: 'watch', short: 'Findings', title: 'Performance and security findings from the background watch', auto: true },
];

/** `role list` as one line: how many roles, how many are on, and how many wait for a connection. */
export function roleSummary(lines: string[]): string {
  const rows = lines.filter((l) => /^\S+\s+\S+\s+\S+\s+/.test(l));
  if (!rows.length) return 'no roles yet';
  const off = rows.filter((l) => /\s{2,}off\s*$/.test(l)).length;
  const needs = rows.filter((l) => /\s{2,}needs:/.test(l)).length;
  const on = rows.length - off - needs;
  return [`${rows.length} roles`, `${on} on`, `${off} off`, ...(needs ? [`${needs} need a connection`] : [])].join(' · ');
}

/** `inbox --all` as one line: how many items, by severity. */
export function historySummary(lines: string[]): string {
  const rows = lines.filter((l) => /^I-\d+\s/.test(l));
  if (!rows.length) return 'nothing yet';
  const by = (w: string) => rows.filter((l) => new RegExp(`^I-\\d+\\s+${w}\\s`).test(l)).length;
  return [`${rows.length} item${rows.length === 1 ? '' : 's'}`, ...['critical', 'high', 'medium', 'low'].filter((w) => by(w)).map((w) => `${by(w)} ${w}`)].join(' · ');
}

/** Roles: the overview is one line for each of these. The open items themselves are on the Inbox. */
export const ROLE_SECTIONS: readonly Section[] = [
  { command: 'role list', short: 'Roles', title: 'Every role: whether it is on, when it runs, and its budget', auto: true, summary: roleSummary },
  { command: 'inbox --all', short: 'History', title: 'Every Inbox item, including those done, rejected or failed', auto: true, summary: historySummary },
];

/** Releases: where the open one stands, and what the next would hold. */
export const RELEASE_SECTIONS: readonly Section[] = [
  { command: 'release status', short: 'Status', title: 'The open release and its next step, or what the next version would be', auto: true },
  { command: 'release', short: 'What changed', title: 'What changed since the last release', auto: true },
];

/** Company: the people, what was decided, what the assistants spent and what is published. */
export const COMPANY_SECTIONS: readonly Section[] = [
  { command: 'company people list', short: 'People', title: 'Who works here; company people add <id> adds a person', auto: true },
  { command: 'company decision list', short: 'Decisions', title: 'What waits for a decision and what was decided; company decision approve <id> --reason "<why>" --as me', auto: true },
  { command: 'role spend', short: 'Spending', title: 'What each assistant spent this month against its budget', auto: true },
  { command: 'role runs', short: 'Runs', title: 'Every assistant run, how it ended and why', auto: true },
  { command: 'social list', short: 'Posts', title: 'Company posts and where each stands', auto: true },
];

/** Settings: the workspace settings and the accounts the product uses. */
export const SETTINGS_SECTIONS: readonly Section[] = [
  { command: 'config list', short: 'Workspace', title: 'Every workspace setting, set or not; config set <setting> <value> changes one', auto: true, summary: settingsSummary },
  { command: 'account', short: 'Accounts', title: 'Coding agent accounts, local models and Git hosting', auto: true, summary: accountSummary },
  { command: 'company connector list', short: 'Company tools', title: 'The tools your company connected, such as Google Drive and Slack', auto: true },
  { command: 'chat instructions', short: 'Your instructions', title: 'How the chat and your agents work with you, in your own words', auto: true },
  { command: 'models', short: 'Models', title: 'Which model each kind of work uses', auto: true },
  { command: 'host status', short: 'Server', title: 'The company server: whether one is here, and whether this computer is connected to one', auto: true },
];

/** `config list` as one line: how many settings are set. */
export function settingsSummary(lines: string[]): string {
  const rows = lines.filter((l) => /^ {2}\S+\s{2,}/.test(l));
  const set = rows.filter((l) => !/\snot set\s*$/.test(l)).length;
  return rows.length ? `${set} of ${rows.length} set` : 'not read';
}

/** `account` as one line: coding agent accounts and whether Git hosting is signed in. */
export function accountSummary(lines: string[]): string {
  const at = lines.findIndex((l) => l.startsWith('Coding agents'));
  const under: string[] = [];
  for (const l of at < 0 ? [] : lines.slice(at + 1)) { if (!l.startsWith('  ')) break; under.push(l); }
  const agents = under.filter((l) => !/none yet/.test(l)).length;
  const git = lines.some((l) => /not signed in/.test(l)) ? 'Git hosting not signed in' : 'Git hosting signed in';
  return [agents ? `${agents} coding agent account${agents === 1 ? '' : 's'}` : 'no coding agent accounts', git].join(' · ');
}

/** Run with the Quality overview: the one verdict. */
export const VERDICT = 'verification';

import type { Color } from './ansi.ts';
import { blank, cut, line, summary, table, type Hit, type Seg, type TableRow, type ViewRow } from './table.ts';

export interface Answer { lines: string[]; running: boolean; at?: number }

export interface ReportRow { text: string; color: Color; command?: string; segs?: Seg[]; hits?: Hit[] }

const tone = (line: string): ReportRow['color'] => (/^\s*(FAIL|fail)\b/.test(line) ? 'red' : /^\s*warn\b/.test(line) ? 'yellow' : /^\s*pass\b/.test(line) ? 'green' : 'gray');

/** Breaks at a space where there is one; a word longer than the row is split, so nothing is lost. */
const wrapped = (line: string, width: number): string[] => {
  const parts: string[] = [];
  let rest = line;
  while (rest.length > width) {
    const space = rest.lastIndexOf(' ', width);
    const at = space > width / 2 ? space : width;
    parts.push(rest.slice(0, at));
    rest = `  ${rest.slice(at).trimStart()}`;
    if (rest.length >= line.length) rest = rest.trimStart();
  }
  return [...parts, rest];
};

export function reportRows(sections: readonly Section[], answers: ReadonlyMap<string, Answer>, width: number, now: number = Date.now()): ReportRow[] {
  const w = Math.max(20, width);
  return sections.flatMap((s): ReportRow[] => {
    const a = answers.get(s.command);
    const state = a?.running ? 'running…' : a?.at ? `${Math.max(0, Math.round((now - a.at) / 1000))}s ago` : 'not run yet';
    const head: ReportRow[] = [...wrapped(s.title, w), ...wrapped(`  type ${s.command} or click here  ·  ${state}`, w)]
      .map((text, i) => ({ text, color: i ? 'darkgray' : 'cyan', command: s.command }));
    const body = (a?.lines ?? []).flatMap((l) => wrapped(`  ${l}`, w).map((text): ReportRow => ({ text, color: tone(l) })));
    return [...head, ...body, { text: '', color: 'gray' }];
  });
}

/** The verification verdict at the top of Quality, with its two actions. */
export function verdictRows(a: Answer | undefined, width: number): ViewRow[] {
  const said = a?.lines.filter((l) => l.trim()) ?? [];
  const first = a?.running ? 'Verifying…' : said[0]?.trim() ?? 'Not verified yet';
  const color = /^UNVERIFIED|FAIL/i.test(first) ? 'yellow' : said.length ? 'green' : 'darkgray';
  return [
    ...summary(cut(first, width), color, [{ label: 'Verify', command: VERDICT, run: true }, { label: 'Run checks', command: 'standards check', run: true }], width),
    ...said.slice(1, 4).map((l) => line(`  ${l.trim()}`, 'gray', width)),
    blank(),
  ];
}

/** The parts of a tab as a table: how each last run stands, and opening or running it. */
export function overviewRows(sections: readonly Section[], answers: ReadonlyMap<string, Answer>, width: number): ViewRow[] {
  return table([{ head: 'PART', width: 14 }, { head: 'WHERE IT STANDS' }], sections.map((s): TableRow => {
    const a = answers.get(s.command);
    const failed = a?.lines.filter((l) => tone(l) === 'red').length ?? 0;
    const warned = a?.lines.filter((l) => tone(l) === 'yellow').length ?? 0;
    // A report ends in its count; the others lead with what matters.
    const first = (a?.lines.find((l) => /\d+ passed/.test(l)) ?? a?.lines.find((l) => l.trim()))?.trim() ?? '';
    const state = a?.running ? 'running…' : !a?.at ? 'not read yet: click' : s.summary ? s.summary(a.lines) : failed ? `${failed} failed` : warned ? `${warned} warning(s)` : first;
    // A part with its own summary is a list to open, not a check to run again.
    const action = s.summary ? { label: 'open', command: s.command, run: true } : { label: a?.at ? 'run again' : 'run', command: s.command, run: true };
    return { cells: [s.short, { t: state, c: s.summary ? (a?.at ? 'gray' : 'darkgray') : failed ? 'red' : warned ? 'yellow' : a?.at ? 'green' : 'darkgray' }], actions: [action], command: s.command };
  }), Math.max(20, width));
}
