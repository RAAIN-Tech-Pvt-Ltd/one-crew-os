/**
 * Tests a pull request by itself: finds what to test (the issues it closes, its own test plan, the cases of the parts it
 * touches), brings its code up or opens its preview, carries the cases out, and says the result where people look: on the
 * pull request, on each issue, as a check on the commit, and in the Inbox. Nobody has to start it or write a case first.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Ask } from '../agentops/ask.ts';
import { linkedIssues } from '../board/reconcile.ts';
import { killTree } from '../proc.ts';
import type { GitHubApi } from '../roles/github.ts';
import { ISSUE_TYPES, type IssueType } from '../roles/store.ts';
import { alive } from '../runs/store.ts';
import { askHealth } from '../services/health.ts';
import { readJson, writeJsonAtomic } from '../state.ts';
import { readCases, type Case, type Target } from './cases.ts';
import { failureOf } from './findings.ts';
import { itemsUnder } from './issue.ts';
import { casesFromText, dropDraft, fromIssue, propose, qaDir, readDrafts } from './plan.ts';
import { runCases, type RunDeps } from './run.ts';
import { summary, type CaseRun, type QaRun } from './runs.ts';
import { inEnvironment, originOf, type QaSettings } from './settings.ts';

export interface Pull { number: number; title: string; body: string; url: string; sha: string; branch: string; base: string; author: string; fork: boolean; draft: boolean }
export type Outcome = 'running' | 'passed' | 'failed' | 'blocked' | 'nothing';
export interface PullRecord { number: number; title: string; url: string; sha: string; outcome: Outcome; at: number; /** The process that tests it. */ pid?: number; run?: string; said?: string; /** How often it could not run at this commit. */ tries?: number; /** How often an agent reworked it. */ rounds?: number }

type Row = Record<string, any>;
export const pullOf = (x: Row, repo: string): Pull => ({
  number: Number(x.number), title: String(x.title ?? ''), body: String(x.body ?? ''), url: `https://github.com/${repo}/pull/${Number(x.number)}`, sha: String(x.head?.sha ?? ''), branch: String(x.head?.ref ?? ''), base: String(x.base?.ref ?? ''),
  author: String(x.user?.login ?? ''), fork: String(x.head?.repo?.full_name ?? '').toLowerCase() !== repo.toLowerCase(), draft: x.draft === true,
});
export function readPull(api: GitHubApi, repo: string, n: number): Pull {
  if (!Number.isInteger(n) || n < 1) throw new Error('name a pull request by its number');
  return pullOf(api.call('GET', `repos/${repo}/pulls/${n}`) as Row, repo);
}
export const openPulls = (api: GitHubApi, repo: string): Pull[] => (api.call('GET', `repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=50`) as Row[]).map((x) => pullOf(x, repo));

// ---- what was tested before -----------------------------------------------------------------------------------------

const stateFile = (root: string, home?: string): string => join(qaDir(root, home), 'pulls.json');
/** What is known of each pull request, the newest first. A test whose process is gone did not finish. */
export function pullRecords(root: string, home?: string): PullRecord[] {
  return Object.values(readJson<Record<string, PullRecord>>(stateFile(root, home), {}))
    .map((r) => (r.outcome === 'running' && !(r.pid && alive(r.pid)) ? { ...r, outcome: 'blocked' as const, said: 'the test ended before it was done' } : r)).sort((a, b) => b.at - a.at);
}
export function keepRecord(root: string, r: PullRecord, home?: string): void {
  const all = readJson<Record<string, PullRecord>>(stateFile(root, home), {});
  all[r.number] = r;
  const kept = Object.values(all).sort((a, b) => b.at - a.at).slice(0, 200);
  mkdirSync(qaDir(root, home), { recursive: true, mode: 0o700 });
  writeJsonAtomic(stateFile(root, home), Object.fromEntries(kept.map((x) => [x.number, x])));
}

export const CONTEXT = 'onecrew/qa';
const RETRIES = 3;
/** Whether this commit still needs its test: another computer or CI may have done it, which the check on the commit says. */
export function needsTest(api: GitHubApi, repo: string, p: Pull, last: PullRecord | undefined, now: number): boolean {
  if (last?.sha === p.sha) return last.outcome === 'blocked' && (last.tries ?? 1) < RETRIES && now - last.at > 30 * 60_000;
  const s = ((api.call('GET', `repos/${repo}/commits/${p.sha}/status`) as Row).statuses as Row[] | undefined)?.find((x) => x.context === CONTEXT);
  // A test that somebody started and never ended does not hold the commit for ever.
  return !s || (s.state === 'pending' && now - Date.parse(String(s.updated_at)) > 3 * 3600_000);
}

// ---- what to test ---------------------------------------------------------------------------------------------------

const PLAN_HEADING = /^(test plan|testing|how to test|how to verify|manual test(s|ing)?( plan)?|qa( plan| steps)?|acceptance criteria)$/i;
const NO_APP = /\.(md|mdx)$|^\.github\/|^\.?docs?\/|(^|\/)(LICENSE|CODEOWNERS|\.gitignore)$/i;
export interface PullPlan { cases: Case[]; /** The ones written for it now, that no file holds yet. */ made: Case[]; issues: number[]; notes: string[] }

export async function planPull(root: string, api: GitHubApi, repo: string, p: Pull, o: { target: Target; ask?: Ask; /** What a model wrote for it before. A new push is held to the same cases. */ before?: readonly Case[] }): Promise<PullPlan> {
  const notes: string[] = [], made: Case[] = [];
  const files = (api.call('GET', `repos/${repo}/pulls/${p.number}/files?per_page=100`) as Row[]).map((f) => String(f.filename));
  if (files.length && files.every((f) => NO_APP.test(f))) return { cases: [], made, issues: [], notes: ['It changes documents only, so there is no app behaviour to test.'] };
  const commits = (api.call('GET', `repos/${repo}/pulls/${p.number}/commits?per_page=100`) as Row[]).map((c) => String(c.commit?.message ?? ''));
  const issues = linkedIssues([p.title, p.body, ...commits].join('\n')).filter((n) => n !== p.number).slice(0, 10);
  const { cases: all, wrong } = readCases(root);
  notes.push(...wrong.filter((w) => files.includes(w.file)).map((w) => `${w.file} is not a case: ${w.errors.join('; ')}`));
  const touches = (c: Case): boolean => { const m = /^module (.+)$/.exec(c.source ?? '')?.[1]?.replace(/\\/g, '/').replace(/^\.\/|\/$/g, ''); return Boolean(m && files.some((f) => f.startsWith(`${m}/`))); };
  const chosen = all.filter((c) => issues.some((n) => c.source === `issue ${n}`) || c.source === `pull ${p.number}` || files.includes(`qa/cases/${c.id}.yaml`) || touches(c) || c.tags.includes('smoke'));

  const words: string[] = [];
  for (const n of issues) {
    if (all.some((c) => c.source === `issue ${n}`)) continue;
    try { made.push(...fromIssue(api, repo, n, o.target)); } catch (e) {
      if (!/Acceptance criteria/.test((e as Error).message)) { notes.push(`#${n} could not be read: ${(e as Error).message}`); continue; }
      const issue = api.call('GET', `repos/${repo}/issues/${n}`) as Row;
      words.push(`# ${String(issue.title ?? '')}\n\n${String(issue.body ?? '')}`);
    }
  }
  const plan = itemsUnder(p.body, PLAN_HEADING) ?? [];
  if (plan.length && !all.some((c) => c.source === `pull ${p.number}`)) {
    made.push({ id: `pull-${p.number}`, name: p.title, target: o.target, start: '/', needs: [], steps: [`Open the part of the app this is about: ${p.title}`, 'Try each thing that is expected, one after the other'], expect: plan, checks: [], tags: ['pull'], source: `pull ${p.number}` });
  }
  // Nobody wrote down what to look at, so a model says it from the words of the pull request and its issues.
  const known = (o.before ?? []).filter((c) => c.source === `pull ${p.number}` && c.id !== `pull-${p.number}`);
  if (!made.length && known.length) made.push(...known);
  else if (!made.length && !chosen.some((c) => !c.tags.includes('smoke') || issues.some((n) => c.source === `issue ${n}`)) && o.ask) {
    try {
      const text = [`# ${p.title}`, p.body, ...words, `Files changed:\n${files.slice(0, 60).map((f) => `- ${f}`).join('\n')}`].join('\n\n').slice(0, 40_000);
      made.push(...(await casesFromText(`pull request ${p.number}`, text, o.ask, o.target)).slice(0, 5).map((c) => ({ ...c, tags: [...new Set([...c.tags, 'pull'])], source: `pull ${p.number}` })));
    } catch (e) { notes.push(`No case could be written from its description: ${(e as Error).message}`); }
  }
  if (!made.length && !chosen.length) notes.push('Nothing says what to test: add "Acceptance criteria" to its issue, a "Test plan" list to its description, or a case tagged smoke.');
  return { cases: [...chosen, ...made], made, issues, notes };
}

// ---- where it runs --------------------------------------------------------------------------------------------------

const git = (cwd: string, ...a: string[]): string => {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 32 << 20 });
  if (r.status !== 0) throw new Error(`git ${a[0]}: ${(r.stderr || r.error?.message || 'it did not answer').trim().split('\n').at(-1)}`);
  return r.stdout.trim();
};

/** The pull request's code: this folder when it holds that very commit, as in CI, else a copy beside the workspace's data. */
export function codeOf(root: string, p: Pull, home?: string): { dir: string; close: () => void } {
  if (git(root, 'rev-parse', 'HEAD') === p.sha) return { dir: root, close: () => {} };
  if (!/^[0-9a-f]{40}$/.test(p.sha)) throw new Error('GitHub did not name the commit');
  const dir = join(qaDir(root, home), 'pulls', String(p.number));
  const drop = (): void => { if (existsSync(dir)) { spawnSync('git', ['worktree', 'remove', '--force', dir], { cwd: root, windowsHide: true }); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } spawnSync('git', ['worktree', 'prune'], { cwd: root, windowsHide: true }); };
  drop();
  git(root, 'fetch', '--quiet', 'origin', `pull/${p.number}/head`);
  mkdirSync(join(dir, '..'), { recursive: true, mode: 0o700 });
  git(root, 'worktree', 'add', '--quiet', '--detach', dir, p.sha);
  return { dir, close: drop };
}

const words = (t: string): RegExp => new RegExp(`^${t.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[\\w.-]+')}/?$`);
/** The preview address of this pull request: from its number, branch or commit, or the one its deployment names when `*` stands in it. */
export function previewOf(pattern: string, api: GitHubApi, repo: string, p: Pull): string | undefined {
  const slug = p.branch.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const at = pattern.replace(/\{pr\}/g, String(p.number)).replace(/\{branch\}/g, slug).replace(/\{sha\}/g, p.sha.slice(0, 7));
  if (!at.includes('*')) return at;
  for (const d of (api.call('GET', `repos/${repo}/deployments?sha=${p.sha}&per_page=20`) as Row[])) {
    const s = (api.call('GET', `repos/${repo}/deployments/${Number(d.id)}/statuses?per_page=1`) as Row[])[0], url = String(s?.environment_url ?? '');
    if (s?.state === 'success' && words(at).test(url)) return url;
  }
  return undefined;
}

const run = (command: string, cwd: string, env: NodeJS.ProcessEnv, say: (t: string) => void): { child: ChildProcess; tail: () => string } => {
  say(command);
  const child = spawn(command, { cwd, env, shell: true, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d: Buffer) => { out = (out + d.toString()).slice(-4000); });
  child.on('error', (e) => { out += e.message; });
  return { child, tail: () => out.trim().split(/\r?\n/).slice(-4).join(' ').slice(0, 500) };
};
const ended = (c: ChildProcess): Promise<number> => new Promise((ok) => { c.on('close', (code) => ok(code ?? 1)); c.on('error', () => ok(127)); });

interface Place { settings: QaSettings; where: string; on?: string; close: () => Promise<void> }
/** Gets the version of the pull request answering, and says where; what it started it stops. */
async function bringUp(d: RunDeps, code: string, api: GitHubApi, repo: string, p: Pull, cases: readonly Case[], on?: string): Promise<Place> {
  if (on) return { settings: inEnvironment(d.settings, on), where: on, on, close: async () => {} };
  const names = Object.keys(d.settings.projects), wanted = new Set(cases.map((c) => c.project ?? (names.length === 1 ? names[0]! : ''))), started: ChildProcess[] = [];
  const settings: QaSettings = { ...d.settings, projects: { ...d.settings.projects } }, where: string[] = [];
  const close = async (): Promise<void> => { for (const c of started.splice(0)) if (c.pid) await killTree(c.pid, 2000); };
  try {
    for (const name of wanted) {
      const project = settings.projects[name], how = project?.pulls;
      if (!project) continue;
      if (how?.preview) {
        const url = previewOf(how.preview, api, repo, p);
        if (!url) throw new Error(`no finished deployment of this commit has an address like ${how.preview}`);
        settings.projects[name] = { ...project, url, allowedOrigins: [...project.allowedOrigins, originOf(url)], data: {} };
        where.push(url);
        continue;
      }
      if (!how?.start) {
        if (code === d.root) { where.push('this checkout'); continue; }
        throw new Error(`nothing says how a pull request of ${name} is started. Add projects.${name}.pulls to .onecrew/qa.json: "start" with the command that runs the app, or "preview" with the address your previews get`);
      }
      const folder = join(code, relative(d.root, d.folder(name) ?? d.root)), ask = { ...(project.url ? { url: project.url } : {}), ...(project.health ? { healthPath: project.health } : {}) };
      if (project.url && (await askHealth(ask)).health === 'ok') throw new Error(`${project.url} is already in use by another copy of the app; stop it, or give pull requests a preview address`);
      const env = { ...d.env, ...(project.url && new URL(project.url).port ? { PORT: new URL(project.url).port } : {}) };
      if (how.install) { const i = run(how.install, folder, env, d.log); if (await ended(i.child)) throw new Error(`${how.install} failed: ${i.tail()}`); }
      const app = run(how.start, folder, env, d.log);
      let over = false;
      void ended(app.child).then(() => { over = true; });
      started.push(app.child);
      for (const end = Date.now() + project.timeoutSec * 1000; project.url;) {
        const a = await askHealth(ask);
        if (a.health === 'ok') break;
        if (over || Date.now() > end) throw new Error(`${name} did not start: ${over ? app.tail() || 'it ended' : a.why}`);
        await new Promise((r) => setTimeout(r, d.everyMs ?? 500));
      }
      where.push('its own copy');
    }
    return { settings, where: [...new Set(where)].join(' and ') || 'this checkout', close };
  } catch (e) { await close(); throw e; }
}

// ---- what is said ---------------------------------------------------------------------------------------------------

/** What was on a screen or in a title is quoted, so it cannot mention a person, add a column or draw a page of its own. */
const cell = (t: string, n = 200): string => { const s = t.replace(/`/g, "'").replace(/\|/g, '/').replace(/\s+/g, ' ').trim(); return s ? `\`${s.length > n ? `${s.slice(0, n - 1)}…` : s}\`` : ''; };
const RESULT: Record<string, string> = { passed: 'Passed', failed: '**Failed**', blocked: 'Could not run', stopped: 'Stopped' };
const seen = (c: CaseRun): string => { const f = failureOf(c); return f ? `${cell(f.where)} ${cell(f.seen)}` : c.state === 'passed' ? `${c.steps.length} steps, ${c.expect.length + c.checks.length} expectations met` : cell(c.reason ?? ''); };

export interface PullResult { pull: Pull; outcome: Exclude<Outcome, 'running'>; said: string; notes: string[]; issues: number[]; run?: QaRun; where?: string; draft?: string; made: string[] }
export interface Noted { type: IssueType; title: string; body: string }
const NOTED = '<!-- onecrew-found ';
/** What a tester would file after this test: each failure as a bug, and what was noticed on the way with its own kind. */
export function notedIn(r: PullResult): Noted[] {
  const cases = r.run?.cases ?? [], from = `Found by the test of pull request #${r.pull.number} at ${r.pull.sha.slice(0, 9)}.`;
  return [
    ...cases.filter((c) => c.state === 'failed').map((c): Noted => { const f = failureOf(c)!; return { type: 'bug', title: `${c.name}: ${f.title ?? 'not as expected'}`.slice(0, 200), body: [from, '', 'Steps:', ...c.steps.map((s) => `${s.n}. ${s.text}`), '', 'Expected:', ...c.expect.map((e) => `- ${e.text}`), '', `Seen at ${f.where}: ${f.seen}`].join('\n').slice(0, 3000) }; }),
    ...cases.flatMap((c) => (c.found ?? []).map((f): Noted => ({ type: f.type, title: f.title.slice(0, 200), body: [from, '', `Seen: ${f.saw}`, `Better: ${f.better}`].join('\n').slice(0, 3000) }))),
  ].slice(0, 20);
}
/** The same list read back from the comment, for a server that has no copy of the run. It only fills in a form that a person sends. */
export function readNoted(comment: string): Noted[] {
  const at = comment.indexOf(NOTED), end = comment.indexOf(' -->', at);
  if (at < 0 || end < 0) return [];
  try {
    const all = JSON.parse(comment.slice(at + NOTED.length, end)) as unknown;
    return (Array.isArray(all) ? all : []).filter((x): x is Noted => ISSUE_TYPES.includes(x?.type) && typeof x.title === 'string' && typeof x.body === 'string').slice(0, 20).map((x) => ({ type: x.type, title: x.title.slice(0, 200), body: x.body.slice(0, 3000) }));
  } catch { return []; }
}

export function pullComment(r: PullResult): string {
  const { pull: p, run } = r, failed = run?.cases.filter((c) => c.state === 'failed') ?? [];
  return [
    `<!-- onecrew-qa pull=${p.number} sha=${p.sha} outcome=${r.outcome} -->`,
    `**QA ${r.outcome === 'passed' ? 'passed' : r.outcome === 'failed' ? 'failed' : r.outcome === 'nothing' ? 'had nothing to test' : 'could not run'}** at ${p.sha.slice(0, 9)}${r.where ? `, on ${r.where}` : ''}: ${r.said}`, '',
    ...(run ? ['| Case | Result | Seen |', '| --- | --- | --- |', ...run.cases.map((c) => `| ${cell(c.name, 120)} | ${RESULT[c.state] ?? c.state} | ${seen(c)} |`), ''] : []),
    ...failed.slice(0, 10).flatMap((c) => [`<details><summary>Steps of ${cell(c.name, 120)}</summary>`, '', ...c.steps.map((s) => `${s.n}. ${cell(s.text)}: ${s.state === 'done' ? 'done' : s.state === 'failed' ? 'does not work' : 'not reached'}${s.saw ? `, ${cell(s.saw)}` : ''}`), '', '</details>', '']),
    ...((n) => (n.length ? ['**Noticed on the way**', '', ...n, ''] : []))((run?.cases ?? []).flatMap((c) => c.found ?? []).slice(0, 10).map((f) => `- ${f.type[0]!.toUpperCase()}${f.type.slice(1)}: ${cell(f.title, 200)}, ${cell(f.saw)}`)),
    ...r.notes.map((n) => `- ${n}`), ...(r.notes.length ? [''] : []),
    ...(run ? [`Pictures, video and trace of every step: \`onecrew qa show ${run.id}\` on the computer that ran it, or this run's artifact on GitHub Actions.`] : []),
    ...(r.draft ? [`${r.made.length} ${r.made.length === 1 ? 'case was' : 'cases were'} written for this pull request. To keep ${r.made.length === 1 ? 'it' : 'them'} for every later run: \`onecrew qa plan accept ${r.draft}\`.`] : []),
    ...((n) => (n.length ? ['', `${NOTED}${JSON.stringify(n).replace(/[<>]/g, (c) => (c === '<' ? '\\u003c' : '\\u003e'))} -->`] : []))(notedIn(r)),
  ].join('\n').trimEnd();
}
function issueComment(r: PullResult, n: number): string | undefined {
  const its = r.run?.cases.filter((c) => c.source === `issue ${n}`) ?? [];
  if (!its.length) return undefined;
  const good = its.every((c) => c.state === 'passed'), bad = its.some((c) => c.state === 'failed');
  return [`<!-- onecrew-qa pull=${r.pull.number} issue=${n} sha=${r.pull.sha} outcome=${good ? 'passed' : bad ? 'failed' : 'blocked'} -->`,
    `Tested in pull request #${r.pull.number} at ${r.pull.sha.slice(0, 9)}: ${good ? 'every expectation is met.' : bad ? 'not as expected yet.' : 'it could not run.'}`, '',
    ...its.flatMap((c) => [...c.expect.map((e) => `- ${e.met === true ? 'Met' : e.met === false ? 'Not met' : 'Not seen'}: ${cell(e.text)}${e.saw ? `, ${cell(e.saw)}` : ''}`), ...(c.state === 'passed' ? [] : [`- ${seen(c)}`])])].join('\n');
}
/** Whether a comment is by someone who works on the repository. Anyone can write our mark, and a comment of theirs stays theirs to change. */
export const byTheTeam = (c: { author_association?: unknown; user?: { type?: unknown } | null }): boolean => c.user?.type === 'Bot' || ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(String(c.author_association));
/** One comment for each pull request, brought up to date, so a branch with twenty pushes has one result and not twenty. */
function sayOnce(api: GitHubApi, repo: string, n: number, mark: string, body: string): void {
  const mine = (api.call('GET', `repos/${repo}/issues/${n}/comments?per_page=100`) as Row[]).find((c) => byTheTeam(c) && String(c.body ?? '').startsWith(mark));
  if (mine) api.call('PATCH', `repos/${repo}/issues/comments/${Number(mine.id)}`, { body }); else api.call('POST', `repos/${repo}/issues/${n}/comments`, { body });
}
const STATE: Record<Outcome, string> = { running: 'pending', passed: 'success', failed: 'failure', blocked: 'error', nothing: 'success' };
const mark = (api: GitHubApi, repo: string, p: Pull, outcome: Outcome, said: string): void => { api.call('POST', `repos/${repo}/statuses/${p.sha}`, { state: STATE[outcome], context: CONTEXT, description: said.slice(0, 140), ...(process.env.GITHUB_RUN_ID ? { target_url: `https://github.com/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}` } : {}) }); };

export interface PullOptions { repo: string; api: GitHubApi; deps: RunDeps; on?: string; /** Says the result on GitHub. */ post?: boolean; /** Runs code from outside the repository, and gives it the test accounts. */ fork?: boolean; /** What new cases run on; read from the settings when absent. */ target?: Target; ask?: Ask }

/** Tests one pull request from beginning to end. */
export async function testPull(root: string, p: Pull, o: PullOptions): Promise<PullResult> {
  const { api, repo, deps: d } = o, home = d.home, now = d.now ?? Date.now, said = d.log;
  const before = pullRecords(root, home).find((x) => x.number === p.number), tries = before?.sha === p.sha ? (before.tries ?? 0) + 1 : 1;
  const record = (outcome: Outcome, more: Partial<PullRecord> = {}): void => keepRecord(root, { number: p.number, title: p.title, url: p.url, sha: p.sha, outcome, at: now(), tries, ...(before?.rounds ? { rounds: before.rounds } : {}), ...more }, home);
  record('running', { pid: process.pid });
  let r: PullResult = { pull: p, outcome: 'blocked', said: '', notes: [], issues: [], made: [] }, code: { dir: string; close: () => void } | undefined, place: Place | undefined;
  try {
    if (o.post) mark(api, repo, p, 'running', 'Testing it');
    if (p.fork && !o.fork) throw new Error('it comes from a fork. Its code would run here and see the test accounts, so a person starts it with --fork after reading it');
    code = codeOf(root, p, home);
    const target: Target = o.target ?? (Object.values(d.settings.projects).some((x) => x.url) || !Object.keys(d.settings.projects).length ? 'web' : Object.values(d.settings.projects).some((x) => x.android) ? 'android' : 'ios');
    const earlier = readDrafts(root, home).drafts.filter((x) => x.from === `pull ${p.number}`);
    const plan = await planPull(code.dir, api, repo, p, { target, before: earlier.flatMap((x) => x.cases), ...(o.ask ? { ask: o.ask } : {}) });
    r = { ...r, notes: plan.notes, issues: plan.issues };
    if (!plan.cases.length) r = { ...r, outcome: 'nothing', said: plan.notes.at(-1) ?? 'nothing to test' };
    else {
      if (plan.made.length) {
        // Written once for a pull request: an earlier draft of it that nobody took gives way.
        for (const x of earlier) dropDraft(root, x.id, home);
        const draft = propose(root, `pull ${p.number}`, plan.made, now(), home);
        r = { ...r, draft: draft.id, made: draft.cases.map((c) => c.id), notes: [...r.notes, ...draft.notes] };
        plan.cases = [...plan.cases.filter((c) => !plan.made.includes(c)), ...draft.cases];
      }
      said(`#${p.number}: ${plan.cases.length} ${plan.cases.length === 1 ? 'case' : 'cases'}`);
      place = await bringUp(d, code.dir, api, repo, p, plan.cases, o.on);
      const dir = code.dir, folder = (name: string): string | undefined => { const f = d.folder(name); return f && dir !== root ? join(dir, relative(root, f)) : f; };
      const run = await runCases({ ...d, settings: place.settings, folder, code: dir, pull: p.number, trigger: 'pull', ...(place.on ? { on: place.on } : {}), started: (x) => { record('running', { pid: process.pid, run: x.id }); d.started?.(x); } }, `pull request #${p.number}: ${p.title}`, plan.cases);
      const failed = run.cases.some((c) => c.state === 'failed'), passed = run.cases.every((c) => c.state === 'passed');
      r = { ...r, run, where: place.where, outcome: failed ? 'failed' : passed ? 'passed' : 'blocked', said: summary(run) };
    }
  } catch (e) { r = { ...r, outcome: 'blocked', said: (e as Error).message }; }
  finally { await place?.close(); code?.close(); }
  record(r.outcome, { said: r.said, ...(r.run ? { run: r.run.id } : {}) });
  if (o.post) {
    mark(api, repo, p, r.outcome, r.said);
    sayOnce(api, repo, p.number, `<!-- onecrew-qa pull=${p.number} sha=`, pullComment(r));
    for (const n of r.issues) { const body = issueComment(r, n); if (body) sayOnce(api, repo, n, `<!-- onecrew-qa pull=${p.number} issue=${n} `, body); }
  }
  return r;
}
