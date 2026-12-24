import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checksCommand } from '../src/core/standards/background.ts';
import { describeResults, listChecks, runCatalog, select } from '../src/core/standards/catalog.ts';
import type { Runner } from '../src/core/testing/tests.ts';

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'onecrew-catalog-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

const project = () => tree({
  'package.json': JSON.stringify({ scripts: { test: 'node --test', 'test:e2e': 'playwright test', lint: 'eslint .', typecheck: 'tsc', build: 'tsc -p .', 'db:migrate': 'prisma migrate deploy', deploy: 'sh ship.sh', dev: 'vite', site: 'npm run site:build && npm run site:serve' } }),
  'tools/seed.sh': '#!/bin/sh\necho seeding\n',
  'bin/launch': '#!/bin/sh\necho launching\n',
});

test('a fixture project lists every defined check with its category, and invents none', () => {
  const items = listChecks(project());
  const by = (id: string) => items.find((i) => i.id === id);
  assert.equal(by('repo/test')?.category, 'tests');
  assert.equal(by('repo/test:e2e')?.category, 'e2e');
  assert.equal(by('repo/lint')?.category, 'lints');
  assert.equal(by('repo/typecheck')?.category, 'lints');
  assert.equal(by('repo/build')?.category, 'scripts');
  assert.equal(by('repo/db:migrate')?.category, 'migrations');
  assert.equal(by('repo/db:migrate')?.destructive, true);
  assert.equal(by('repo/deploy')?.destructive, true, 'a deploy changes things outside the project');
  assert.equal(by('repo/dev'), undefined, 'a server is not a check');
  assert.equal(by('repo/site'), undefined, 'a script that ends by serving is not a check');
  assert.ok(!items.some((i) => i.id.startsWith('repo/bin/')), 'a launcher is not a check');
  assert.ok(items.some((i) => i.category === 'tools'), 'a script under tools/ is a tool');
  assert.ok(!items.some((i) => i.category === 'governance'), 'no standards kit, no governance check');
  assert.deepEqual(listChecks(tree({ 'README.md': 'nothing' })), [], 'a folder that defines nothing lists nothing');
  assert.deepEqual(listChecks(project(), { category: 'lints' }).map((i) => i.id), ['repo/lint', 'repo/typecheck']);
  assert.equal(listChecks(project(), { project: 'nope' }).length, 0);
  assert.equal(listChecks(project(), { governance: 'onecrew standards check' }).at(-1)?.category, 'governance');
});

test('a custom run runs only the checks it names, in the order named', async () => {
  const items = listChecks(project());
  const ran: string[] = [];
  const runner: Runner = async (command) => { ran.push(command); return { exitCode: 0, output: '', ms: 5 }; };
  const results = await runCatalog(select(items, ['lint', 'repo/typecheck']), { runner });
  assert.deepEqual(ran, ['npm run lint', 'npm run typecheck']);
  assert.deepEqual(results.map((r) => [r.id, r.status]), [['repo/lint', 'pass'], ['repo/typecheck', 'pass']]);
  assert.throws(() => select(items, ['nothing-like-this']), /no check named 'nothing-like-this'/);
});

test('a check that did not run is reported as skipped, never as passed', async () => {
  const items = listChecks(project());
  const ran: string[] = [];
  const runner: Runner = async (command) => { ran.push(command); return { exitCode: command === 'npm run lint' ? 1 : 0, output: 'boom\nline 2', ms: 5 }; };
  const results = await runCatalog(select(items, ['lint', 'db:migrate', 'typecheck']), { runner });
  assert.deepEqual(ran, ['npm run lint', 'npm run typecheck'], 'the migration did not run without --yes');
  const skipped = results.find((r) => r.id === 'repo/db:migrate');
  assert.equal(skipped?.status, 'skipped');
  assert.match(skipped?.why ?? '', /--yes/);
  assert.equal(results.find((r) => r.id === 'repo/lint')?.status, 'fail');
  assert.match(describeResults(results).at(-1) ?? '', /1 passed, 1 failed, 1 skipped \(skipped checks did not run and are not passes\)/);
  ran.length = 0;
  const yes = await runCatalog(select(items, ['db:migrate']), { runner, yes: true });
  assert.equal(yes[0]?.status, 'pass');
  assert.deepEqual(ran, ['npm run db:migrate']);
  ran.length = 0;
  const dry = await runCatalog(items, { runner, dry: true });
  assert.deepEqual(ran, [], 'a dry run executes nothing');
  assert.ok(dry.every((r) => r.status === 'skipped'));
});

test('checks list and checks run --dry-run print what exists and what would run, and run nothing', async () => {
  const root = project();
  const said: string[] = [];
  const out = (t: string) => said.push(t);
  assert.equal(await checksCommand(root, null, ['list'], 'entry.js', out), 0);
  const listed = said.join('\n');
  assert.match(listed, /tests\n\s+repo\/test\s+npm run test\n/);
  assert.match(listed, /migrations\n\s+repo\/db:migrate.*needs --yes/);
  said.length = 0;
  assert.equal(await checksCommand(root, null, ['run', '--only', 'lint,db:migrate', '--dry-run'], 'entry.js', out), 0);
  assert.match(said.join('\n'), /would run\s+repo\/lint\s+npm run lint/);
  assert.match(said.join('\n'), /would run\s+repo\/db:migrate.*needs --yes/);
  said.length = 0;
  assert.equal(await checksCommand(root, null, ['run', '--only', 'nope'], 'entry.js', out), 2);
  assert.match(said.join('\n'), /no check named 'nope'/);
  said.length = 0;
  assert.equal(await checksCommand(root, null, ['list', '--category', 'bogus'], 'entry.js', out), 2);
});
