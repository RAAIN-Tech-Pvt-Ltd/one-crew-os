/**
 * Feedback from the public repository, turned into evidence. A capability report is an issue made from the
 * "Capability feedback" form; this file reads such issues, refuses anything that carries a secret or personal data,
 * and counts works and does-not-work reports per capability and operating system against thresholds. Nothing here
 * sends anything: it reads issues that were already exported (`gh api`), and prints what it would change.
 */
import { SECRET_PATTERNS } from './secret-patterns.ts';

export interface Issue { number: number; title?: string; body?: string | null; user?: { login?: string } | null; created_at?: string; labels?: ({ name?: string } | string)[] }

export interface Report {
  issue: number;
  reporter: string;
  capability: string;
  os: string;
  verdict: 'works' | 'broken';
  version: string;
  at: number;
}

export interface Thresholds {
  /** Independent works reports, newer than every does-not-work report, that verify a capability on an OS. */
  minWorks: number;
  /** Does-not-work reports newer than every works report that demote it. */
  maxBroken: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = { minWorks: 3, maxBroken: 2 };

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

/** What stops a submission from being published: secrets anywhere, and an email address anywhere but the contact field. */
export function refusals(text: string, contact = ''): string[] {
  const out: string[] = [];
  for (const [re, what] of SECRET_PATTERNS) if (re.test(text)) out.push(`contains ${what}`);
  if (EMAIL.test(text.replace(contact, ''))) out.push('contains an email address outside the contact field');
  return out;
}

/** An issue-form body is `### Label` followed by the answer. */
export function fields(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const parts = body.split(/^###\s+/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf('\n');
    const label = (nl < 0 ? part : part.slice(0, nl)).trim().toLowerCase().replace(/\s*\(optional\)$/, '');
    const value = (nl < 0 ? '' : part.slice(nl + 1)).trim();
    out[label] = value === '_No response_' ? '' : value;
  }
  return out;
}

export type Parsed = { ok: true; report: Report } | { ok: false; issue: number; problems: string[] };

export function parseReport(issue: Issue): Parsed {
  const f = fields(issue.body ?? '');
  const problems: string[] = [];
  const capability = (f.capability ?? '').trim();
  const result = (f.result ?? '').toLowerCase();
  const verdict = result.startsWith('works') ? 'works' : result.startsWith('does not work') ? 'broken' : null;
  const os = (f['operating system'] ?? '').trim();
  const consent = /-\s*\[x\]/i.test(f.consent ?? '');
  if (!capability) problems.push('no capability named');
  if (!verdict) problems.push('the result must be "Works" or "Does not work"');
  if (!os) problems.push('no operating system');
  if (!consent) problems.push('no consent to publish');
  problems.push(...refusals(issue.body ?? '', f.contact ?? ''));
  const reporter = issue.user?.login ?? '';
  if (!reporter) problems.push('no reporter');
  if (problems.length || !verdict) return { ok: false, issue: issue.number, problems };
  return { ok: true, report: { issue: issue.number, reporter, capability, os, verdict, version: (f['onecrew version'] ?? '').trim() || 'unknown', at: Date.parse(issue.created_at ?? '') || 0 } };
}

export type CapState = 'verified-in-the-wild' | 'needs-rework' | 'mixed';

export interface Verdict {
  capability: string;
  os: string;
  works: number;
  broken: number;
  state: CapState;
  /** For display next to the capability, such as "verified by 3 users on Windows 11". */
  summary: string;
}

/** Counts per capability and OS. A reporter counts once: their latest report is the one that stands. */
export function aggregate(reports: Report[], t: Thresholds = DEFAULT_THRESHOLDS): Verdict[] {
  const latest = new Map<string, Report>();
  for (const r of reports) {
    const key = `${r.capability}\u0000${r.os}\u0000${r.reporter}`;
    const had = latest.get(key);
    if (!had || r.at >= had.at) latest.set(key, r);
  }
  const groups = new Map<string, Report[]>();
  for (const r of latest.values()) {
    const key = `${r.capability}\u0000${r.os}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: Verdict[] = [];
  for (const [key, list] of groups) {
    const [capability, os] = key.split('\u0000') as [string, string];
    const works = list.filter((r) => r.verdict === 'works');
    const broken = list.filter((r) => r.verdict === 'broken');
    const lastWorks = Math.max(0, ...works.map((r) => r.at));
    const lastBroken = Math.max(0, ...broken.map((r) => r.at));
    const worksAfter = works.filter((r) => r.at > lastBroken).length;
    const brokenAfter = broken.filter((r) => r.at > lastWorks).length;
    let state: CapState = 'mixed';
    if (worksAfter >= t.minWorks) state = 'verified-in-the-wild';
    else if (brokenAfter >= t.maxBroken) state = 'needs-rework';
    const people = (n: number) => `${n} user${n === 1 ? '' : 's'}`;
    const summary = state === 'verified-in-the-wild' ? `verified by ${people(works.length)} on ${os}`
      : state === 'needs-rework' ? `reported broken by ${people(broken.length)} on ${os}`
      : `${works.length} works, ${broken.length} does not work on ${os}`;
    out.push({ capability, os, works: works.length, broken: broken.length, state, summary });
  }
  return out.sort((a, b) => a.capability.localeCompare(b.capability) || a.os.localeCompare(b.os));
}

export const FEEDBACK_HELP = `onecrew feedback report "<capability>" works|broken [--message "..."]
    saves your answer on this computer and prints the public form, filled in, for you to submit
onecrew feedback status [issues.json] [--json]
    your answers, counted with the public reports when given
onecrew feedback analyze <issues.json> [--min-works N] [--max-broken N] [--json]
    reads issues exported with gh (an array), refuses unsafe ones, and prints the state per capability and operating system
onecrew feedback check <issues.json>
    lists the submissions that carry a secret, an email outside the contact field, or no consent

Nothing is sent or changed: a demotion is printed as the tracking issue that would be filed.`;

export function feedbackCommand(args: string[], read: (path: string) => string): { lines: string[]; code: number } {
  const [sub, file] = args;
  const flag = (name: string, fallback: number): number => { const i = args.indexOf(name); return i < 0 ? fallback : Number(args[i + 1]); };
  if ((sub !== 'analyze' && sub !== 'check') || !file) return { lines: [FEEDBACK_HELP], code: 2 };
  let issues: Issue[];
  try { issues = JSON.parse(read(file)) as Issue[]; if (!Array.isArray(issues)) throw new Error('not an array'); } catch (e) { return { lines: [`cannot read ${file}: ${(e as Error).message}`], code: 1 }; }
  const labelled = issues.filter((i) => (i.labels ?? []).some((l) => (typeof l === 'string' ? l : l.name) === 'capability-feedback'));
  const parsed = labelled.map(parseReport);
  const refused = parsed.filter((p): p is Extract<Parsed, { ok: false }> => !p.ok);
  if (sub === 'check') {
    return { lines: refused.length ? refused.map((r) => `#${r.issue}: ${r.problems.join('; ')}`) : [`${labelled.length} submission(s) checked, none refused`], code: refused.length ? 1 : 0 };
  }
  const t = { minWorks: flag('--min-works', DEFAULT_THRESHOLDS.minWorks), maxBroken: flag('--max-broken', DEFAULT_THRESHOLDS.maxBroken) };
  if (![t.minWorks, t.maxBroken].every((n) => Number.isInteger(n) && n > 0)) return { lines: ['thresholds must be whole numbers above 0'], code: 2 };
  const verdicts = aggregate(parsed.flatMap((p) => (p.ok ? [p.report] : [])), t);
  if (args.includes('--json')) return { lines: [JSON.stringify({ thresholds: t, verdicts, refused: refused.map((r) => ({ issue: r.issue, problems: r.problems })) }, null, 2)], code: 0 };
  const lines = verdicts.map((v) => `${v.capability} on ${v.os}: ${v.state} (${v.summary})${v.state === 'needs-rework' ? `  -> would file: "Needs rework: ${v.capability} on ${v.os}"` : ''}`);
  if (refused.length) lines.push(`${refused.length} submission(s) refused (run: feedback check)`);
  return { lines: lines.length ? lines : ['no capability reports found'], code: 0 };
}
