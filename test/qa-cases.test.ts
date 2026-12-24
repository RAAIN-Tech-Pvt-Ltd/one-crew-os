/** Test cases as files: what is one, what is refused, and that writing one reads back the same (#394). */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CASE_SCHEMA, caseText, parseCase, pick, readCases, saveCase, type Case } from '../src/core/qa/cases.ts';
import { qaCommand } from '../src/core/qa/cli.ts';

const GOOD = `name: Sign in with a wrong password shows an error
target: web            # web | android | ios | api
start: /login
needs: [web, api]
data: users
steps:
  - Type the test user's email and a wrong password
  - "Press: Sign in"
expect:
  - An error says the password is wrong
checks:
  - text: The password is wrong
  - url: /login
tags: [auth, smoke]
source: issue 123
`;
const parsed = (text: string): Case => { const r = parseCase('wrong-password', text); assert.ok('case' in r, JSON.stringify(r)); return r.case; };
const errors = (text: string): string => { const r = parseCase('wrong-password', text); assert.ok('errors' in r); return r.errors.join('\n'); };

test('a case is read, and written back it reads the same', () => {
  const c = parsed(GOOD);
  assert.deepEqual([c.target, c.start, c.needs, c.steps, c.checks, c.tags, c.source], ['web', '/login', ['web', 'api'], ["Type the test user's email and a wrong password", 'Press: Sign in'], [{ kind: 'text', value: 'The password is wrong' }, { kind: 'url', value: '/login' }], ['auth', 'smoke'], 'issue 123']);
  assert.deepEqual(parsed(caseText(c)), c);
  const odd: Case = { ...c, name: '"Yes" # not a comment', steps: ['- a dash', 'yes', '12', 'a: b', "it's", '[x]', 'back\\slash "q"'], tags: ['a, b'] };
  assert.deepEqual(parsed(caseText(odd)), odd);
});

test('a case without steps or without expectations is refused', () => {
  assert.match(errors(GOOD.replace(/steps:\n(  - .*\n)+/, 'steps:\n')), /'steps' has no steps/);
  assert.match(errors(GOOD.replace(/expect:\n(  - .*\n)+/, '')), /'expect' has no expectations/);
  assert.match(errors(GOOD.replace(/expect:\n(  - .*\n)+/, 'expect: ["", " "]\n')), /'expect' has no expectations/);
});

test('a mistake is named with its line or its field, and nothing is guessed', () => {
  assert.match(errors(GOOD + 'stpes:\n  - x\n'), /unknown field 'stpes'/);
  assert.match(errors(GOOD + 'name: again\n'), /line \d+: 'name' is given twice/);
  assert.match(errors(GOOD.replace('target: web ', 'target: windows ')), /'target' must be one of web, android, ios, api/);
  assert.match(errors(GOOD.replace('/login\nneeds', 'https://acme.dev\nneeds')), /'start' must be a path/);
  assert.match(errors(GOOD.replace('- url: /login', '- colour: red')), /cannot read 'colour: red'/);
  assert.match(errors('name: x\n  nested: y\n'), /line 2/);
  assert.match(errors('name: |\n  many lines\n'), /one line/);
});

test('the cases of a repository are listed, a wrong file is named, and a file is never written over', async () => {
  const root = mkdtempSync(join(tmpdir(), 'qa-cases-'));
  mkdirSync(join(root, 'qa', 'cases'), { recursive: true });
  writeFileSync(join(root, 'qa', 'cases', 'wrong-password.yaml'), GOOD);
  writeFileSync(join(root, 'qa', 'cases', 'broken.yaml'), 'name: x\n');
  const { cases, wrong } = readCases(root);
  assert.deepEqual([cases.map((c) => c.id), wrong.map((w) => w.file)], [['wrong-password'], ['qa/cases/broken.yaml']]);
  assert.throws(() => saveCase(root, cases[0]!), /is there already/);
  assert.equal(pick(cases, 'tag:smoke').length, 1);
  assert.equal(pick(cases, 'issue:123').length, 1);
  assert.throws(() => pick(cases, 'tag:none'), /no case is 'tag:none'/);
  const said: string[] = [];
  assert.equal(await qaCommand(['cases'], root, { out: (t) => said.push(t) }), 1, 'a wrong file is a failure');
  assert.match(said.join('\n'), /! qa\/cases\/broken\.yaml[\s\S]*wrong-password {2}Sign in/);
});

test('the schema an editor uses names every field a case has', () => {
  const c = { ...parsed(GOOD), project: 'web', driver: 'vision' as const };
  const fields = caseText(c).split('\n').flatMap((l) => /^(\w+):/.exec(l)?.[1] ?? []);
  assert.deepEqual(fields.sort(), Object.keys(CASE_SCHEMA.properties).sort());
});
