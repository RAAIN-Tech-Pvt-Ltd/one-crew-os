/** The kind of a request (#374): the person's word first, then the work, then the words of the request, and a small model only when asked for. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyPrompt, decideKind, kindByRules, kindOf, KINDS, readClassified, SURE, type TaskKind } from '../src/core/routing/kinds.ts';

/** Requests as people type them. A wrong guess is fixed by adding the request here and then changing the rule. */
const REQUESTS: [string, TaskKind][] = [
  ['Plan the move from REST to gRPC', 'plan'],
  ['Design a queue that survives a restart', 'plan'],
  ['write a plan for splitting the billing service', 'plan'],
  ['can you outline how we would add offline mode', 'plan'],
  ['Think through the edge cases of two people editing one invoice', 'plan'],
  ['/plan add teams', 'plan'],
  ['Add a dark theme', 'implement'],
  ['please add a search box to the header', 'implement'],
  ['Implement pagination on GET /orders', 'implement'],
  ['build the settings page', 'implement'],
  ['Replace moment with date-fns in src/time.ts', 'implement'],
  ['let\'s wire the export button to the API', 'implement'],
  ['Create an endpoint that returns the current user', 'implement'],
  ['Refactor src/orders.ts into smaller functions', 'refactor'],
  ['extract the retry logic into a helper', 'refactor'],
  ['clean up the auth module', 'refactor'],
  ['simplify this function', 'refactor'],
  ['Write tests for the invoice totals', 'test'],
  ['add unit tests to cover the empty cart', 'test'],
  ['Add missing cases in test/cart.test.ts', 'test'],
  ['test the login flow with a wrong password', 'test'],
  ['improve the coverage of src/parse.ts', 'test'],
  ['Fix the crash when the cart is empty', 'fix'],
  ['debug why the worker stops after an hour', 'fix'],
  ['The build fails with TS2322 in api.ts', 'fix'],
  ['login is broken on Safari', 'fix'],
  ['make the tests pass', 'fix'],
  ['TypeError: cannot read properties of undefined\n    at pay (src/pay.ts:12:4)\nhere is the stack trace', 'fix'],
  ['Review my uncommitted changes', 'review'],
  ['/code-review', 'review'],
  ['look over the diff on this branch', 'review'],
  ['audit the permission checks', 'review'],
  ['check this pull request for mistakes', 'review'],
  ['Update the README with the new flags', 'docs'],
  ['write a guide for new contributors', 'docs'],
  ['document the config file', 'docs'],
  ['Add a section on backups to docs/ops.md', 'docs'],
  ['add docstrings to src/util.py', 'docs'],
  ['Research which job queue fits us', 'research'],
  ['compare SQLite and Postgres for this', 'research'],
  ['investigate how other tools store sessions', 'research'],
  ['look into the cost of moving to arm', 'research'],
  ['What does the retry helper do?', 'chat'],
  ['why is the cache keyed by user?', 'chat'],
  ['explain the build pipeline', 'chat'],
  ['is there a way to run one test?', 'chat'],
  ['write a LinkedIn post about the new export', 'content'],
  ['draft a tweet for the launch', 'content'],
  ['fix the typo in the header', 'trivial'],
  ['rename userId to accountId', 'trivial'],
  ['bump the version to 2.1', 'trivial'],
  ['remove the unused imports', 'trivial'],
];

test('the words of a request name its kind, for every request on the list', () => {
  assert.ok(REQUESTS.length >= 40);
  const wrong = REQUESTS.flatMap(([request, want]) => { const got = kindByRules(request)?.kind; return got === want ? [] : [`${request} -> ${got}, not ${want}`]; });
  assert.deepEqual(wrong, []);
  for (const kind of Object.keys(KINDS)) assert.ok(REQUESTS.some(([, k]) => k === kind), `${kind} has a request on the list`);
  for (const [request] of REQUESTS) assert.ok(kindOf(request).confidence >= SURE, request);
});

test('what the person said wins over the work, the words and the model', async () => {
  const never = async (): Promise<never> => { throw new Error('no model may be asked'); };
  const d = await decideKind('Fix the crash in docs/a.md', { said: 'review', stage: 'plan', labels: ['bug'], role: { name: 'writer', kind: 'docs' } }, never);
  assert.deepEqual(d, { kind: 'review', source: 'person', confidence: 1, why: 'you said so' });
  assert.throws(() => kindOf('x', { said: 'deploy' }), /not a kind of work/);
});

test('the work item, the stage and the role say it before the words do', () => {
  assert.equal(kindOf('Add a button', { stage: 'review' }).kind, 'review');
  assert.equal(kindOf('Add a button', { role: { name: 'writer', kind: 'docs' } }).why, 'the writer role does this');
  assert.deepEqual([['bug'], ['documentation'], ['priority: high', 'type: refactor']].map((labels) => kindOf('Something', { labels }).kind), ['fix', 'docs', 'refactor']);
  assert.equal(kindOf('Add a button', { labels: ['good first issue'] }).source, 'rules', 'a label that says nothing about the work is passed over');
});

test('nothing said is implement, and not sure', () => {
  const d = kindOf('the header, blue');
  assert.equal(d.kind, 'implement');
  assert.equal(d.source, 'default');
  assert.ok(d.confidence < SURE);
  assert.equal(kindOf('/unknown-skill now').source, 'default');
});

test('the small model answers only what the words did not, and a bad answer is no answer', async () => {
  let asked = 0;
  const says = (kind: string, confidence: number) => async () => { asked++; return { kind, confidence }; };
  assert.equal((await decideKind('Plan the move', {}, says('docs', 1))).kind, 'plan');
  assert.equal(asked, 0);
  assert.deepEqual(await decideKind('the header, blue', {}, says('refactor', 0.8)), { kind: 'refactor', source: 'model', confidence: 0.8, why: 'a small model read the request' });
  assert.equal((await decideKind('the header, blue', {}, says('cooking', 0.8))).source, 'default');
  assert.equal((await decideKind('the header, blue', {}, says('docs', 7))).source, 'default');
  assert.equal((await decideKind('the header, blue', {}, async () => { throw new Error('offline'); })).source, 'default');
});

test('what the small model reads stays under 1,000 tokens, and its answer is read strictly', () => {
  assert.ok(classifyPrompt('x'.repeat(50_000)).length < 4_000);
  assert.deepEqual(readClassified('Sure: {"kind":"docs","confidence":0.7}'), { kind: 'docs', confidence: 0.7 });
  for (const bad of ['docs', '{"kind":"nope","confidence":1}', '{"kind":"docs"}', '{broken}']) assert.equal(readClassified(bad), null);
});
