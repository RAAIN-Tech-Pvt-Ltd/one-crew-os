/** The QA page: choosing, starting and watching runs, and answering drafts and findings, over the web app's own API (#403). */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { propose } from '../src/core/qa/plan.ts';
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
  assert.ok(all.findings[0]!.needsApproval && /would file in acme\/shop/.test(all.findings[0]!.wouldWrite[0]!));
  assert.equal((await p.act('qa-accept', { id: d.id, cases: ['second'] })).status, 200);
  assert.deepEqual(['first', 'second'].map((x) => existsSync(join(s.root, 'qa', 'cases', `${x}.yaml`))), [false, true]);
  assert.match((await p.act('qa-reject', { id: 'D-99' })).error!, /D-99/);
});
