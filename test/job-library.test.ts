// Ready-made jobs and what is done with them: filled in, changed, shared, taken back, and written as reports by the server.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee } from '../src/core/company/people.ts';
import { STANDARD } from '../src/core/company/department-list.ts';
import { Briefings } from '../src/core/host/briefings.ts';
import { fill, LIBRARY } from '../src/core/schedule/library.ts';
import { scheduleCommand } from '../src/core/schedule/cli.ts';
import { readSchedule } from '../src/core/schedule/run.ts';
import { dueNow, nextTimes, resting, validate, type Job } from '../src/core/schedule/schedule.ts';
import { library, saveReady, type Place } from '../src/core/schedule/shared.ts';
import { jobBookApi, type Book } from '../src/web/job-book.ts';

const T0 = new Date(2026, 11, 28, 8, 0).getTime(), HOUR = 3_600_000;
function people(): string {
  const root = mkdtempSync(join(tmpdir(), 'crew-lib-'));
  for (const [id, n, department, authority] of [['boss', 1, 'Leadership', 'company_owner'], ['dev', 2, 'Engineering', 'employee'], ['fin', 3, 'Finance', 'employee']] as const) addEmployee(root, { id, githubId: n, login: id, email: `${id}@acme.test`, department, position: 'x', authority });
  return root;
}
/** The server's reports as one person's page has them; `cost` is what the next report costs. */
function server() {
  const root = people(), home = mkdtempSync(join(tmpdir(), 'crew-lib-home-')), clock = { t: T0 }, state = { cost: 0.03, fail: '' }, sent: string[] = [], asked: string[] = [];
  const briefings = new Briefings({ root, home, now: () => clock.t, chat: { report: async (who, task) => { asked.push(`${who}: ${task}`); if (state.fail) throw new Error(state.fail); return { text: '**All well**', sources: ['the calendar'], notes: [], costUsd: state.cost }; } }, deliver: async (who, r, title) => { sent.push(`${who}: ${title}: ${r.outcome}`); } });
  const as = (who: string) => {
    const place = (): Place => ({ root, home, who });
    const book: Book = {
      jobs: () => briefings.jobs(who), lastRun: () => briefings.lastRuns(who), changes: () => briefings.changes(who), running: (id) => briefings.isRunning(who, id), missing: (k) => (k === 'briefing' ? undefined : { why: 'Connect an agent first.', go: '/connections' }),
      add: (id, p) => briefings.add(who, id, p), edit: (id, p, s) => briefings.edit(who, id, p, s), copy: (id, to) => briefings.copy(who, id, to), undo: (id) => briefings.undo(who, id), change: (ids, w, u) => briefings.change(who, ids, w, u),
      run: (id) => briefings.start(who, id), runs: () => briefings.runs(who), repos: () => [], modes: [], agents: () => [], spent: () => briefings.spent(who),
    };
    const api = jobBookApi({ place, book, now: () => clock.t });
    return { place, act: async (name: string, b: Record<string, unknown>) => (await api.actions[name]!.run(b)) as { said: string; id?: string; lines?: string[] }, page: () => api.endpoints['job-book']!(new URLSearchParams()) as { jobs: { id: string; title: string; seen: string; newer?: string; paused: boolean; locked: string[]; next: number[] }[]; library: { name: string; title: string; yours: boolean; departments: string[]; waiting?: boolean }[] }, runs: async () => ((await api.endpoints['job-runs']!(new URLSearchParams())) as { runs: { report: boolean; said: string[]; outcome: string }[] }).runs };
  };
  return { root, home, clock, state, sent, asked, briefings, as };
}
const settled = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
/** One that can be used without answering anything. */
const EASY = LIBRARY.find((t) => t.kind === 'briefing' && t.questions.every((q) => q.optional || q.value))!;

test('every ready-made job is whole: it can be filled in, its time is a time, and there is one for each usual department', () => {
  assert.equal(new Set(LIBRARY.map((t) => t.name)).size, LIBRARY.length);
  for (const t of LIBRARY) {
    const task = fill(t, Object.fromEntries(t.questions.map((q) => [q.name, q.value ?? q.options?.[0] ?? (q.kind === 'number' ? '3' : 'something')])));
    assert.doesNotMatch(task, /[{}]|\[\[|\]\]/, t.name);
    assert.ok(t.title && t.gives, t.name);
    assert.equal(nextTimes(t.at, new Date(T0)).length, 3, t.name);
  }
  for (const d of STANDARD.filter((s) => s.usual)) assert.ok(LIBRARY.some((t) => t.departments.includes(d.id)), `none for ${d.name}`);
});

test('a job is used as it is, edited, taken back and brought back, and an edit never lands on somebody else\'s', async () => {
  const s = server(), me = s.as('dev'), { id } = await me.act('job-use', { template: EASY.name });
  assert.equal(me.page().jobs[0]!.title, EASY.title);
  const seen = me.page().jobs[0]!.seen;
  await me.act('job-edit', { id, seen, title: 'Mine', at: 'daily 07:30' });
  await assert.rejects(me.act('job-edit', { id, seen, title: 'Late' }), /changed since you opened it/);
  assert.equal(me.page().jobs[0]!.title, 'Mine');
  await me.act('job-undo', { id });
  assert.equal(me.page().jobs[0]!.title, EASY.title);
  await me.act('job-copy', { id });
  assert.deepEqual(me.page().jobs.map((j) => j.paused), [false, true], 'a copy waits, so nothing runs twice');
  await me.act('job-set', { id, what: 'remove' });
  assert.equal(me.page().jobs.length, 1);
  await me.act('job-undo', { id });
  assert.equal(me.page().jobs.length, 2);
  assert.equal(s.as('fin').page().jobs.length, 0);
});

test('what a job lacks and what it asks is said before anything is added', async () => {
  const s = server(), me = s.as('dev'), asks = LIBRARY.find((t) => t.kind === 'briefing' && t.questions.some((q) => !q.optional && !q.value))!, agent = LIBRARY.find((t) => t.kind === 'agent')!;
  await assert.rejects(me.act('job-use', { template: asks.name }));
  await assert.rejects(me.act('job-use', { template: agent.name }), /Connect an agent first/);
  assert.match((await me.act('job-use-set', { names: [EASY.name, agent.name] })).lines!.join(), /Connect an agent first/);
  assert.equal(me.page().jobs.length, 1);
});

test('templates for a department come first for its people, whatever the company calls it', () => {
  const s = server(), of = (who: string) => s.as(who).page().library;
  const finance = LIBRARY.find((t) => t.departments.length === 1 && t.departments[0] === 'finance')!.name;
  assert.equal(of('fin').find((t) => t.name === finance)!.yours, true);
  assert.equal(of('dev').find((t) => t.name === finance)!.yours, false);
});

test('a shared template waits for a yes, keeps what is locked, tells of new wording, and holds no secret or address', async () => {
  const s = server(), dev = s.as('dev'), boss = s.as('boss'), fin = s.as('fin');
  const draft = { title: 'Customer watch', gives: 'News of one customer', kind: 'briefing' as const, task: 'What is new with {customer}?', at: 'weekly mon 09:00', budget: 0.5, locked: ['task'] };
  assert.throws(() => saveReady(dev.place(), { ...draft, task: 'Write to lee@acme.test' }, 'everyone'), /holds an email address/);
  assert.match(saveReady(dev.place(), draft, 'everyone'), /waits for an owner/);
  assert.equal(library(fin.place()).some((t) => t.title === 'Customer watch'), false);
  const name = boss.page().library.find((t) => t.waiting)!.name;
  await assert.rejects(dev.act('job-template-share', { name }), /refused/);
  await boss.act('job-template-share', { name });
  const { id } = await fin.act('job-use', { template: name, answer_customer: 'Zebra Ltd' });
  assert.equal(s.briefings.jobs('fin')[0]!.prompt, 'What is new with Zebra Ltd?');
  assert.deepEqual(fin.page().jobs[0]!.locked, ['task']);
  await assert.rejects(fin.act('job-edit', { id, task: 'Something else' }));
  saveReady(boss.place(), { ...draft, name, task: 'What is new with {customer}, and what is due?' }, 'everyone');
  assert.equal(fin.page().jobs[0]!.newer, 'What is new with Zebra Ltd, and what is due?');
  await fin.act('job-new-words', { id });
  assert.equal(s.briefings.jobs('fin')[0]!.prompt, 'What is new with Zebra Ltd, and what is due?');
  assert.equal(fin.page().jobs[0]!.newer, undefined);
});

test('the server writes what is due once, sends it, and stops at a limit for a job, a month or a person who left', async () => {
  const s = server(), me = s.as('dev');
  const { id } = await me.act('job-new', { kind: 'briefing', title: 'Morning', task: 'Sum up', at: 'daily 09:00', budget: '0.5' });
  await s.briefings.tick();
  assert.deepEqual(s.asked, [], 'not before its time');
  s.clock.t = T0 + 1.2 * HOUR;
  await s.briefings.tick(); await s.briefings.tick();
  assert.deepEqual(s.asked, ['dev: Sum up'], 'once');
  assert.deepEqual(s.sent, ['dev: Morning: found']);
  const [run] = await me.runs();
  assert.equal(run!.report, true);
  assert.deepEqual(run!.said, ['**All well**', '', 'From:', '- the calendar']);
  s.state.cost = 0.9;
  s.clock.t += 24 * HOUR;
  await s.briefings.tick();
  assert.equal(me.page().jobs[0]!.paused, true, 'it cost more than its limit');
  assert.match((await me.runs())[0]!.said.join('\n'), /more than its limit of \$0.5/);
  s.state.cost = 5;
  await me.act('job-edit', { id, budget: '0' }); await me.act('job-set', { id, what: 'resume' });
  await me.act('job-set', { id, what: 'run' }); await settled();
  s.clock.t += 1000;
  await me.act('job-set', { id, what: 'run' }); await settled();
  assert.equal(s.asked.length, 3, 'the month is used up, so nothing more is asked');
  assert.match((await me.runs())[0]!.said.join(), /reached \$5 this month/);
  assert.equal(s.briefings.spent('fin').usd, 0);
});

test('trying one runs it once now and it never comes back by itself', async () => {
  const s = server(), me = s.as('dev');
  await me.act('job-try', { template: EASY.name });
  await settled();
  assert.equal(s.asked.length, 1);
  for (let i = 0; i < 3; i++) { s.clock.t += 24 * HOUR; await s.briefings.tick(); }
  assert.equal(s.asked.length, 1);
  assert.deepEqual(me.page().jobs[0]!.next, []);
});

test('a job paused until a day starts by itself that day, and a missed run is made up for once or left out', () => {
  const j: Job = { id: 'a', check: 'briefing', prompt: 'x', at: 'daily 09:00', paused: true, until: '2026-12-30' }, on = (d: number, h: number) => new Date(2026, 11, d, h);
  assert.equal(validate({ version: 1, jobs: [j] }).ok, true);
  assert.equal(resting(j, on(29, 23)), true);
  assert.equal(resting(j, on(30, 1)), false);
  const at = { id: 'b', check: 'briefing', prompt: 'x', at: 'daily 09:00' } as Job, last = on(28, 9).getTime();
  // The computer was off from the 28th until the 29th in the evening.
  assert.equal(dueNow(at, on(29, 20), last, last), true);
  assert.equal(dueNow({ ...at, missed: 'skip' }, on(29, 20), last, last), false);
  assert.equal(dueNow({ ...at, missed: 'skip' }, new Date(2026, 11, 29, 9, 5), last, last), true);
});

test('the terminal adds, edits, copies and takes back the same jobs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-lib-cli-')), home = mkdtempSync(join(tmpdir(), 'crew-lib-cli-home-')), out: string[] = [];
  execFileSync('git', ['-C', root, 'init', '-q']);
  const run = (...a: string[]) => scheduleCommand(a, root, { out: (t: string) => out.push(t), home, now: () => T0, onecrew: ['node', 'onecrew.js'] } as never), jobs = () => readSchedule(root).jobs;
  assert.equal(await run('add', 'week', '--briefing', '--prompt', 'Sum up the week', '--at', 'weekly fri 16:00', '--title', 'The week'), 0, out.join('\n'));
  assert.equal(await run('edit', 'week', '--at', 'weekly mon 08:00', '--missed', 'skip'), 0, out.join('\n'));
  assert.deepEqual([jobs()[0]!.title, jobs()[0]!.at, jobs()[0]!.missed], ['The week', 'weekly mon 08:00', 'skip']);
  assert.equal(await run('copy', 'week', 'week-two'), 0);
  assert.equal(jobs()[1]!.paused, true);
  assert.equal(await run('undo', 'week'), 0);
  assert.equal(jobs().find((j) => j.id === 'week')!.at, 'weekly fri 16:00');
  assert.equal(await run('pause', 'week', 'week-two', '--until', '2027-01-05'), 0, out.join('\n'));
  assert.ok(jobs().every((j) => j.paused && j.until === '2027-01-05'));
  assert.equal(await run('template', 'use', EASY.name), 0, out.join('\n'));
  assert.equal(jobs().at(-1)!.made!.name, EASY.name);
});
