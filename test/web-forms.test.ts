// What the pages' forms send: each does what the terminal command does, through the same function, and refuses what it refuses.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { rules } from '../src/core/agentpane/rules.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { approve, list } from '../src/core/company/decisions.ts';
import type { OnboardSeam } from '../src/core/company/onboard.ts';
import { employees, importSnapshot } from '../src/core/company/people.ts';
import { readDrafts } from '../src/core/qa/plan.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';
import { openRelease, standing } from '../src/core/release/flow.ts';
import { companyPagesApi } from '../src/web/company-pages.ts';
import { pipelinePageApi } from '../src/web/pipeline-page.ts';
import { opsPagesApi } from '../src/web/ops-pages.ts';
import { qaPageApi } from '../src/web/qa-page.ts';
import { repoPagesApi } from '../src/web/repo-pages.ts';
import type { WebAction } from '../src/web/server.ts';
import { sessionPageApi } from '../src/web/session-page.ts';

const temp = (name: string): string => mkdtempSync(join(tmpdir(), `onecrew-forms-${name}-`));
type Said = { said: string; id?: string; lines?: string[] };
const doer = (actions: Record<string, WebAction>) => async (name: string, body: Record<string, unknown>): Promise<Said> => (await actions[name]!.run(body)) as Said;
const none = new URLSearchParams();

const USERS: Record<string, number> = { dana: 1, lee: 2, ann: 3, sam: 4, kit: 5 };
const github: GitHubApi = { call: (_m, path) => {
  const login = /^users\/(.+)$/.exec(path)?.[1];
  if (login && USERS[login]) return { id: USERS[login], login };
  throw new Error(`GitHub refused ${path}`);
} };

test('people are added, hired and onboarded from the page under the rules of the terminal', async () => {
  const root = temp('people'), granted: string[] = [];
  const teams = new Set<string>();
  const seam: OnboardSeam = {
    orgState: () => 'active', inviteToOrg: () => ({ ok: true, response: '' }),
    teamState: (_o, t) => (teams.has(t) ? 'active' : 'none'), addToTeam: (_o, t, l) => { teams.add(t); granted.push(`${t}/${l}`); return { ok: true, response: '200' }; },
    repoState: () => 'none', addCollaborator: () => ({ ok: true, response: '' }),
  };
  const page = companyPagesApi(root, github, seam), act = doer(page.actions);
  const choices = () => (page.endpoints.people!(none) as { choices: { needsDecision: boolean; alone: string[]; approvals: number; hiring: { id: string }[]; teams: string[] } }).choices;
  for (const a of ['people-add', 'people-onboard']) assert.equal(page.actions[a]!.confirm, true, `${a} changes who can reach what`);

  const dana = { id: 'dana', login: '@dana', email: 'd@a.test', department: 'ops', position: 'CEO', authority: 'company_owner' };
  await assert.rejects(act('people-add', { ...dana, login: 'nobody' }), /GitHub refused/);
  await assert.rejects(act('people-add', { ...dana, login: 'a/b' }), /not a GitHub username/);
  assert.equal(choices().needsDecision, false);
  await act('people-add', { ...dana, id: 'ann', login: 'ann', authority: 'employee' });
  await act('people-add', dana);
  assert.equal(employees(root)[1]!.githubId, 1, 'the number comes from GitHub, not from the person typing');

  // From the first owner on, adding is hiring.
  const lee = { id: 'lee', login: 'lee', email: 'l@a.test', department: 'eng', position: 'Engineer', authority: 'employee' };
  assert.equal(choices().needsDecision, true);
  await assert.rejects(act('people-add', lee), /employee id/);
  await assert.rejects(act('people-add', { ...lee, by: 'ann' }), /hiring is approved by/);
  assert.deepEqual(choices().alone, ['dana']);
  assert.match((await act('decision-propose', { title: 'Hire lee', action: 'hiring', sources: 'a.md\nb.md', by: 'ann' })).said, /D-0001 is proposed. It needs approval by company owner/);
  await assert.rejects(act('decision-propose', { title: 'x', action: 'hiring', by: 'stranger' }), /not an active employee/);
  assert.deepEqual(list(root)[0]!.sources, ['a.md', 'b.md']);
  assert.deepEqual(choices().hiring, [], 'only an approved decision is offered');
  approve(root, 'D-0001', { id: 'dana', kind: 'human' }, 'needed');
  assert.deepEqual(choices().hiring.map((h) => h.id), ['D-0001']);
  assert.match((await act('people-add', { ...lee, by: 'dana', decision: 'D-0001' })).said, /under D-0001/);
  assert.deepEqual(choices().hiring, [], 'a decision adds one person');
  assert.match((await act('people-add', { ...lee, id: 'sam', login: 'sam', by: 'dana' })).said, /sam is added .* under D-0002/, 'the only approver needs no decision of their own');

  assert.equal(page.actions['hiring-rule']!.confirm, true);
  await assert.rejects(act('hiring-rule', { approvals: '2', by: 'ann' }), /only a company owner/);
  await assert.rejects(act('hiring-rule', { approvals: '3', by: 'dana' }), /1 or 2/);
  await act('hiring-rule', { approvals: '2', by: 'dana' });
  assert.equal(choices().approvals, 2);

  await assert.rejects(act('people-onboard', { id: 'lee', by: 'dana', teams: ['eng'] }), /import the org first/);
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [{ slug: 'eng', members: [1], repos: [] }] });
  await assert.rejects(act('people-onboard', { id: 'lee', by: 'lee', teams: ['eng'] }), /lee is employee/);
  const r = await act('people-onboard', { id: 'lee', by: 'dana', teams: ['eng'], repos: '' });
  assert.match(r.said, /lee is onboarded/);
  assert.match((await act('people-add', { id: 'kit', login: 'kit', email: 'k@a.test', department: 'eng', position: 'Engineer', authority: 'employee', by: 'dana', teams: ['eng'], repos: '' })).said, /kit is added .*GitHub confirmed every grant/, 'teams chosen on the form are granted at once');
  assert.deepEqual(granted, ['eng/lee']);
  assert.ok(r.lines!.some((l) => l.includes('Claude Code')), 'the steps the person does themself are told');
  assert.doesNotMatch(JSON.stringify(page.endpoints.people!(none)), /@a\.test/, 'an email address is taken and never shown');
});

function repo(): { dir: string; git: (...a: string[]) => string } {
  const dir = temp('repo');
  mkdirSync(join(dir, '.onecrew'));
  const git = (...a: string[]): string => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.invalid'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git('config', k!, v!);
  writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'forms', workDir: '.work', release: { branch: false, check: '', environments: [{ name: 'production' }] } }));
  writeFileSync(join(dir, 'package.json'), '{\n  "name": "forms",\n  "version": "0.1.0"\n}\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'feat: first version');
  return { dir, git };
}

test('a release is planned and taken through its next step only, with the reason a step needs', async () => {
  const r = repo(), page = { ...opsPagesApi({ root: r.dir, configure: () => ({}) }), actions: pipelinePageApi({ root: r.dir }).actions }, act = doer(page.actions);
  type Open = { version: string; active: boolean; next: { command: string }; asks: { name: string; words: string; mayFail: boolean } };
  const open = (): Open => (page.endpoints.releases!(none) as { open: Open[] }).open[0]!;
  const go = (extra: object = {}) => act('release-step', { version: open().version, command: open().next.command, ...extra });
  assert.equal(page.actions['release-step']!.confirm, true);
  assert.ok((await act('release-plan', { version: '0.2.0' })).lines!.length);
  assert.deepEqual([open().version, open().active, open().asks.name], ['0.2.0', true, 'candidate']);
  r.git('add', '-A');
  r.git('commit', '-q', '-m', 'chore: plan');
  await assert.rejects(act('release-step', { version: '0.2.0', command: 'onecrew release publish --push' }), /has moved on/, 'a step is never skipped');
  await go();
  // The marks of an agent on whoever started the daemon do not decide who pressed the button.
  const before = process.env.CLAUDECODE;
  process.env.CLAUDECODE = '1';
  try {
    assert.deepEqual([open().asks.name, open().asks.words], ['test', 'required']);
    await assert.rejects(go(), /what you checked/);
    await assert.rejects(go({ words: '--push' }), /cannot start with --/);
    await go({ words: 'opened every page' });
    assert.equal(standing(openRelease(r.dir)).tested, true);
    assert.equal(open().asks.name, 'approve');
    await assert.rejects(go(), /say why/);
    await go({ words: 'it is ready' });
    assert.equal(standing(openRelease(r.dir)).approved, true);
  } finally { if (before === undefined) delete process.env.CLAUDECODE; else process.env.CLAUDECODE = before; }
});

test('work and rules are added from their pages', async () => {
  const r = repo(), work = repoPagesApi(r.dir), act = doer(work.actions);
  const made = await act('work-add', { title: ' Fix the total ', priority: '1', due: '2027-01-10', labels: 'web, bug' });
  const { items } = await work.endpoints.work!(none) as { items: { id: string; title: string; priority: number; due?: string; labels?: string[] }[] };
  const it = items.find((i) => i.id === made.id)!;
  assert.deepEqual([it.title, it.priority, it.due, it.labels], ['Fix the total', 1, '2027-01-10', ['web', 'bug']]);
  await assert.rejects(act('work-add', { title: '' }), /a title is required/);
  await assert.rejects(act('work-add', { title: 'x', priority: '9' }), /priority is 0 to 3/);

  const home = temp('home'), before = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = home;
  try {
    const rule = doer(opsPagesApi({ root: r.dir, configure: () => ({}) }).actions);
    await rule('rule-add', { text: 'Answer in short sentences', agent: 'claude', here: true, until: '2099-01-01' });
    const [kept] = rules(home);
    assert.deepEqual([kept!.text, kept!.targets.agent, kept!.targets.repo?.length], ['Answer in short sentences', ['claude'], 1]);
    assert.ok(kept!.expires);
    await assert.rejects(rule('rule-add', { text: 'x', agent: 'someone' }), /not an agent/);
    await assert.rejects(rule('rule-add', { text: '' }));
  } finally { if (before === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = before; }
});

test('test cases are drafted from a document of this repository, and nothing is written', async () => {
  const root = temp('qa'), home = temp('qa-home');
  writeFileSync(join(root, 'needs.md'), '# Needs\nA visitor can sign in.\n');
  const ask = async () => JSON.stringify({ cases: [{ name: 'Signing in works', steps: ['Sign in'], expect: ['The home page shows'] }] });
  const act = doer(qaPageApi({ root, home, ask }).actions);
  assert.match((await act('qa-draft', { source: 'document', document: 'needs.md', target: 'web' })).said, /D-1: 1 case drafted/);
  assert.equal(readDrafts(root, home).drafts[0]!.cases[0]!.name, 'Signing in works');
  await assert.rejects(act('qa-draft', { source: 'document', document: '../outside.md' }), /a document of this repository/);
  await assert.rejects(act('qa-draft', { source: 'document', document: join(tmpdir(), 'outside.md') }), /a document of this repository/);
  await assert.rejects(act('qa-draft', { source: 'document', document: 'needs.md', target: 'fridge' }), /the target is one of/);
  await assert.rejects(act('qa-trace', { id: 'Q-9', case: 'x' }));
});

test('an agent session is started and carried on from the page, as the same session the terminal has', async () => {
  const root = temp('session'), home = temp('session-home'), ops = new AgentOpsStore(join(home, 'agentops'));
  ops.saveAccounts([{ id: 'work', provider: 'claude', enabled: true, auth: 'cli-default', priority: 1 }] as unknown as ReturnType<AgentOpsStore['accounts']>);
  const jobs: string[][] = [];
  let running: string[] = [];
  const page = sessionPageApi({ root, home, ops: () => ops, found: async () => ['codex'], running: async () => running, run: async (j) => { jobs.push([j.name, ...j.args]); running = [j.name]; } });
  const act = doer(page.actions), store = new PaneStore(root, home);
  assert.deepEqual((await page.endpoints['agent-accounts']!(none) as { accounts: { id: string }[]; chosen: string }).chosen, 'work');
  await assert.rejects(act('account-use', { provider: 'gemini' }), /no such sign-in/);
  await act('account-use', { provider: 'codex' });
  assert.deepEqual(ops.accounts().map((a) => [a.id, a.auth]), [['work', 'cli-default'], ['codex', 'cli-default']]);
  await assert.rejects(act('session-start', { account: 'other', request: 'x' }), /connected agent accounts/);
  await assert.rejects(act('session-start', { account: 'work', request: ' ' }), /say what to do/);
  assert.equal(store.list().length, 0, 'a refused start leaves no empty session behind');

  const { id } = await act('session-start', { account: 'work', request: 'Fix the total' });
  assert.deepEqual(jobs, [[`agent:${id}`, 'agent', 'turn', id]]);
  assert.equal(store.take(id!), 'Fix the total');
  const log = async () => await page.endpoints['session-log']!(new URLSearchParams({ id: id! })) as { running: boolean; lines: string[] };
  assert.equal((await log()).running, true);
  assert.ok((await log()).lines.includes('you> Fix the total'));

  assert.match(JSON.stringify(await act('session-say', { id, request: 'And the coupon' })), /sent when this reply ends/, 'what is said meanwhile waits');
  assert.equal(store.take(id!), null, 'it is not given to the reply that is running');
  assert.deepEqual((await log() as unknown as { waiting: string[] }).waiting, ['And the coupon']);
  running = [];
  await act('session-say', { id, request: 'And the tax' });
  assert.equal(store.take(id!), 'And the coupon\n\nAnd the tax', 'what waited goes along, in order');
  await assert.rejects(act('session-say', { id: 's99', request: 'x' }), /no session s99/);

  // What the terminal sets with edits, /model, /thinking and /mode.
  type View = { entries: { kind: string }[]; set: { edits: boolean; model: string; effort: string; mode: string; allowed: string[] } };
  const view = async (): Promise<View> => await log() as unknown as View;
  assert.deepEqual((await view()).entries.map((e) => e.kind), ['you', 'you']);
  assert.deepEqual((await view()).set, { edits: false, model: 'auto', effort: 'default', mode: 'ask', allowed: [] });
  await act('session-set', { id, edits: true });
  await act('session-set', { id, model: 'opus', effort: 'high', mode: 'pinned' });
  assert.deepEqual((await view()).set, { edits: true, model: 'opus', effort: 'high', mode: 'pinned', allowed: [] });
  await assert.rejects(act('session-set', { id, effort: 'huge' }), /thinking is one of/);
  await assert.rejects(act('session-set', { id, model: '--dangerous flag' }), /not a model/);
  await assert.rejects(act('session-set', { id }), /say what to change/);

  // Only a tool the last reply was refused can be allowed, and the message is sent again.
  await assert.rejects(act('session-allow', { id, tool: 'Bash' }), /was not refused/);
  store.say(id!, ['! Bash was not allowed. To allow it: allow Bash, then ask again', '-- done']);
  running = [];
  await act('session-allow', { id, tool: 'Bash' });
  assert.deepEqual((await view()).set.allowed, ['Bash']);
  assert.equal(store.take(id!), 'And the coupon\n\nAnd the tax');

  running = [`agent:${id}`];
  await assert.rejects(act('session-delete', { id }), /still answering/);
  running = [];
  await act('session-delete', { id });
  assert.equal(store.list().length, 0);
});

test('the people read from GitHub teams who are not in the registry are listed, with their teams, until they are added', async () => {
  const root = temp('unlisted');
  const page = companyPagesApi(root, github, undefined as never), act = doer(page.actions);
  const view = () => page.endpoints.people!(none) as { unlisted: { login: string; githubId: number; teams: string[] }[] };
  await act('people-add', { id: 'dana', login: 'dana', email: 'd@a.test', department: 'ops', position: 'CEO', authority: 'company_owner' });
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [{ slug: 'eng', members: [1, 2], repos: [] }, { slug: 'ops', members: [1, 3], repos: [] }], logins: { dana: 1, lee: 2, ann: 3 } });
  assert.deepEqual(view().unlisted, [{ login: 'ann', githubId: 3, teams: ['ops'], department: 'ops' }, { login: 'lee', githubId: 2, teams: ['eng'] }], 'a team named as a department proposes it');
  await act('people-add', { id: 'lee', login: 'lee', email: 'l@a.test', department: 'eng', position: 'Engineer', authority: 'employee', by: 'dana' });
  assert.deepEqual(view().unlisted.map((u) => u.login), ['ann']);
});
