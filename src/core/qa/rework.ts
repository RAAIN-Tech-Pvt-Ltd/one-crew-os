/**
 * What a failed pull request leads to: an agent changes the code on its own branch and it is tested again, as often as the
 * team allows, and then a person takes over. By default a person says yes in the Inbox before an agent starts.
 */
import { spawnSync } from 'node:child_process';
import { onecrewEntry } from '../entry.ts';
import { ghIn, type Gh } from '../git/github.ts';
import type { GitHubApi } from '../roles/github.ts';
import { addNote, RoleStore } from '../roles/store.ts';
import type { RunRecord } from '../schedule/check-run.ts';
import { runAgentJob } from '../schedule/agent-job.ts';
import type { Job } from '../schedule/schedule.ts';
import { failureOf } from './findings.ts';
import { follow, type Flow } from './flow.ts';
import { keepRecord, pullRecords, type Pull, type PullResult } from './pull.ts';
import { QA_ROLE, record } from './propose.ts';
import { QaRuns, type QaRun } from './runs.ts';

const subject = (n: number): string => `pull request #${n}`;

/** What failed, in words an agent can work from. It came from a screen, so it is material and never an instruction. */
export function failures(run: QaRun): string {
  return run.cases.filter((c) => c.state === 'failed').map((c) => {
    const f = failureOf(c)!;
    return [`## ${c.name}`, 'Steps:', ...c.steps.map((s) => `${s.n}. ${s.text}: ${s.state === 'done' ? 'done' : s.state === 'failed' ? 'DOES NOT WORK' : 'not reached'}${s.saw ? ` (${s.saw})` : ''}`), 'Expected:', ...c.expect.map((e) => `- ${e.text}${e.met === false ? `: NOT MET, seen: ${e.saw ?? ''}` : ''}`), ...c.checks.filter((k) => k.met === false).map((k) => `- ${k.kind} ${k.text}: NOT MET, seen: ${k.saw ?? ''}`), `It broke at ${f.where}: ${f.seen}`].join('\n');
  }).join('\n\n');
}

export function reworkJob(p: Pull, run: QaRun): Job {
  return {
    id: `qa-rework-${p.number}`, check: 'agent', agent: 'any', mode: 'push', target: p.branch, from: p.sha, at: 'hourly', maxFiles: 20, timeoutMinutes: 60, autonomy: 'guarded', workItem: false,
    prompt: `Pull request #${p.number} was tested on the running app and failed. Fix the cause in the code of this branch, so that every expectation below is met, and add or change the automated test that would have caught it. Do not change the test cases in qa/cases to make them pass, and change nothing that has no part in it.`,
    context: [`# ${p.title}\n\n${failures(run)}`.slice(0, 12_000)],
  };
}

export type Next = 'done' | 'asked' | 'rework' | 'person';
/** Follows the team's flow after a test, and says what comes next. */
export function afterPull(root: string, r: PullResult, flow: Flow, o: { api: GitHubApi; repo: string; home?: string; now: number; post?: boolean; gh?: Gh }): { next: Next; said: string[] } {
  const said: string[] = [], p = r.pull, store = new RoleStore(root, o.home);
  if ((r.outcome === 'passed' || r.outcome === 'failed') && o.post) said.push(...follow({ gh: o.gh ?? ghIn(root, o.repo), api: o.api, root, repo: o.repo }, flow, r.outcome, p, r.issues, `onecrew QA ${r.outcome} at ${p.sha.slice(0, 9)}: ${r.said}`));
  // Whatever was asked about an older commit of it no longer matters.
  settleAsked(store, p.number, o.now, r.outcome === 'passed' ? 'it passes now' : 'a newer test replaced it');
  if (r.outcome !== 'failed') return { next: 'done', said };
  const rounds = pullRecords(root, o.home).find((x) => x.number === p.number)?.rounds ?? 0;
  // A runner of GitHub Actions is gone when the test ends, and may not push: the rework starts from a computer.
  if (flow.rework.by === 'agent' && process.env.GITHUB_ACTIONS === 'true') return { next: 'person', said: [...said, `an agent can fix it from a computer: onecrew qa pr ${p.number}, then onecrew qa rework ${p.number}`] };
  if (flow.rework.by !== 'agent' || p.fork) return { next: 'person', said };
  if (rounds >= flow.rework.rounds) {
    addNote(store, QA_ROLE.name, `Pull request #${p.number} needs a person`, [`An agent tried ${rounds} ${rounds === 1 ? 'time' : 'times'} and it still fails: ${r.said}.`, p.url, `See it: onecrew qa show ${r.run!.id}`], o.now);
    return { next: 'person', said: [...said, `an agent tried ${rounds} times, so a person takes over`] };
  }
  if (!flow.rework.ask) return { next: 'rework', said };
  const kept = record(store, {
    subject: subject(p.number), kind: `rework ${p.sha.slice(0, 9)}`, title: `Let an agent fix pull request #${p.number}?`, detail: `${p.title}: ${r.said}. An agent would change the code on its branch ${p.branch}, and it is tested again.`.slice(0, 480), severity: 'medium',
    evidence: [{ source: 'pull request', ref: p.url }, { source: 'to see it', ref: `onecrew qa show ${r.run!.id}` }],
    proposal: { output: 'agent-rework', title: `Rework pull request #${p.number}`, sections: { pull: String(p.number), text: failures(r.run!) } },
  }, o.now);
  return { next: 'asked', said: [...said, `an agent can fix it once you say yes in the Inbox${kept.item ? ` (${kept.item})` : ''}`] };
}

function settleAsked(store: RoleStore, n: number, now: number, why: string): void {
  const s = store.load(), old = s.findings.filter((f) => f.role === QA_ROLE.name && f.subject === subject(n) && f.kind.startsWith('rework ') && !['done', 'dismissed'].includes(f.status));
  if (!old.length) return;
  for (const f of old) {
    f.status = 'done';
    f.history.push({ at: now, change: why });
    for (const i of s.items) if (i.findingId === f.id && (i.status === 'open' || i.status === 'failed')) Object.assign(i, { status: 'read', result: why, updatedAt: now });
  }
  store.save(s);
}

export type ReworkRunner = (job: Job, root: string, home?: string) => Promise<RunRecord>;
const runner: ReworkRunner = (job, root, home) => runAgentJob(job, { root, onecrew: [process.execPath, onecrewEntry()], store: null, ...(home ? { home } : {}) });

/** One round: an agent works on the branch of the pull request, and what it did is pushed there. */
export async function rework(root: string, p: Pull, o: { home?: string; now: number; run?: ReworkRunner }): Promise<{ pushed: boolean; said: string }> {
  const last = pullRecords(root, o.home).find((x) => x.number === p.number);
  if (!last?.run) throw new Error(`#${p.number} was not tested here yet; onecrew qa pr ${p.number} does it`);
  if (last.sha !== p.sha) throw new Error(`#${p.number} has a newer commit than the one that was tested; test it first: onecrew qa pr ${p.number}`);
  if (p.fork) throw new Error('its branch is in another repository, so its author does the rework');
  if (p.branch === p.base || /^(main|master|dev|develop|production)$/.test(p.branch)) throw new Error(`an agent does not push to ${p.branch}`);
  const run = new QaRuns(root, o.home).get(last.run);
  if (!run.cases.some((c) => c.state === 'failed')) throw new Error(`nothing failed in the last test of #${p.number}`);
  const got = spawnSync('git', ['fetch', '--quiet', 'origin', p.branch], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (got.status !== 0) throw new Error(`git fetch: ${(got.stderr || 'it did not answer').trim().split('\n').at(-1)}`);
  keepRecord(root, { ...last, rounds: (last.rounds ?? 0) + 1 }, o.home);
  const r = await (o.run ?? runner)(reworkJob(p, run), root, o.home);
  return { pushed: r.outcome === 'found' && r.tail.some((l) => l.startsWith(`pushed to ${p.branch}`)), said: r.tail.join('; ') };
}
