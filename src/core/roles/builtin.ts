/**
 * The roles that ship with the product, as `SKILL.md` texts, and the engine's own readers that some of them run. A
 * reader needs no model and spends nothing: the five company reports (issue 175, unchanged output), and the first
 * engineering roles' checks (a pipeline that keeps failing, a secret in the repository, work nobody holds). The other
 * roles are agent packs: their instructions go to an agent with the evidence quoted (`prompt.ts`).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { report, ROLES as COMPANY_ROLES, type Role as CompanyRole } from '../company/roles.ts';
import { SECRET_PATTERNS } from '../secret-patterns.ts';
import { OPEN, isOverdue } from '../work/model.ts';
import { WorkStore } from '../work/store.ts';
import type { Post } from '../social/types.ts';
import type { GitHubApi } from './github.ts';
import type { Pack, RoleSettings } from './pack.ts';
import { limitsIn, type RawFinding, type RoleStore, type RunOutput } from './store.ts';
import { BUSINESS_PACKS, BUSINESS_READERS } from './business.ts';
import { companyBrief } from './short.ts';
import { CHART, WATCHES } from './notes.ts';

const COMPANY_TEXT: Record<CompanyRole, string> = {
  'chief-of-staff': 'Lists decisions waiting for a person, approvals gone stale, people with no manager, departments with no repository, and objectives that share a rank, are past due or have no owner.',
  'project-coordinator': 'Lists open work nobody holds, blocked work, claims quiet for a week, work past its due date and work that depends on a missing item.',
  'knowledge-curator': 'Lists decisions recorded from old text and never approved, decisions and documents that repeat each other.',
  'decision-analyst': 'Lists every decision with its approval, who approved it under which authority, and its sources.',
  'security-reviewer': 'Lists excess GitHub access, offboarded people still granted access, who reaches restricted repositories and secrets in the company records.',
};

const companyPack = (r: CompanyRole): string => `---
name: ${r}
title: ${r.split('-').map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ')} assistant
description: ${COMPANY_TEXT[r]}
sources: [company-records, work-map, docs]
outputs: [inbox]
cadence: weekdays 08:00
autonomy:
  inbox: act
budget:
  run: 0
  month: 0
model: small
runner: builtin:${r}
---
A read-only report over the company records. It changes nothing; a person decides what to do with it.
`;

export const CTO = `---
name: cto
title: CTO assistant
description: Watches the pipelines, pull requests and releases of the connected repositories and proposes issues for what keeps breaking.
sources: [repository, ci, pull-requests, releases]
outputs: [inbox, github-issue]
cadence: weekdays 09:00
events: [ci-failed, release-published]
autonomy:
  inbox: act
  github-issue: propose
budget:
  run: 0
  month: 0
model: small
runner: builtin:cto
---
Checks each connected repository's last ten completed workflow runs. When every one of them failed, the pipeline proves
nothing about any change, so it proposes one issue to fix it, with the failing runs as evidence.
`;

export const SECURITY = `---
name: security
title: Security assistant
description: Scans the repository for committed secrets and proposes a high severity issue for each file that holds one.
sources: [repository]
outputs: [inbox, github-issue]
cadence: daily 07:00
autonomy:
  inbox: act
  github-issue: propose
budget:
  run: 0
  month: 0
model: small
runner: builtin:security
---
Reads every file git tracks and looks for the high-confidence secret shapes the product already refuses elsewhere. A hit
names the file and the kind of secret, never the value. The fix is to rotate the secret, then remove it from history.
`;

export const PROJECT_MANAGER = `---
name: project-manager
title: Project manager assistant
description: Reads the work map and lists work nobody holds, blocked work, work past its due date and claims that went quiet, as findings to act on.
sources: [work-map]
outputs: [inbox]
cadence: weekdays 08:30
autonomy:
  inbox: act
budget:
  run: 0
  month: 0
model: small
runner: builtin:project-manager
---
Keeps the plan honest: every open item has an owner, a blocked item says why, and a claim that has gone quiet is raised
before it becomes a surprise.
`;

const agentPack = (name: string, title: string, description: string, sources: string, cadence: string, body: string, issues = true): string => `---
name: ${name}
title: ${title}
description: ${description}
sources: [${sources}]
outputs: [inbox${issues ? ', github-issue' : ''}]
cadence: ${cadence}
autonomy:
  inbox: act
${issues ? '  github-issue: propose\n' : ''}budget:
  run: 0.5
  month: 15
model: medium
runner: agent
---
${body}
`;

export const ARCHITECT = agentPack('architect', 'Architect assistant', 'Reads the code structure and the decision records and proposes decision drafts and refactors where the code and the records disagree.', 'repository, docs, pull-requests', 'weekly mon 09:00',
  `Compare what the decision records say with what the code does. Report a decision the code breaks, a module that two
decisions both claim, and a dependency that crosses a boundary a record draws. Propose an issue only for a mismatch you
can point to in a file and a record.`);
export const QA = agentPack('qa', 'QA assistant', 'Reads test results, pipelines and recently merged changes, says go or no-go for the default branch, and proposes issues for flaky tests and changes that shipped without tests.', 'repository, ci, pull-requests', 'weekdays 10:00',
  `First check the latest completed pipeline run on the default branch. If its tests failed, write a no-go note as a
high severity finding of kind no-go, with the run as evidence: nothing from that branch should be released until it
passes. Then look at the last week of merged pull requests and pipeline runs. Report a test that failed and passed on the same
commit, a merged change to code with no change to its tests, and a check that was skipped. Evidence is a run or a
pull request, never a guess.`);
export const TEAM_LEAD = agentPack('team-lead', 'Team lead assistant', 'Reads open pull requests and issues and lists reviews that wait too long, work in progress that piles up and issues nobody can start.', 'pull-requests, issues', 'weekdays 09:30',
  `Report pull requests waiting more than two working days for a review, people holding more than three items in
progress, and issues with no acceptance criteria. Propose an issue only when the same problem shows up three weeks running.`);
export const DEVELOPER = agentPack('developer', 'Developer assistant', 'Reads the issues assigned to the person and the code they touch and prepares a short plan for each one before work starts; in a workflow it builds the plan a person approved.', 'repository, issues', 'weekdays 08:00',
  `For each open issue assigned to the person, read the code it touches and write a plan: the files to change, the tests
to add, and what is unclear. Report what is unclear as a question. Do not propose new issues. On its schedule the role
writes only to the Inbox. It changes files only as a workflow step, after a person approved the plan, and it never pushes,
commits or opens a pull request.`, false).replace(/^(runner: agent)$/m, '$1\nedits: workflow');

export { CHART } from './notes.ts';

/**
 * Each built-in's version (issue 280): it goes up when the built-in's text changes, so a team's copy made from an older
 * one (`based-on: cto@1`) is told. A built-in not named here is at 1.
 */
export const VERSIONS: Readonly<Record<string, number>> = {};

/** A pack text with its version and its place in the chart written into the front matter, after the model line. */
const charted = (text: string): string => {
  const name = /^name: (.+)$/m.exec(text)?.[1]?.trim() ?? '';
  const to = CHART[name];
  const watch = WATCHES[name];
  const lines = [`version: ${VERSIONS[name] ?? 1}`, ...(to ? [`reports-to: [${to.join(', ')}]`] : []), ...(watch ? [`watches: [${watch.join(', ')}]`] : [])];
  return text.replace(/^(model: .+)$/m, `$1\n${lines.join('\n')}`);
};

export const BUILT_IN: readonly string[] = [...COMPANY_ROLES.filter((r) => r !== 'chief-of-staff').map(companyPack), ...BUSINESS_PACKS, CTO, SECURITY, PROJECT_MANAGER, ARCHITECT, QA, TEAM_LEAD, DEVELOPER].map(charted);

export interface ReaderContext { root: string; settings: RoleSettings; api: GitHubApi; now?: number; /** The files git tracks, relative to the root. */ tracked?: () => string[]; /** The Inbox, for the roles that sum up what the others found. */ store?: RoleStore; /** The company's own posts, for the role that owns what it says in public. */ posts?: () => Post[]; /** Every loaded pack, for the review that waits on the weekly roles. */ packs?: readonly Pack[] }

const trackedFiles = (root: string): string[] => {
  const r = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ls-files failed in ${root}: ${r.stderr.trim()}`);
  return r.stdout.split('\0').filter(Boolean);
};

const FAILED = ['failure', 'startup_failure', 'timed_out'];

function cto(c: ReaderContext): RunOutput {
  const findings: RawFinding[] = [];
  const repos = c.settings.repositories ?? [];
  for (const repo of repos) {
    const r = c.api.call('GET', `repos/${repo}/actions/runs?status=completed&per_page=10`) as { workflow_runs?: { conclusion: string | null; html_url: string; head_branch?: string }[] };
    const runs = r.workflow_runs ?? [];
    if (runs.length < 10 || !runs.every((x) => FAILED.includes(x.conclusion ?? ''))) continue;
    findings.push({
      subject: repo, kind: 'pipeline-broken', severity: 'high', confidence: 0.9,
      title: `Every one of the last ten pipeline runs in ${repo} failed`,
      detail: `The last ten completed workflow runs ended as ${[...new Set(runs.map((x) => x.conclusion))].join(' or ')}. No change merged since then was proven by the pipeline.`,
      evidence: runs.slice(0, 5).map((x) => ({ source: 'ci', ref: x.html_url })),
      proposal: { output: 'github-issue', repo, title: `fix(ci): every recent pipeline run in ${repo.split('/')[1]} fails`, sections: {
        'Acceptance criteria': '- [ ] A pipeline run on the default branch passes, shown by its run link\n- [ ] The cause of the failures is written in the issue before it is closed',
      } },
    });
  }
  return { findings, brief: repos.length ? undefined : ['No repositories are connected: add them to .onecrew/roles.json under repositories.'] };
}

/** The high-confidence shapes only: a credential assignment in source code is usually a variable, not a secret. */
const SHAPES = SECRET_PATTERNS.filter(([, what]) => what !== 'a credential assignment');

function security(c: ReaderContext): RunOutput {
  const findings: RawFinding[] = [];
  const home = c.settings.repositories?.[0];
  for (const rel of (c.tracked ?? (() => trackedFiles(c.root)))()) {
    const p = join(c.root, rel);
    if (!existsSync(p) || statSync(p).size > 1_000_000) continue;
    const text = readFileSync(p, 'utf8');
    if (text.includes('\0')) continue;
    const hit = SHAPES.find(([re]) => re.test(text));
    if (!hit) continue;
    const line = text.split('\n').findIndex((l) => hit[0].test(l)) + 1;
    findings.push({
      subject: rel, kind: 'secret-committed', severity: 'high', confidence: 0.8,
      title: `${rel} holds what looks like ${hit[1]}`,
      detail: `Line ${line} matches the shape of ${hit[1]}. The value is not shown here. Rotate it first; removing it from the file does not remove it from history.`,
      evidence: [{ source: 'repository', ref: `${rel}:${line}` }],
      ...(home ? { proposal: { output: 'github-issue' as const, repo: home, title: `security: rotate the secret committed in ${rel}`, sections: {
        'Acceptance criteria': '- [ ] The secret is rotated at its provider, confirmed by the provider showing the old one revoked\n- [ ] The file no longer holds it and the security role no longer finds it',
      } } } : {}),
    });
  }
  return { findings };
}

function projectManager(c: ReaderContext): RunOutput {
  const store = new WorkStore(c.root);
  if (!store.exists()) return { findings: [], brief: ['No work map in this folder (onecrew work init); nothing to report.'] };
  const all = store.load().items;
  const items = Object.values(all).filter((i) => OPEN.includes(i.status));
  const now = c.now ?? Date.now();
  const ev = (id: string): { source: string; ref: string }[] => [{ source: 'work-map', ref: id }];
  return {
    findings: [
      ...items.filter((i) => !i.claim && i.status !== 'blocked').map((i): RawFinding => ({ subject: i.id, kind: 'unowned', severity: i.priority <= 1 ? 'medium' : 'low', title: `${i.id} ${i.title} has no owner`, evidence: ev(i.id) })),
      ...items.filter((i) => i.status === 'blocked').map((i): RawFinding => ({ subject: i.id, kind: 'blocked', severity: 'medium', title: `${i.id} ${i.title} is blocked`, detail: i.blockedReason ?? 'No reason recorded.', evidence: ev(i.id) })),
      ...items.filter((i) => isOverdue(i, now)).map((i): RawFinding => ({ subject: i.id, kind: 'overdue', severity: i.priority <= 1 ? 'high' : 'medium', title: `${i.id} ${i.title} is past its due date`, detail: `Due ${i.due}${i.claim ? `, held by ${i.claim.agent}` : ', with no owner'}.`, evidence: ev(i.id) })),
      ...items.filter((i) => i.claim && now - i.claim.heartbeat > 7 * 86_400_000).map((i): RawFinding => ({ subject: i.id, kind: 'quiet', severity: 'low', title: `${i.id} ${i.title} has been quiet for more than a week`, detail: `Held by ${i.claim!.agent}.`, evidence: ev(i.id) })),
    ],
  };
}

export const READERS: Record<string, (c: ReaderContext) => RunOutput> = {
  ...Object.fromEntries(COMPANY_ROLES.map((r) => [r, (c: ReaderContext): RunOutput => ({ findings: [], brief: companyBrief(r, report(r, c.root), limitsIn(c.settings)) })])),
  cto,
  security,
  'project-manager': projectManager,
  ...BUSINESS_READERS,
};
