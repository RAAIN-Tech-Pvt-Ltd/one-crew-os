/**
 * What failed cases leave behind (issue 401). A failure is a finding of its case and the place it broke, so the same one is
 * counted and not repeated. A person approves its issue in the Inbox. When a commit refers to an issue, its cases run again
 * and the result is posted there.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { linkedIssues } from '../board/reconcile.ts';
import type { GitHubApi } from '../roles/github.ts';
import { RoleStore, type Finding } from '../roles/store.ts';
import { readJson, writeJsonAtomic } from '../state.ts';
import type { Case } from './cases.ts';
import { qaDir } from './plan.ts';
import { QA_ROLE, record } from './propose.ts';
import type { CaseRun, Found, QaRun } from './runs.ts';

export interface Failure { /** Where it broke, the same words whenever it breaks there. */ where: string; title: string; seen: string }
/** Where a failed case broke, in the order a run decides it. */
export function failureOf(c: CaseRun): Failure | undefined {
  if (c.state !== 'failed') return undefined;
  const step = c.steps.find((s) => s.state === 'failed'), check = c.checks.find((k) => k.met === false), e = c.expect.findIndex((x) => x.met === false);
  if (step) return { where: `step ${step.n}`, title: `step ${step.n} does not work`, seen: step.saw ?? '' };
  if (check) return { where: `${check.kind} ${check.text}`, title: `${check.kind} ${check.text} does not hold`, seen: check.saw ?? '' };
  return e >= 0 ? { where: `expectation ${e + 1}`, title: `not as expected: ${c.expect[e]!.text}`, seen: c.expect[e]!.saw ?? '' } : { where: 'the case', title: 'it failed', seen: c.reason ?? '' };
}

/** A case that breaks on staging and works here is a different failure, so each place counts its own. */
export const subjectOf = (id: string, on?: string): string => `case ${id}${on ? ` on ${on}` : ''}`;

/** What was on a screen is quoted, so it cannot mention a person or draw a page of its own in an issue. */
const quoted = (t: string): string => (t.trim() ? `\`${t.replace(/`/g, "'").replace(/\s+/g, ' ').trim()}\`` : 'nothing was noted');
const evidence = (run: QaRun, c: CaseRun): { source: string; ref: string }[] => {
  const broke = c.steps.find((s) => s.state === 'failed')?.n ?? c.steps.length;
  return [
    ...c.evidence.filter((e) => (e.kind === 'screenshot' && e.step === broke) || ['video', 'console', 'network', 'log'].includes(e.kind)).map((e) => ({ source: e.kind, ref: `${run.id}/${e.file} (SHA-256 ${e.sha256.slice(0, 16)})` })),
    { source: 'to see it', ref: `onecrew qa show ${run.id} ${c.id}` },
  ];
};
const caseLink = (id: string, repo: string | undefined, sha: string | undefined): string => (repo && sha ? `[qa/cases/${id}.yaml](https://github.com/${repo}/blob/${sha}/qa/cases/${id}.yaml)` : `\`qa/cases/${id}.yaml\``);
const cut = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

const headOf = (root: string): string | undefined => { const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }); return r.status === 0 ? r.stdout.trim() : undefined; };

/** Files a run's failures as findings, and closes those of cases that pass again. Says what it did, for the run's record. */
export function keepFindings(root: string, run: QaRun, cases: readonly Case[], o: { home?: string; now: number; repo?: string }): void {
  const store = new RoleStore(root, o.home), sha = run.pull ? undefined : headOf(root), on = run.on ?? (run.pull ? `pull request #${run.pull}` : undefined);
  for (const c of run.cases) for (const [i, f] of (c.found ?? []).entries()) tellFound(store, run, c, f, i + 1, on, o);
  for (const c of run.cases) {
    if (c.state === 'passed') { settle(store, subjectOf(c.id, on), run.id, o.now); continue; }
    const f = failureOf(c), of = cases.find((x) => x.id === c.id);
    if (!f || !of) continue;
    const steps = c.steps.map((s) => `${s.n}. ${s.text}${s.state === 'failed' ? ' (does not work)' : s.state === 'not reached' ? ' (not reached)' : ''}`).join('\n');
    const expected = [...c.expect.map((e) => `- ${e.text}`), ...c.checks.map((k) => `- ${k.kind}: ${k.text}`)].join('\n'), seen = `At ${f.where}: ${quoted(f.seen)}`;
    const title = cut(`${on ? `On ${on}: ` : ''}${c.name}: ${f.title}`, 120), files = evidence(run, c);
    const where = `The test case ${caseLink(c.id, o.repo, sha)} failed at ${f.where} on ${c.target}${run.on ? ` in the ${run.on} environment` : run.pull ? ` in pull request #${run.pull}` : ''}${sha ? `, at commit ${sha.slice(0, 9)}` : ''}.`;
    const r = record(store, {
      subject: subjectOf(c.id, on), kind: f.where, title, detail: cut(`${where.replace(/\[([^\]]+)\]\([^)]+\)/, '$1')} ${f.seen}`, 480), evidence: files, severity: of.tags.includes('smoke') || of.tags.includes('critical') ? 'high' : 'medium', confidence: c.how === 'script' ? 1 : 0.8,
      ...(o.repo ? { proposal: { output: 'github-issue' as const, type: 'bug' as const, repo: o.repo, title, sections: {
        Summary: where, Context: `Steps:\n\n${steps}\n\nExpected:\n\n${expected}\n\nSeen: ${seen}`,
        'Steps to reproduce': steps, 'Expected behavior': expected, 'Actual behavior': seen, Environment: `${on ?? 'local'}, ${c.target}, onecrew qa`,
        Evidence: files.map((e) => `- ${e.source}: \`${e.ref}\``).join('\n'),
        'Acceptance criteria': [...c.expect.map((e) => `- [ ] ${e.text}`), `- [ ] \`onecrew qa run ${c.id}${run.on ? ` --on ${run.on}` : ''}\` passes`].join('\n'),
      } } } : {}),
    }, o.now);
    c.finding = r.id;
    const found = store.findings().find((x) => x.id === r.id)!;
    c.notes.push(`${r.id}, seen ${found.seen} ${found.seen === 1 ? 'time' : 'times'}${found.output ? `, filed as ${found.output.ref}` : r.item ? `; ${o.repo ? 'its issue waits for your approval' : 'it is'} in the Inbox (${r.item})` : ''}`);
  }
}

const SEEN_AS: Record<Found['type'], string> = { bug: 'Actual behavior', improvement: 'Current behavior', gap: 'Current behavior' };
/** What the tester saw beside the case becomes a proposed issue of its own type: a bug, an improvement or something missing. */
function tellFound(store: RoleStore, run: QaRun, c: CaseRun, f: Found, n: number, on: string | undefined, o: { now: number; repo?: string }): void {
  const at = `Seen while testing "${c.name}"${f.step ? `, at step ${f.step}` : ''}, on ${c.target}${on ? ` (${on})` : ''}.`;
  const files = [...c.evidence.filter((e) => e.file.includes(`/found-${n}.`)).map((e) => ({ source: 'screenshot', ref: `${run.id}/${e.file} (SHA-256 ${e.sha256.slice(0, 16)})` })), { source: 'to see it', ref: `onecrew qa show ${run.id} ${c.id}` }];
  const steps = c.steps.slice(0, f.step ?? c.steps.length).map((s) => `${s.n}. ${s.text}`).join('\n');
  // The same words from the same case are the same finding, however often it runs.
  record(store, {
    subject: `seen in ${c.id}`, kind: `${f.type}: ${f.title.toLowerCase()}`.slice(0, 120), title: cut(f.title, 120), detail: cut(`${at} ${f.saw} Better: ${f.better}`, 480), evidence: files, severity: f.severity,
    ...(o.repo ? { proposal: { output: 'github-issue' as const, type: f.type, repo: o.repo, title: cut(f.title, 120), sections: {
      Summary: `${at} It should: ${quoted(f.better)}`, Context: `Steps:\n\n${steps}\n\nSeen: ${quoted(f.saw)}\n\nWanted: ${quoted(f.better)}`,
      'Steps to reproduce': steps, 'Expected behavior': quoted(f.better), [SEEN_AS[f.type]]: quoted(f.saw), Environment: `${on ?? 'local'}, ${c.target}, onecrew qa`,
      Evidence: files.map((e) => `- ${e.source}: \`${e.ref}\``).join('\n'), 'Acceptance criteria': `- [ ] ${cut(f.better, 300)}\n- [ ] A test case in \`qa/cases\` checks it`,
    } } } : {}),
  }, o.now);
}

/** A case that passes again has nothing to file; an issue that was filed stays a person's to close. */
function settle(store: RoleStore, subject: string, runId: string, now: number): void {
  const s = store.load(), gone = s.findings.filter((f) => f.role === QA_ROLE.name && f.subject === subject && !f.kind.startsWith('script ') && !['done', 'dismissed'].includes(f.status));
  if (!gone.length) return;
  for (const f of gone) {
    f.status = 'done';
    f.history.push({ at: now, change: `passed again in ${runId}` });
    for (const i of s.items) if (i.findingId === f.id && (i.status === 'open' || i.status === 'failed')) Object.assign(i, { status: 'read', result: `passed again in ${runId}`, updatedAt: now });
  }
  store.save(s);
}

export interface Fix { issue: number; sha: string; subject: string; cases: string[] }
const stateFile = (root: string, home?: string): string => join(qaDir(root, home), 'fixes.json');

/** The issues that new commits refer to and that a case can check: one it was written from, or one a finding was filed as. */
export function fixesSince(root: string, cases: readonly Case[], repo: string | undefined, o: { home?: string; since?: string } = {}): { fixes: Fix[]; head: string } {
  const git = (...a: string[]): string => { const r = spawnSync('git', a, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 32 << 20 }); if (r.status !== 0) throw new Error((r.stderr || 'git did not answer').trim().split('\n').at(-1)!); return r.stdout; };
  const last = readJson<{ head?: string }>(stateFile(root, o.home), {}).head, head = git('rev-parse', 'HEAD').trim();
  const since = o.since ?? (last && spawnSync('git', ['merge-base', '--is-ancestor', last, head], { cwd: root, windowsHide: true }).status === 0 ? last : undefined);
  if (since?.startsWith('-')) throw new Error(`'${since}' is not a commit`);
  const filed = new RoleStore(root, o.home).findings().filter((f): f is Finding & { output: { ref: string } } => f.role === QA_ROLE.name && f.output?.kind === 'github-issue');
  const casesOf = (n: number): string[] => cases.filter((c) => c.source === `issue ${n}` || filed.some((f) => f.output.ref === `${repo}#${n}` && f.subject.split(' on ')[0] === `case ${c.id}`)).map((c) => c.id);
  const fixes = new Map<number, Fix>();
  // Newest first, and the newest commit is the one that is tested.
  for (const entry of git('log', '--no-merges', '-z', '--format=%H%n%B', ...(since ? [`${since}..${head}`] : ['--since=7 days ago', '-n', '200', head])).split('\0')) {
    const [sha = '', subject = ''] = entry.trim().split('\n');
    for (const n of linkedIssues(entry)) if (!fixes.has(n)) { const its = casesOf(n); if (its.length) fixes.set(n, { issue: n, sha, subject, cases: its }); }
  }
  return { fixes: [...fixes.values()], head };
}
export const checkedUpTo = (root: string, head: string, home?: string): void => writeJsonAtomic(stateFile(root, home), { head });

/** What is said on an issue after its cases ran again. */
export function fixComment(f: Fix, run: QaRun, repo: string | undefined): string {
  const its = run.cases.filter((c) => f.cases.includes(c.id)), good = its.every((c) => c.state === 'passed');
  return [
    `<!-- onecrew-qa issue=${f.issue} sha=${f.sha} outcome=${good ? 'passed' : 'failed'} -->`,
    good ? `The ${its.length === 1 ? 'test case passes' : 'test cases pass'} after ${f.sha.slice(0, 9)}.` : `It is not fixed by ${f.sha.slice(0, 9)}.`, '',
    ...its.flatMap((c) => [
      `**${caseLink(c.id, repo, f.sha)}**: ${c.state === 'passed' ? 'passed' : c.state === 'failed' ? `failed at ${failureOf(c)!.where}: ${quoted(failureOf(c)!.seen)}` : `could not run: ${quoted(c.reason ?? '')}`}`, '',
      ...c.steps.map((s) => `${s.n}. ${s.text}: ${s.state === 'done' ? 'done' : s.state === 'failed' ? 'does not work' : 'not reached'}`), '',
      ...evidence(run, c).map((e) => `- ${e.source}: \`${e.ref}\``), '',
    ]),
  ].join('\n').trimEnd();
}
export function postFix(api: GitHubApi, repo: string, f: Fix, run: QaRun): void { api.call('POST', `repos/${repo}/issues/${f.issue}/comments`, { body: fixComment(f, run, repo) }); }
