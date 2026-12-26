// A file is found by its own name in every check, however odd the name: git prints some of them quoted and escaped.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileMenu } from '../src/core/agentpane/files.ts';
import { gitFacts } from '../src/core/agentops/runner.ts';
import { createTag, stash } from '../src/core/git/git.ts';
import { changedFiles, touchedPaths } from '../src/core/standards/checks.ts';
import { defaultOptions } from '../src/core/standards/options.ts';
import { runChecks } from '../src/core/standards/checks.ts';
import { repoFacts } from '../src/core/work/brief.ts';

const NAMES = ['say "hi".txt', 'tab\there.txt', ' leading and trailing ', 'कुञ्जी.txt', '-dash.txt', 'back\\slash.txt', 'two\nlines.txt'];

test('a file with quotes, tabs, line breaks or spaces round its name is seen and scanned like any other', { skip: process.platform === 'win32' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'names-')), git = (...a: string[]) => execFileSync('git', ['-C', root, ...a], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    git('init', '-qb', 'main'); git('config', 'user.email', 'a@b.test'); git('config', 'user.name', 'A');
    writeFileSync(join(root, 'README.md'), 'x\n'); git('add', '-A'); git('commit', '-qm', 'feat: start');
    for (const n of NAMES) writeFileSync(join(root, n), 'nothing secret\n');
    assert.deepEqual(changedFiles(root, 'working', 'main').sort(), [...NAMES].sort());
    assert.deepEqual(repoFacts(root).dirty.sort(), [...NAMES].sort());
    assert.ok(fileMenu(root, '@कु').length === 1, 'a name in any script can be handed to an agent');
    writeFileSync(join(root, 'README.md'), 'changed\n');
    assert.deepEqual((await gitFacts(root)).changedFiles.sort(), ['README.md', ...NAMES].sort(), 'the first name keeps its first letters');
    git('checkout', '--', 'README.md');
    git('add', '-A');
    assert.deepEqual(changedFiles(root, 'staged', 'main').sort(), [...NAMES].sort());
    assert.deepEqual(touchedPaths(root, 'main').sort(), [...NAMES].sort());
    const o = { ...defaultOptions('shop'), packs: [] };
    const scan = async (): Promise<string | undefined> => (await runChecks(root, o, { tier: 'fast', staged: true })).results.find((r) => r.id === 'secrets.scan')?.status;
    const clean = await scan();
    writeFileSync(join(root, 'say "hi".txt'), `key = "${'AK'}${'IAQ3EGRIZT7XKLMNQR'}"\n`); git('add', '-A');
    assert.notEqual(await scan(), clean, 'a key in a file with quotes in its name is found');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('bringing back changes when none are put aside says so, and a tag is never read as an option', () => {
  const root = mkdtempSync(join(tmpdir(), 'names-'));
  try {
    mkdirSync(join(root, 'a')); execFileSync('git', ['-C', root, 'init', '-q']);
    assert.match(stash(root, 'list'), /nothing is put aside/);
    assert.throws(() => stash(root, 'pop'), /nothing is put aside, so there is nothing to bring back/);
    assert.throws(() => createTag(root, '-d', ''), /not a usable tag name/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
