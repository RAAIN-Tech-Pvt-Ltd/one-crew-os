// A companion folder is found by name, wherever a repository keeps it: plain at the root, or grouped under apps/.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { guessCompanion, nearbyCompanions } from '../src/core/workspace.ts';

const root = () => mkdtempSync(join(tmpdir(), 'crew-companion-'));

test('a plain in-repo folder is still found', () => {
  const r = root();
  mkdirSync(join(r, 'visuals'));
  const g = guessCompanion(r, 'visuals');
  assert.equal(g.path, join(r, 'visuals'));
  assert.match(g.how, /folder visuals\/ in this repository/);
});

test('a companion grouped under apps/ is found the same way', () => {
  const r = root();
  mkdirSync(join(r, 'apps', 'website'), { recursive: true });
  const g = guessCompanion(r, 'website');
  assert.equal(g.path, join(r, 'apps', 'website'));
  assert.match(g.how, /folder apps\/website\/ in this repository/);
});

test('a plain root folder wins over one also grouped under apps/', () => {
  const r = root();
  mkdirSync(join(r, 'visuals'));
  mkdirSync(join(r, 'apps', 'visuals'), { recursive: true });
  const g = guessCompanion(r, 'visuals');
  assert.equal(g.path, join(r, 'visuals'));
});

test('neither location: not found', () => {
  const g = guessCompanion(root(), 'business');
  assert.equal(g.path, null);
});

test('a companion kept in a group of projects, or named after the repository, is found wherever it is', () => {
  const r = root();
  mkdirSync(join(r, 'studio', 'acme-visuals'), { recursive: true });
  mkdirSync(join(r, 'docs', 'web', `${basename(r)}-website`), { recursive: true });
  assert.equal(guessCompanion(r, 'visuals').path, join(r, 'studio', 'acme-visuals'));
  assert.equal(guessCompanion(r, 'website').path, join(r, 'docs', 'web', `${basename(r)}-website`));
});

test('a source folder that only happens to share a name is not a companion', () => {
  const r = root();
  mkdirSync(join(r, 'src', 'core', 'business'), { recursive: true });
  mkdirSync(join(r, 'public', 'assets'), { recursive: true });
  assert.equal(guessCompanion(r, 'business').path, null);
  assert.equal(guessCompanion(r, 'visuals').path, null);
});

test('a folder beside the repository under another prefix is offered, never taken unasked', () => {
  const at = root();
  const repo = join(at, 'shop');
  mkdirSync(repo);
  mkdirSync(join(at, 'acme-internal'));
  assert.equal(guessCompanion(repo, 'business').path, null);
  assert.deepEqual(nearbyCompanions(repo, 'business'), [join(at, 'acme-internal')]);
});
