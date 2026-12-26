/** A failure is one finding however often it is seen, becomes an issue on a person's word, and is checked again after a fix (#401). */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { qaCommand } from '../src/core/qa/cli.ts';
import { runCases } from '../src/core/qa/run.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';
import { answerItem, inboxEntries, setConnection } from '../src/core/roles/service.ts';
import { RoleStore } from '../src/core/roles/store.ts';
import { qaWorkspace, standIn } from './fixtures/qa.ts';
import { qaWebApp } from './fixtures/qa-web-app/app.ts';

const CASE = 'name: The cart total is lower\ntarget: api\nsteps:\n  - Ask for the cart\nexpect:\n  - The coupon counts\ntags: [smoke]\n';
const REPO = 'acme/shop';
function github() {
  const calls: { method: string; path: string; body?: { title?: string; body?: string } }[] = [];
  const api: GitHubApi = { call: (method, path, body) => { calls.push({ method, path, ...(body ? { body: body as { title: string } } : {}) }); return path.startsWith('search/') ? { items: [] } : path.endsWith('/issues') ? { number: 7, state: 'open', html_url: `https://github.com/${REPO}/issues/7` } : { state: 'open', number: 7 }; } };
  return { calls, api };
}

test('one finding for the same failure, one issue on approval, and the case again after the fix', async (t) => {
  const app = await qaWebApp();
  t.after(() => app.close());
  const s = qaWorkspace({ url: app.url }, { cart: CASE }), git = (...a: string[]): string => execFileSync('git', a, { cwd: s.root, encoding: 'utf8' }).trim(), where = { root: s.root, home: s.home };
  const commit = (message: string): void => { git('add', '-A'); git('-c', 'user.name=T', '-c', 'user.email=t@acme.dev', 'commit', '-q', '--allow-empty', '-m', message); };
  git('init', '-q');
  git('remote', 'add', 'origin', `https://github.com/${REPO}.git`);
  commit('chore: start');
  let good = false;
  const agent = standIn(async (h) => { await h.call('request', { path: '/api/cart' }); await h.call('step_done', { step: 1, worked: true, saw: 'an answer' }); await h.call('judge', good ? { expectation: 1, met: true, saw: 'ok', shown: '200 OK' } : { expectation: 1, met: false, saw: 'the total `is` $20 for @everyone' }); });
  const run = () => runCases(s.deps(agent, { repo: REPO }), 'cart', s.cases), findings = () => new RoleStore(s.root, s.home).findings();

  assert.match((await run()).cases[0]!.notes.join(), /F-0001, seen 1 time; its issue waits for your approval in the Inbox \(I-0001\)/);
  assert.match((await run()).cases[0]!.notes.join(), /F-0001, seen 2 times/);
  assert.deepEqual(findings().map((f) => [f.id, f.seen, f.kind, f.severity]), [['F-0001', 2, 'expectation 1', 'high']]);

  // Nothing is filed before a person approves it, and then with its steps and its evidence.
  const gh = github(), [item] = inboxEntries(where);
  assert.match(item!.wouldWrite.join('\n'), /would file a bug in acme\/shop/);
  setConnection(s.root, 'github-issue', true);
  await answerItem(where, item!.id, 'approve', { api: gh.api });
  const filed = gh.calls.find((c) => c.method === 'POST')!.body!;
  assert.match(filed.title!, /^The cart total is lower: not as expected: The coupon counts$/);
  for (const has of [/1\. Ask for the cart/, /- The coupon counts/, /`the total 'is' \$20 for @everyone`/, /onecrew qa show Q-\w+ cart/, /https:\/\/github\.com\/acme\/shop\/blob\/[0-9a-f]{40}\/qa\/cases\/cart\.yaml/, /- \[ \] `onecrew qa run cart` passes/]) assert.match(filed.body!, has);

  // A commit that names the issue brings its case back, and the result goes there.
  const qa = async (...args: string[]): Promise<{ code: number; text: string }> => { const said: string[] = [], code = await qaCommand(args, s.root, { out: (l) => said.push(l), home: s.home, env: process.env, agent, api: gh.api }); return { code, text: said.join('\n') }; };
  const comments = () => gh.calls.filter((c) => c.path === `repos/${REPO}/issues/7/comments`).map((c) => c.body!.body!);
  assert.match((await qa('verify')).text, /No new commit refers to an issue/);
  writeFileSync(join(s.root, 'fix.txt'), 'x');
  commit('fix: the coupon counts\n\nRefs: #7');
  assert.equal((await qa('verify', '--since', 'HEAD~1', '--post')).code, 1);
  assert.match(comments()[0]!, /outcome=failed -->\nIt is not fixed by/);
  assert.equal(findings()[0]!.status, 'done', 'the answer is on the issue, so the Inbox does not ask about it again');
  good = true;
  const quiet = await qa('verify', '--since', 'HEAD~1');
  assert.deepEqual([quiet.code, comments().length], [0, 1], 'nothing is said without --post');
  const after = await qa('verify', '--since', 'HEAD~1', '--post');
  assert.match(after.text, /#7: \w{9} fix: the coupon counts \(cart\)[\s\S]*said on #7/);
  assert.match(comments()[1]!, /outcome=passed -->\nThe test case passes after \w{9}\.[\s\S]*1\. Ask for the cart: done[\s\S]*onecrew qa show Q-/);
  assert.match((await qa('verify', '--post')).text, /No new commit/, 'each commit is checked once');
});

test('a case that passes again leaves the Inbox, and a failure that comes back returns', async (t) => {
  const app = await qaWebApp();
  t.after(() => app.close());
  const s = qaWorkspace({ url: app.url }, { cart: CASE });
  let good = false;
  const agent = standIn(async (h) => { await h.call('request', { path: '/api/cart' }); await h.call('step_done', { step: 1, worked: good, saw: 'an answer' }); await h.call('judge', { expectation: 1, met: true, saw: 'ok' }); });
  const run = () => runCases(s.deps(agent), 'cart', s.cases), open = () => inboxEntries({ root: s.root, home: s.home }).map((i) => [i.id, i.kind]);
  await run();
  assert.deepEqual(open(), [['I-0001', 'notify']], 'without a GitHub remote it is only told');
  good = true;
  await run();
  assert.deepEqual(open(), []);
  good = false;
  await run();
  assert.equal(open().length, 1);
  assert.match(new RoleStore(s.root, s.home).findings()[0]!.history.map((h) => h.change).join(), /found,passed again in Q-\w+,came back after it was gone/);
});
