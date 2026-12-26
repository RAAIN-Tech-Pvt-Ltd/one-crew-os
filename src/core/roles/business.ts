/**
 * The business roles: product manager, CPO, designer, CEO, CFO, chief of staff, marketing and sales,
 * and HR and people. Each reads without a model, so its findings can be scored on fixtures, and each one only proposes: every
 * write outside the Inbox waits for a person.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { report } from '../company/roles.ts';
import { bestAndWorst } from '../social/report.ts';
import type { ReaderContext } from './builtin.ts';
import { weeklyReview, weeklyRoles } from './review.ts';
import { inbox, limitsIn, type RawFinding, type RoleStore, type RunOutput } from './store.ts';
import { CHART } from './notes.ts';
import { cap, companyBrief, found } from './short.ts';
import { companyFile, companyHome } from '../company/home.ts';

const pack = (o: { name: string; title: string; description: string; sources: string; outputs: string; cadence: string; events?: string; body: string }): string => `---
name: ${o.name}
title: ${o.title}
description: ${o.description}
sources: [${o.sources}]
outputs: [${o.outputs}]
cadence: ${o.cadence}
${o.events ? `events: [${o.events}]\n` : ''}autonomy:
  inbox: act
${o.outputs.includes('github-issue') ? '  github-issue: propose\n' : ''}budget:
  run: 0
  month: 0
model: small
runner: builtin:${o.name}
---
${o.body}
`;

export const CPO = pack({
  name: 'cpo', title: 'CPO assistant', sources: 'issues, docs', outputs: 'inbox, github-issue', cadence: 'weekly mon 09:00',
  description: 'Reads the open issues against the objectives you set and proposes a priority change for an objective no open work serves.',
  body: 'Objectives are the company\'s own, given when it is set up (`onecrew role objectives` changes them). An objective that no open issue speaks to gets a proposed epic; open work that serves no objective is counted in the brief.',
});
export const DESIGNER = pack({
  name: 'designer', title: 'Designer assistant', sources: 'repository, docs', outputs: 'inbox, github-issue', cadence: 'weekly mon 10:00',
  description: 'Reads the screens in the repository and proposes a usability issue where one screen labels the same action two ways or one label does two things.',
  body: 'Reads the buttons of each screen file. One action with two labels, or one label for two actions, makes a person guess; the role proposes an issue naming the screen and the labels.',
});
export const CEO = pack({
  name: 'ceo', title: 'CEO assistant', sources: 'company-records, docs', outputs: 'inbox', cadence: 'weekly fri 16:00', events: 'release-published',
  description: 'Writes the weekly company review: at most five decisions across every role, grouped by objective, once the weekly roles have run.',
  body: 'Reads the findings of every role and the objectives. The same problem raised by two roles is one decision; decisions are ranked by severity, then age, and each links to its findings. It finds nothing itself.',
});
export const CFO = pack({
  name: 'cfo', title: 'CFO assistant', sources: 'docs', outputs: 'inbox', cadence: 'monthly 1 09:00',
  description: 'Reads the spending sheet you keep in the repository and raises a finding when the latest month passes the monthly budget.',
  body: 'The sheet is a CSV with month (YYYY-MM) and amount columns, given with the monthly budget when it is set up.',
});
export const CHIEF_OF_STAFF = pack({
  name: 'chief-of-staff', title: 'Chief of staff assistant', sources: 'company-records, work-map, docs', outputs: 'inbox', cadence: 'daily 08:00',
  description: 'Writes the daily operations report: at most five decisions that came up the chart, what the company records hold for a person, and how much else is open.',
  body: 'One report a day in place of a brief from every role. It changes nothing; a person decides what to do with it.',
});
export const MARKETING = pack({
  name: 'marketing', title: 'Marketing and sales assistant', sources: 'repository, docs', outputs: 'inbox, github-issue', cadence: 'weekly tue 09:00',
  description: 'Checks the repository for a launch plan and proposes a launch checklist issue when there is none. Says which company posts reached the most and the fewest people.',
  body: 'A launch plan is a document whose name says launch. Without one, the role proposes an issue with the checklist a launch needs. The weekly note ranks the posts of the last 30 days by the views, then the answers, that the platforms counted, with the topic and the documents each was written from, so that the next plans repeat what reached people. It says so when nothing went out or nothing was counted.',
});
export const HR = pack({
  name: 'hr', title: 'HR and people assistant', sources: 'repository', outputs: 'inbox', cadence: 'monthly 1 10:00',
  description: 'Reads who wrote the recent commits and raises a finding when one person wrote most of them, so the work depends on one person.',
  body: 'Counts the authors of the last 200 commits. When one person wrote more than seven in ten of at least twenty, losing that person stops the work; the finding says so.',
});

export const PRODUCT_MANAGER = pack({
  name: 'product-manager', title: 'Product manager assistant', sources: 'issues', outputs: 'inbox', cadence: 'weekly mon 08:30',
  description: 'Reads the open issues and lists those nobody has touched for 60 days and pairs that look like the same request.',
  body: 'An issue untouched for 60 days is either no longer wanted or waiting on a decision nobody made. Two open issues whose titles share most of their words are likely one request; the role names both so a person can keep one. It closes and merges nothing.',
});

export const BUSINESS_PACKS: readonly string[] = [PRODUCT_MANAGER, CPO, DESIGNER, CEO, CFO, CHIEF_OF_STAFF, MARKETING, HR];

const STOP = new Set(['with', 'that', 'this', 'from', 'into', 'over', 'make', 'more', 'less', 'have', 'every', 'their', 'than', 'they', 'what', 'when', 'within']);
const words = (t: string): string[] => [...new Set(t.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])].filter((w) => !STOP.has(w));

/** Days an open issue may go without an update before the product manager asks about it. */
export const STALE_DAYS = 60;
/** The share of title words two issues must have in common to be reported as a likely duplicate. */
export const DUPLICATE_OVERLAP = 0.6;
// Words that say what kind of issue it is, not what it asks for.
const KIND = new Set(['the', 'and', 'for', 'add', 'new', 'not', 'its', 'our', 'you', 'feat', 'fix', 'chore', 'docs', 'test', 'refactor', 'bug', 'feature', 'issue', 'request', 'should', 'please', 'when', 'does', 'cannot']);
const titleWords = (t: string): Set<string> => new Set(t.toLowerCase().replace(/^\w+(\([^)]*\))?!?:\s*/, '').match(/[a-z0-9]{3,}/g)?.filter((w) => !KIND.has(w) && !STOP.has(w)) ?? []);
const overlap = (a: Set<string>, b: Set<string>): number => { const both = [...a].filter((w) => b.has(w)).length; return both / Math.max(1, Math.min(a.size, b.size)); };

/** Said by every assistant that reads GitHub when no repository is chosen. */
export const NO_REPOSITORIES = 'No repository is chosen yet. Press Set up on its card on the Assistants page, or type onecrew role repositories <owner/name>.';

function productManager(c: ReaderContext): RunOutput {
  const repos = c.settings.repositories ?? [];
  if (!repos.length) return { findings: [], brief: [NO_REPOSITORIES] };
  const now = c.now ?? Date.now();
  const findings: RawFinding[] = [];
  for (const repo of repos) {
    const r = c.api.call('GET', `repos/${repo}/issues?state=open&per_page=100`) as { number: number; title: string; html_url: string; updated_at: string; pull_request?: unknown }[];
    const issues = (Array.isArray(r) ? r : []).filter((i) => !i.pull_request);
    for (const i of issues) {
      const days = Math.floor((now - Date.parse(i.updated_at)) / 86_400_000);
      if (days < STALE_DAYS) continue;
      findings.push({
        subject: `${repo}#${i.number}`, kind: 'untouched', severity: 'low', confidence: 0.9,
        title: `${repo}#${i.number} ${i.title} has not been touched for ${days} days`,
        detail: 'Either it is no longer wanted and can be closed, or it waits on a decision nobody has made.',
        evidence: [{ source: 'issues', ref: i.html_url }],
      });
    }
    const keyed = issues.map((i) => ({ i, w: titleWords(i.title) })).filter((x) => x.w.size >= 2);
    for (let a = 0; a < keyed.length; a++) {
      for (let b = a + 1; b < keyed.length; b++) {
        const [x, y] = [keyed[a]!, keyed[b]!];
        if (overlap(x.w, y.w) < DUPLICATE_OVERLAP) continue;
        const [lo, hi] = x.i.number < y.i.number ? [x.i, y.i] : [y.i, x.i];
        findings.push({
          subject: `${repo}#${lo.number} #${hi.number}`, kind: 'likely-duplicate', severity: 'low', confidence: 0.6,
          title: `${repo}#${hi.number} looks like a repeat of #${lo.number}`,
          detail: `"${hi.title}" and "${lo.title}" share most of their words. Keep one and close the other with a link, or say how they differ.`,
          evidence: [{ source: 'issues', ref: lo.html_url }, { source: 'issues', ref: hi.html_url }],
        });
      }
    }
  }
  return { findings };
}

function cpo(c: ReaderContext): RunOutput {
  const objectives = c.settings.objectives ?? [];
  if (!objectives.length) return { findings: [], brief: ['No objectives are set. Press Set up on its card on the Assistants page, or type onecrew role objectives "<objective>".'] };
  const issues: { repo: string; text: string }[] = [];
  for (const repo of c.settings.repositories ?? []) {
    const r = c.api.call('GET', `repos/${repo}/issues?state=open&per_page=100`) as { title: string; body?: string | null; pull_request?: unknown; labels?: { name: string }[] }[];
    for (const i of Array.isArray(r) ? r : []) if (!i.pull_request) issues.push({ repo, text: `${i.title} ${(i.labels ?? []).map((l) => l.name).join(' ')}`.toLowerCase() });
  }
  const serves = (o: string, text: string): boolean => words(o).some((w) => text.includes(w));
  const home = c.settings.repositories?.[0];
  const findings: RawFinding[] = objectives.filter((o) => !issues.some((i) => serves(o, i.text))).map((o) => ({
    subject: o, kind: 'objective-without-work', severity: 'medium', confidence: 0.6,
    title: `No open issue works toward "${o}"`,
    detail: `${issues.length} issues are open and none speaks to this objective. Either the objective is done, or the priorities have drifted from it.`,
    evidence: [{ source: 'objectives', ref: o }],
    ...(home ? { proposal: { output: 'github-issue' as const, repo: home, title: `epic: ${o}`, sections: { 'Acceptance criteria': `- [ ] The issues that reach "${o}" are listed here\n- [ ] Each objective has open work again, or is marked done` } } } : {}),
  }));
  const loose = issues.filter((i) => !objectives.some((o) => serves(o, i.text))).length;
  return { findings, brief: [`${issues.length} open issues; ${loose} of them serve no stated objective.`] };
}

const SCREEN = /\.(html|tsx|jsx|vue|svelte)$/;
const BUTTON = /<button\b([^>]*)>\s*([^<{}]{1,60}?)\s*<\/button>/g;
const ACTION = /(?:onClick=\{([^}]+)\}|\(click\)="([^"]+)"|@click="([^"]+)"|on:click=\{([^}]+)\}|data-action="([^"]+)")/;

function designer(c: ReaderContext): RunOutput {
  const findings: RawFinding[] = [];
  const home = c.settings.repositories?.[0];
  for (const rel of (c.tracked ?? (() => gitFiles(c.root)))().filter((f) => SCREEN.test(f))) {
    const p = join(c.root, rel);
    if (!existsSync(p) || statSync(p).size > 1_000_000) continue;
    const byLabel = new Map<string, Set<string>>();
    const byAction = new Map<string, Set<string>>();
    for (const m of readFileSync(p, 'utf8').matchAll(BUTTON)) {
      const a = ACTION.exec(m[1]!);
      if (!a) continue;
      const action = a.slice(1).find(Boolean)!.trim();
      const label = m[2]!.trim();
      (byLabel.get(label) ?? byLabel.set(label, new Set()).get(label)!).add(action);
      (byAction.get(action) ?? byAction.set(action, new Set()).get(action)!).add(label);
    }
    const clash = [
      ...[...byAction.values()].filter((l) => l.size > 1).map((l) => `one action is labeled ${[...l].map((x) => `"${x}"`).join(' and ')}`),
      ...[...byLabel.entries()].filter(([, a]) => a.size > 1).map(([l]) => `"${l}" does ${byLabel.get(l)!.size} different things`),
    ];
    if (!clash.length) continue;
    findings.push({
      subject: rel, kind: 'labels-conflict', severity: 'low', confidence: 0.7,
      title: `${rel} labels its actions in ways that contradict each other`,
      detail: `${clash.join('; ')}. A person has to guess which button does what.`,
      evidence: [{ source: 'repository', ref: rel }],
      ...(home ? { proposal: { output: 'github-issue' as const, repo: home, title: `ux: one label per action in ${basename(rel)}`, sections: { 'Acceptance criteria': '- [ ] Each action on the screen has one label, and each label does one thing\n- [ ] The designer role no longer finds the screen' } } } : {}),
    });
  }
  return { findings };
}

function cfo(c: ReaderContext): RunOutput {
  const f = c.settings.finance;
  if (!f) return { findings: [], brief: ['It has no spending to read. Press Set up on its card on the Assistants page, or type onecrew role on cfo --month-budget <amount> --spent-in <YYYY-MM=amount>.'] };
  // The sheet may be in the company repository; it is read only from inside that one or this one.
  const p = resolve(companyFile(c.root, f.file));
  const within = [c.root, companyHome(c.root)].some((r) => { const at = relative(resolve(r), p); return !at.startsWith('..') && !isAbsolute(at); });
  if (!within) return { findings: [], brief: [`The spending sheet ${f.file} is outside the repository, so it is not read.`] };
  if (!existsSync(p)) return { findings: [], brief: [`The spending sheet ${f.file} is not in the repository.`] };
  const rows = readFileSync(p, 'utf8').split(/\r?\n/).map((l) => l.split(',').map((x) => x.trim())).filter(([m, a]) => /^\d{4}-\d{2}$/.test(m ?? '') && a !== undefined && Number.isFinite(Number(a)));
  const months = new Map<string, number>();
  for (const [m, a] of rows) months.set(m!, (months.get(m!) ?? 0) + Number(a));
  const latest = [...months.keys()].sort().at(-1);
  if (!latest) return { findings: [], brief: [`The spending sheet ${f.file} has no month and amount rows.`] };
  const spent = months.get(latest)!;
  const brief = [`${latest}: spent ${spent.toFixed(2)} of a ${f.monthBudget} monthly budget.`];
  if (spent <= f.monthBudget) return { findings: [], brief };
  return { brief, findings: [{
    subject: latest, kind: 'over-budget', severity: spent > f.monthBudget * 1.25 ? 'high' : 'medium', confidence: 0.95,
    title: `Spending in ${latest} passed the monthly budget`,
    detail: `${spent.toFixed(2)} spent against a budget of ${f.monthBudget}, ${Math.round((spent / f.monthBudget - 1) * 100)}% over.`,
    evidence: [{ source: 'docs', ref: `${f.file}:${latest}` }],
  }] };
}

/** The open matters in a person's Inbox, each once: a finding with more than one open item counts once. */
export function openMatters(store: RoleStore): string[] {
  return [...new Set(inbox(store).filter((i) => i.findingId || i.kind !== 'notify').map((i) => i.findingId ?? i.id))];
}

/** Who reports to whom: the built-in chart, as the loaded packs change it. */
const chartOf = (c: ReaderContext): Readonly<Record<string, readonly string[]>> => ({ ...CHART, ...Object.fromEntries((c.packs ?? []).filter((p) => p.reportsTo).map((p) => [p.name, p.reportsTo])) });


/**
 * The daily operations report, one of the two tops: at most five decisions that came up the chart to the
 * chief of staff, each with the roles it came through, then what the company records hold for a person, then a count
 * of the rest of the Inbox. Matters a team settled between its roles are not in it.
 */
function chiefOfStaff(c: ReaderContext): RunOutput {
  // The lines the report gives to the company records (`digest`) and the decisions it lists (`decisions`): the rest are counted.
  const limits = limitsIn(c.settings);
  const records = cap(found(report('chief-of-staff', c.root)), limits.digest, 'onecrew company brief chief-of-staff');
  if (!c.store) return { findings: [], brief: companyBrief('chief-of-staff', report('chief-of-staff', c.root), limits) };
  const r = weeklyReview(c.store, { roles: [], objectives: c.settings.objectives ?? [], now: c.now ?? Date.now(), chart: chartOf(c), top: 'chief-of-staff', name: 'Daily report', when: 'today', max: limits.decisions });
  const listed = new Set(r.decisions.flatMap((d) => d.findings));
  const rest = openMatters(c.store).filter((k) => !listed.has(k)).length;
  return { findings: [], brief: [...r.lines, ...records.map((l) => `- ${l}`), ...(rest ? [`${rest} more open in your Inbox: onecrew inbox lists them.`] : [])] };
}

function ceo(c: ReaderContext): RunOutput {
  if (!c.store) return { findings: [], brief: ['The weekly review needs the Inbox, which this run was not given.'] };
  const roles = weeklyRoles(c.packs ?? [], c.settings, 'ceo');
  return { findings: [], brief: weeklyReview(c.store, { roles, objectives: c.settings.objectives ?? [], now: c.now ?? Date.now(), chart: chartOf(c), top: 'ceo', otherTops: ['chief-of-staff'], max: limitsIn(c.settings).decisions, countLeft: true }).lines };
}

function marketing(c: ReaderContext): RunOutput {
  const plans = (c.tracked ?? (() => gitFiles(c.root)))().filter((f) => /launch[^/]*\.(md|mdx|txt)$/i.test(basename(f)));
  const posts = bestAndWorst(c.posts?.() ?? [], c.now ?? Date.now());
  if (plans.length) return { findings: [], brief: [`Launch plans: ${plans.join(', ')}.`, ...posts] };
  const home = c.settings.repositories?.[0];
  return { brief: posts, findings: [{
    subject: home ?? basename(c.root), kind: 'no-launch-plan', severity: 'medium', confidence: 0.8,
    title: 'There is no launch plan in the repository',
    detail: 'No document named for a launch was found, so nobody can check what must be ready before people see the product.',
    evidence: [{ source: 'repository', ref: '.' }],
    ...(home ? { proposal: { output: 'github-issue' as const, repo: home, title: 'docs: write the launch checklist', sections: { 'Acceptance criteria': '- [ ] A launch document names the audience, the message, the channels and the date\n- [ ] Each item has an owner and a check that it is ready' } } } : {}),
  }] };
}

function hr(c: ReaderContext): RunOutput {
  const r = spawnSync('git', ['log', '--no-merges', '-n', '200', '--format=%aN'], { cwd: c.root, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return { findings: [], brief: ['This folder has no git history to read.'] };
  const authors = r.stdout.split('\n').filter(Boolean);
  const counts = new Map<string, number>();
  for (const a of authors) counts.set(a, (counts.get(a) ?? 0) + 1);
  const [top, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  const brief = [`The last ${authors.length === 1 ? 'commit was' : `${authors.length} commits were`} written by ${counts.size === 1 ? 'one person' : `${counts.size} people`}.`];
  if (authors.length < 20 || n / authors.length <= 0.7) return { findings: [], brief };
  const repo = c.settings.repositories?.[0] ?? basename(c.root);
  return { brief, findings: [{
    subject: repo, kind: 'single-person-dependency', severity: 'medium', confidence: 0.7,
    title: `One person wrote ${n} of the last ${authors.length} commits in ${repo}`,
    detail: `${top} wrote ${Math.round((n / authors.length) * 100)}% of them. If ${top} is away, the work stops; pair someone on the next changes or plan the hire.`,
    evidence: [{ source: 'repository', ref: `git log -n ${authors.length}` }],
  }] };
}

const gitFiles = (root: string): string[] => {
  const r = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ls-files failed in ${root}: ${r.stderr.trim()}`);
  return r.stdout.split('\0').filter(Boolean);
};

export const BUSINESS_READERS: Record<string, (c: ReaderContext) => RunOutput> = {
  'product-manager': productManager, cpo, designer, ceo, cfo, 'chief-of-staff': chiefOfStaff, marketing, hr,
};
