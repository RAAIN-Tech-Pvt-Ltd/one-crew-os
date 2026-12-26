/** The QA page: choosing, starting and watching runs, and answering drafts and findings, over the web app's own API (#403). */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { propose } from '../src/core/qa/plan.ts';
import { keepRecord } from '../src/core/qa/pull.ts';
import { runCases } from '../src/core/qa/run.ts';
import type { QaRun } from '../src/core/qa/runs.ts';
import { readSchedule } from '../src/core/schedule/file.ts';
import { qaPageApi } from '../src/web/qa-page.ts';
import { WebHost } from '../src/web/server.ts';
import { ACCOUNTS, noWeb, qaWorkspace, SIGN_IN, signIn, standIn } from './fixtures/qa.ts';
import { qaWebApp } from './fixtures/qa-web-app/app.ts';

const app = await qaWebApp();
after(() => app.close());

async function page(s: ReturnType<typeof qaWorkspace>) {
  const env = { ...process.env, ONECREW_HOME: s.home, QA_EMAIL: 'tester@acme.dev', QA_PASSWORD: 'hunter2-of-the-test' }, api = qaPageApi({ root: s.root, home: s.home, env });
  const host = new WebHost(api), started = await host.start(), base = `http://127.0.0.1:${started.port}`;
  const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual' });
  await login.arrayBuffer();
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const get = async <T,>(path: string): Promise<T> => (await (await fetch(base + path, { headers: { cookie } })).json()) as T;
  const { csrf } = await get<{ csrf: string }>('/api/session');
  let n = 0;
  const act = async (name: string, body: object): Promise<{ status: number; error?: string; result?: { said: string; id?: string } }> => {
    const r = await fetch(`${base}/api/action/${name}`, { method: 'POST', headers: { cookie, origin: base, 'content-type': 'application/json', 'x-onecrew-csrf': csrf, 'idempotency-key': `${name}-key-number-${++n}` }, body: JSON.stringify(body) });
    return { status: r.status, ...(await r.json() as object) };
  };
  return { base, cookie, get, act, stop: () => host.stop() };
}

test('a run started on the page is watched live and lists its evidence when it is done', { skip: noWeb }, async (t) => {
  const s = qaWorkspace({ url: app.url, accounts: ACCOUNTS }, { coupon: SIGN_IN() });
  // Its script is there, so the run in its own process needs no model.
  await runCases(s.deps(standIn(signIn)), 'coupon', s.cases);
  const p = await page(s);
  t.after(p.stop);
  const { cases } = await p.get<{ cases: { id: string; script: boolean; last: { state: string } }[] }>('/api/qa');
  assert.deepEqual(cases.map((c) => [c.id, c.script, c.last.state]), [['coupon', true, 'passed']]);

  const start = await p.act('qa-start', { cases: ['coupon'] });
  assert.equal(start.status, 200, start.error);
  const id = start.result!.id!, one = () => p.get<{ run: QaRun; summary: string }>(`/api/qa-run?id=${id}`);
  assert.equal((await one()).run.state, 'running');
  const live = await fetch(`${p.base}/api/qa-live?run=${id}&case=coupon`, { headers: { cookie: p.cookie } }), seen = Buffer.from(await live.arrayBuffer());
  assert.ok(seen.includes(Buffer.from([0xff, 0xd8, 0xff])), 'its screen came while it ran');
  let r = await one();
  for (let i = 0; i < 50 && r.run.state === 'running'; i++) { await new Promise((ok) => setTimeout(ok, 100)); r = await one(); }
  assert.deepEqual([r.summary, r.run.cases[0]!.how], ['1 passed, 0 failed', 'script'], r.run.cases[0]!.reason);
  const kinds = r.run.cases[0]!.evidence.map((e) => e.kind);
  for (const k of ['screenshot', 'video', 'console', 'network', 'trace']) assert.ok(kinds.includes(k as 'video'), k);
  const video = r.run.cases[0]!.evidence.find((e) => e.kind === 'video')!;
  assert.equal((await fetch(`${p.base}/api/qa-file/${id}/${video.file}`, { headers: { cookie: p.cookie } })).status, 200);
});

test('pull requests are listed with their tests, and the flow, the automatic tests and the workflow are set on the page', async () => {
  const s = qaWorkspace({ url: app.url }, { coupon: SIGN_IN() }), sha = 'a'.repeat(40);
  execFileSync('git', ['init', '-q'], { cwd: s.root });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/shop.git'], { cwd: s.root });
  mkdirSync(join(s.root, '.onecrew'), { recursive: true });
  keepRecord(s.root, { number: 12, title: 'Coupon', url: 'https://github.com/acme/shop/pull/12', sha, outcome: 'failed', at: 1, said: '1 failed', run: 'Q-1' }, s.home);
  const pull = (number: number, from: string) => ({ number, title: `Change ${number}`, body: '', user: { login: 'asha' }, base: { ref: 'main' }, head: { ref: 'x', sha: number === 12 ? sha : 'b'.repeat(40), repo: { full_name: from } } });
  let down = false;
  const api = qaPageApi({ root: s.root, home: s.home, gh: async (_m, path) => { if (down) throw new Error('no network'); return path.includes('/labels') ? [{ name: 'rework' }] : [pull(12, 'acme/shop'), pull(13, 'stranger/shop')]; } });
  const read = async () => await api.endpoints['qa-pulls']!(new URLSearchParams()) as { auto: { at: string } | null; workflow: boolean; labels: string[]; problem?: string; flow: { failed?: object; rework: object }; pulls: { number: number; outcome?: string; stale?: boolean; fork: boolean }[] };
  const run = async (name: string, body: object) => (await api.actions[name]!.run(body as Record<string, unknown>)) as { said: string };
  let d = await read();
  assert.deepEqual([d.auto, d.workflow, d.labels, d.pulls.map((p) => [p.number, p.outcome, p.stale, p.fork])], [null, false, ['rework'], [[12, 'failed', false, false], [13, undefined, undefined, true]]]);
  await run('qa-auto', { on: true });
  await run('qa-flow', { part: 'failed', status: '', addLabels: ['rework'], review: true });
  await run('qa-flow', { part: 'rework', by: 'agent', ask: true, rounds: '3' });
  assert.match((await run('qa-ci', {})).said, /Wrote \.github\/workflows\/onecrew-qa\.yml.*ANTHROPIC_API_KEY/);
  d = await read();
  assert.deepEqual([d.auto?.at, d.workflow, d.flow], ['every 15m', true, { failed: { addLabels: ['rework'], review: 'request-changes' }, rework: { by: 'agent', ask: true, rounds: 3 } }]);
  await assert.rejects(run('qa-pull', { number: 13, fork: true }), /read the change first/);
  await assert.rejects(run('qa-pull', { number: '1; rm' }), /by its number/);
  await assert.rejects(run('qa-flow', { part: 'later' }), /not a part of the flow/);
  assert.equal(api.actions['schedule-install']!.confirm, true);
  down = true;
  d = await read();
  assert.match(d.problem!, /only what was tested here is listed/);
  assert.equal(d.pulls.length, 1);
});

test('only cases that exist are started or scheduled', async (t) => {
  const s = qaWorkspace({ url: app.url, accounts: ACCOUNTS }, { coupon: SIGN_IN() }), p = await page(s);
  t.after(p.stop);
  for (const cases of [[], ['none'], ['--headed'], 'coupon']) assert.match((await p.act('qa-start', { cases })).error!, /choose at least one case|no case is/);
  assert.equal((await p.act('qa-schedule', { cases: ['coupon'], at: 'daily 02:00' })).result!.said, 'Scheduled as qa, daily 02:00');
  assert.equal((await p.act('qa-schedule', { tag: 'smoke', at: 'weekdays 07:00' })).result!.said, 'Scheduled as qa-2, weekdays 07:00');
  assert.match((await p.act('qa-schedule', { cases: ['coupon'], at: 'sometimes' })).error!, /is not a schedule/);
  assert.match((await p.act('qa-schedule', { tag: 'smoke --post', at: 'hourly' })).error!, /needs "cases"/);
  assert.deepEqual(readSchedule(s.root).jobs.map((j) => [j.check, j.cases]), [['qa', 'coupon'], ['qa', 'tag:smoke']]);
  assert.equal((await fetch(`${p.base}/api/qa`)).status, 401);
});

test('drafts and findings are answered on the page as in the terminal', async (t) => {
  const s = qaWorkspace({ url: app.url }, { cart: 'name: The cart answers\ntarget: api\nsteps:\n  - Ask for the cart\nexpect:\n  - It answers\n' });
  await runCases(s.deps(standIn(async (h) => { await h.call('step_done', { step: 1, worked: false, saw: 'no answer' }); }), { repo: 'acme/shop' }), 'cart', s.cases);
  const draft = (id: string) => ({ ...s.cases[0]!, id, name: `The ${id}` });
  const d = propose(s.root, 'docs/a.md', [draft('first'), draft('second')], Date.now(), s.home), p = await page(s);
  t.after(p.stop);
  const all = await p.get<{ drafts: { id: string }[]; findings: { item: string; needsApproval: boolean; wouldWrite: string[] }[] }>('/api/qa');
  assert.equal(all.drafts[0]!.id, d.id);
  assert.ok(all.findings[0]!.needsApproval && /would file a bug in acme\/shop/.test(all.findings[0]!.wouldWrite[0]!));
  assert.equal((await p.act('qa-accept', { id: d.id, cases: ['second'] })).status, 200);
  assert.deepEqual(['first', 'second'].map((x) => existsSync(join(s.root, 'qa', 'cases', `${x}.yaml`))), [false, true]);
  assert.match((await p.act('qa-reject', { id: 'D-99' })).error!, /D-99/);
});
