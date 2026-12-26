/** A passed run is kept as a script, repeated without a model, and changed only by a person. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { Agent } from '../src/core/qa/agent.ts';
import { runCases } from '../src/core/qa/run.ts';
import { readScript, statements } from '../src/core/qa/script.ts';
import { commandIn } from '../src/core/qa/mobile.ts';
import { answerItem, inboxEntries } from '../src/core/roles/service.ts';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { codeAt } from '../src/core/qa/accounts.ts';
import { ACCOUNTS, noWeb, qaWorkspace, SIGN_IN, signIn, standIn, type Hands } from './fixtures/qa.ts';
import { PHONE_CASE, qaPhone, signInOnPhone } from './fixtures/qa-phone/index.ts';
import { qaWebApp } from './fixtures/qa-web-app/app.ts';

const nobody: Agent = () => { throw new Error('a model was asked'); };
const SCRIPT = 'qa/scripts/coupon.playwright.ts';

test('the second run asks no model, and the saved file is a Playwright test of its own', { skip: noWeb }, async (t) => {
  const app = await qaWebApp();
  t.after(() => app.close());
  const s = qaWorkspace({ url: app.url, accounts: ACCOUNTS }, { coupon: SIGN_IN() });
  const first = (await runCases(s.deps(standIn(signIn)), 'coupon', s.cases)).cases[0]!;
  assert.equal(first.state, 'passed', first.reason);
  assert.match(first.notes.join(' '), /saved as qa\/scripts\/coupon\.playwright\.ts/);
  const text = readFileSync(join(s.root, SCRIPT), 'utf8');
  assert.doesNotMatch(text, /hunter2|tester@acme\.dev/, 'the test account is in it by name only');
  assert.match(text, /process\.env\.USER_PASSWORD!/);

  const again = (await runCases(s.deps(nobody), 'coupon', s.cases)).cases[0]!;
  assert.deepEqual([again.state, again.how, again.notes], ['passed', 'script', []], again.reason);
  assert.ok(again.evidence.some((e) => e.kind === 'video') && again.evidence.filter((e) => e.kind === 'screenshot').length === 2, 'with the same evidence');
  assert.equal(again.checks.length, 2);

  // The team's own runner takes it as it is.
  const tools = process.env.ONECREW_QA_TOOLS ?? process.cwd();
  symlinkSync(join(tools, 'node_modules'), join(s.root, 'node_modules'));
  writeFileSync(join(s.root, 'qa', 'here.config.ts'), `import c from './playwright.config.ts';\nexport default { ...c, use: { launchOptions: { executablePath: ${JSON.stringify(process.env.ONECREW_BROWSER)}, args: ['--no-sandbox'] } } };\n`);
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const { stdout: said } = await promisify(execFile)(process.execPath, [join(tools, 'node_modules', '@playwright', 'test', 'cli.js'), 'test', '-c', 'qa/here.config.ts', 'coupon'], { cwd: s.root, encoding: 'utf8', env: { ...env, USER_EMAIL: 'tester@acme.dev', USER_PASSWORD: 'hunter2-of-the-test' } });
  assert.match(said, /1 passed/);
});

test('a renamed button is found by an agent, and the changed script waits for a person', { skip: noWeb }, async (t) => {
  const app = await qaWebApp(), renamed = await qaWebApp({ button: 'Log in' }), broken = await qaWebApp({ broken: true });
  t.after(() => { app.close(); renamed.close(); broken.close(); });
  const s = qaWorkspace({ url: app.url, accounts: ACCOUNTS }, { coupon: SIGN_IN() }), on = (url: string, agent: Agent) => { const d = s.deps(agent); d.settings.projects.web!.url = url; return d; };
  await runCases(on(app.url, standIn(signIn)), 'coupon', s.cases);
  const before = readFileSync(join(s.root, SCRIPT), 'utf8');

  let told = '';
  const finish = async (h: Hands): Promise<void> => {
    told = await h.call('case');
    await h.call('browser_click', { element: 'Log in', target: await h.ref(/button "Log in"/) });
    await h.call('step_done', { step: 1, worked: true, saw: 'The cart' });
    await h.call('browser_type', { element: 'Coupon', target: await h.ref(/textbox "Coupon"/), text: 'SAVE5' });
    await h.call('browser_click', { element: 'Apply', target: await h.ref(/button "Apply"/) });
    await h.call('step_done', { step: 2, worked: true, saw: 'Total: $15' });
    assert.match(await h.call('judge', { expectation: 1, met: true, saw: '$15', shown: 'Total: $999' }), /does not show "Total: \$999"/, 'words that are not there prove nothing');
    await h.call('judge', { expectation: 1, met: true, saw: '$15', shown: 'Total: $15' });
  };
  const r = (await runCases(on(renamed.url, standIn(finish)), 'coupon', s.cases)).cases[0]!;
  assert.deepEqual([r.state, r.how], ['passed', 'agent'], r.reason);
  assert.match(told, /1\. .*part of it is done/);
  assert.match(r.notes.join(' '), /its script stopped at step 1.*waits for you in the Inbox \(I-0001\)/);
  assert.equal(readFileSync(join(s.root, SCRIPT), 'utf8'), before, 'nothing is changed without a person');
  const [item] = inboxEntries({ root: s.root, home: s.home });
  assert.match(item!.title, /The screens of coupon changed/);
  assert.match(item!.wouldWrite.join('\n'), /Writes qa\/scripts\/coupon\.playwright\.ts[\s\S]*Log in/);
  await answerItem({ root: s.root, home: s.home }, item!.id, 'approve');
  assert.match(readFileSync(join(s.root, SCRIPT), 'utf8'), /Log in/);
  assert.equal((await runCases(on(renamed.url, nobody), 'coupon', s.cases)).cases[0]!.state, 'passed');

  // A real failure stays one, and a script never hides it.
  writeFileSync(join(s.root, SCRIPT), before);
  const bad = (await runCases(on(broken.url, nobody), 'coupon', s.cases)).cases[0]!;
  assert.deepEqual([bad.state, bad.how], ['failed', 'script']);
  assert.match(bad.reason!, /Total: \$15/);
  assert.equal(readFileSync(join(s.root, SCRIPT), 'utf8'), before);
});

test('a phone case and an API case are repeated too, and one nobody can prove is not saved', { skip: process.platform === 'win32' }, async (t) => {
  const p = qaPhone('android', { cases: { coupon: PHONE_CASE('android') } });
  await runCases(p.deps(standIn(signInOnPhone), { env: p.env }), 'coupon', p.cases);
  const flow = readFileSync(join(p.root, 'qa/scripts/coupon.android.yaml'), 'utf8');
  assert.match(flow, /^appId: dev\.acme\.shop\n---\n# Start\n- launchApp:\n {4}clearState: true\n# 1\. Sign in with the test user\n- tapOn:/m);
  assert.doesNotMatch(flow, /hunter2/);
  const again = (await runCases(p.deps(nobody, { env: p.env }), 'coupon', p.cases)).cases[0]!;
  assert.deepEqual([again.state, again.how], ['passed', 'script'], `${again.reason} ${again.notes.join()}`);
  assert.equal((await runCases(p.deps(standIn(signInOnPhone), { env: p.env, fresh: true }), 'coupon', p.cases)).cases[0]!.how, 'agent');

  const app = await qaWebApp();
  t.after(() => app.close());
  const API = 'name: The cart is there\ntarget: api\nsteps:\n  - Ask for the cart\nexpect:\n  - It answers\n';
  const s = qaWorkspace({ url: app.url }, { cart: API, vague: API });
  const work = (shown?: string) => standIn(async (h) => { const a = await h.call('request', { path: '/api/cart' }); await h.call('step_done', { step: 1, worked: true, saw: a }); await h.call('judge', { expectation: 1, met: true, saw: 'ok', ...(shown ? { shown } : {}) }); });
  await runCases(s.deps(work('200 OK')), 'cart', [s.cases[0]!]);
  const api = (await runCases(s.deps(nobody), 'cart', [s.cases[0]!])).cases[0]!;
  assert.deepEqual([api.state, api.how], ['passed', 'script'], `${api.reason} ${api.notes.join()}`);
  const vague = (await runCases(s.deps(work()), 'vague', [s.cases[1]!])).cases[0]!;
  assert.match(vague.notes.join(), /not saved as a script: no words on the screen show "It answers"/);
  assert.ok(!existsSync(join(s.root, 'qa/scripts/vague.playwright.ts')));

  // A case that changed is no longer proven by its script, and a script cannot say more than onecrew itself does.
  assert.deepEqual(readScript(s.root, { ...s.cases[0]!, steps: ['Ask for something else'] }), { why: 'the case changed since its script was saved' });
  assert.deepEqual(statements(['await a();', '  .b();', 'await c();'], false), ['await a();\n  .b();', 'await c();']);
  assert.throws(() => commandIn('- runScript:\n    file: ../x.js'), /cannot repeat/);
});

test('a page that asks for an authenticator code gets the one of that moment, by an agent and by the saved script', { skip: noWeb }, async (t) => {
  const setup = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', given: string[] = [];
  const app = createServer((req, res) => {
    const code = new URL(req.url!, 'http://x').searchParams.get('code'), fits = [0, -30_000].some((ago) => code === codeAt(setup, Date.now() + ago));
    if (code) given.push(code);
    res.writeHead(200, { 'content-type': 'text/html' }).end(code ? `<title>Shop</title><h1>${fits ? 'Welcome back' : 'Wrong code'}</h1>` : '<title>Shop</title><form><label>Code <input name="code"></label><button>Check</button></form>');
  });
  await new Promise<void>((ok) => app.listen(0, '127.0.0.1', ok));
  t.after(() => { app.closeAllConnections(); app.close(); });
  const s = qaWorkspace({ url: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, accounts: { user: { authenticator: 'QA_SETUP' } } }, { code: 'name: The code opens the shop\ntarget: web\nstart: /\nsteps:\n  - Give the code\nexpect:\n  - The person is welcomed\n' });
  const env = { QA_SETUP: setup }, with2 = (a: Agent) => { const d = s.deps(a); return { ...d, env: { ...d.env, ...env } }; };
  const first = (await runCases(with2(standIn(async (h) => {
    assert.match(await h.call('case'), /USER_AUTHENTICATOR.*gives the code the authenticator app shows/);
    assert.doesNotMatch(await h.call('browser_type', { element: 'Code', target: await h.ref(/textbox "Code"/), text: 'USER_AUTHENTICATOR' }), /\d{6}/);
    await h.call('browser_click', { element: 'Check', target: await h.ref(/button "Check"/) });
    await h.call('step_done', { step: 1, worked: /Welcome/.test(await h.call('browser_snapshot')), saw: 'A welcome' });
    await h.call('judge', { expectation: 1, met: true, saw: 'A welcome', shown: 'Welcome back' });
  })), 'code', s.cases)).cases[0]!;
  assert.equal(first.state, 'passed', first.reason);
  const text = readFileSync(join(s.root, 'qa/scripts/code.playwright.ts'), 'utf8');
  assert.match(text, /process\.env\.USER_AUTHENTICATOR!/);
  assert.doesNotMatch(text, new RegExp(`${given[0]}|GEZD`));
  const again = (await runCases(with2(nobody), 'code', s.cases)).cases[0]!;
  assert.deepEqual([again.state, again.how, given.length], ['passed', 'script', 2], again.reason);
});
