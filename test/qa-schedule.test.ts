/** QA runs nobody watches: on a schedule, in the background, no more at once than allowed, and told about at the end (#402). */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { listBackground } from '../src/core/background.ts';
import { qaCommand } from '../src/core/qa/cli.ts';
import { runCases } from '../src/core/qa/run.ts';
import { QaRuns } from '../src/core/qa/runs.ts';
import { inboxEntries } from '../src/core/roles/service.ts';
import { scheduleCommand } from '../src/core/schedule/cli.ts';
import { commandFor, validate } from '../src/core/schedule/schedule.ts';
import { history, readSchedule, tick } from '../src/core/schedule/run.ts';
import { qaWorkspace, standIn, type Hands } from './fixtures/qa.ts';
import { qaWebApp } from './fixtures/qa-web-app/app.ts';

const app = await qaWebApp();
after(() => app.close());
const CASE = 'name: The cart answers\ntarget: api\nsteps:\n  - Ask for the cart\nexpect:\n  - It answers\ntags: [smoke]\n';
const ask = async (h: Hands): Promise<void> => { await h.call('request', { path: '/api/cart' }); await h.call('step_done', { step: 1, worked: true, saw: 'an answer' }); await h.call('judge', { expectation: 1, met: true, saw: 'ok', shown: '200 OK' }); };
const onecrew = [process.execPath, resolve('bin/onecrew.js')];

/** A workspace whose case has its script, so a run in another process needs no model. */
async function saved(cases: Record<string, string> = { cart: CASE }) {
  const s = qaWorkspace({ url: app.url }, cases);
  const { cases: all } = await runCases(s.deps(standIn(ask)), 'all', s.cases);
  assert.ok(all.every((c) => c.state === 'passed'), JSON.stringify(all.map((c) => c.reason)));
  process.env.ONECREW_HOME = s.home;
  return s;
}

test('a scheduled job runs its cases at its time, records the result, and tells it where a person said', async () => {
  const s = await saved(), said: string[] = [], day = (h: number): number => new Date(2026, 11, 24, h, 5).getTime();
  writeFileSync(join(s.root, '.onecrew', 'delivery.json'), JSON.stringify({ version: 1, targets: [{ name: 'log', kind: 'file', path: 'told.txt' }], rules: [{ target: 'log', source: 'qa' }] }));
  const io = { out: (t: string) => said.push(t), onecrew, home: s.home, now: () => day(1) };
  assert.equal(await scheduleCommand(['add', 'qa', '--cases', 'tag:smoke', '--at', 'daily 02:00'], s.root, io), 0, said.join('\n'));
  assert.match(said.join('\n'), /Added qa: the QA cases tag:smoke, daily 02:00/);
  const at = (h: number) => tick({ root: s.root, onecrew, store: null, home: s.home, now: () => day(h) });
  assert.deepEqual((await at(1)).ran, [], 'not before its time');
  const { ran } = await at(2);
  assert.deepEqual(ran.map((r) => [r.job, r.outcome]), [['qa', 'passed']], ran[0]?.tail.join('\n'));
  assert.deepEqual((await at(3)).ran, [], 'and once');
  assert.equal(history(s.root, 5, s.home).at(-1)!.outcome, 'passed');
  const [run] = new QaRuns(s.root, s.home).list();
  assert.deepEqual([run!.trigger, run!.what, run!.cases[0]!.how], ['schedule', 'tag:smoke', 'script']);
  assert.deepEqual(inboxEntries({ root: s.root, home: s.home }).map((i) => i.title), ['QA run: tag:smoke']);
  assert.equal(readFileSync(join(s.root, 'told.txt'), 'utf8').match(/QA run tag:smoke: 1 passed, 0 failed/g)?.length, 1, 'said once');

  assert.deepEqual(commandFor({ id: 'f', check: 'qa', fixes: true, at: 'hourly' }), { onecrew: ['qa', 'verify', '--post'] });
  for (const bad of [{}, { cases: 'tag:smoke', fixes: true }, { cases: '--post' }, { cases: 'a; rm -rf /' }]) assert.equal(validate({ version: 1, jobs: [{ id: 'x', check: 'qa', at: 'hourly', ...bad }] }).ok, false, JSON.stringify(bad));
  assert.equal(readSchedule(s.root).jobs.length, 1);
});

test('a third run waits while two are running', async () => {
  const s = await saved({ a: CASE, b: CASE, c: CASE });
  let at = 0, most = 0;
  const gates: (() => void)[] = [], started: string[] = [];
  const slow = (id: string) => standIn(async (h) => { started.push(id); most = Math.max(most, ++at); await new Promise<void>((r) => gates.push(r)); at--; await ask(h); });
  const go = (id: string) => runCases(s.deps(slow(id), { fresh: true }), id, s.cases.filter((c) => c.id === id));
  const until = async (ok: () => boolean): Promise<void> => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(ok()); };
  const runs = [go('a'), go('b')];
  await until(() => started.length === 2);
  runs.push(go('c'));
  await new Promise((r) => setTimeout(r, 1200));
  assert.deepEqual([started.length, new QaRuns(s.root, s.home).list().find((r) => r.what === 'c')!.cases[0]!.state], [2, 'waiting']);
  gates.shift()!();
  await until(() => started.length === 3);
  for (const g of gates) g();
  assert.deepEqual((await Promise.all(runs)).map((r) => r.cases[0]!.state), ['passed', 'passed', 'passed']);
  assert.equal(most, 2);
});

test('a run in the background goes on by itself, is listed, and leaves its result in the Inbox', async () => {
  const s = await saved(), said: string[] = [], runs = new QaRuns(s.root, s.home);
  assert.equal(await qaCommand(['run', 'cart', '--background'], s.root, { out: (t) => said.push(t), home: s.home, env: { ...process.env, ONECREW_HOME: s.home } }), 0, said.join('\n'));
  const id = /^(Q-\w+) runs in the background/.exec(said[0]!)![1]!;
  for (let i = 0; i < 100 && runs.get(id).state === 'running'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(runs.get(id).cases[0]!.state, 'passed', runs.get(id).cases[0]!.reason);
  for (let i = 0; i < 50 && !inboxEntries({ root: s.root, home: s.home }).length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(inboxEntries({ root: s.root, home: s.home }).map((i) => i.title), ['QA run: cart']);
  const live = { ...runs.get(id), state: 'running' as const };
  assert.deepEqual(listBackground([], [], {}, [live]).map((e) => [e.id, e.kind, e.stop]), [[`qa:${id}`, 'qa', `onecrew qa stop ${id}`]]);
  said.length = 0;
  assert.equal(await qaCommand(['run', 'nothing', '--background'], s.root, { out: (t) => said.push(t), home: s.home, env: { ...process.env, ONECREW_HOME: s.home } }), 2);
  assert.match(said.join(), /no case is 'nothing'/);
});
