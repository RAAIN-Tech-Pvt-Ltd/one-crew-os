// A template of an env file may be read and edited; the filled-in file may not, in any folder.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isProtectedBy } from '../src/core/standards/checks.ts';
import { DEFAULT_PROTECTED } from '../src/core/standards/options.ts';

const guarded = (file: string): boolean => DEFAULT_PROTECTED.some((p) => isProtectedBy(p.glob, file));

test('env files are protected in every folder and their templates are not', () => {
  for (const f of ['.env', '.env.release', '.env.local', 'apps/web/.env', 'a/b/.env.production', '.env.example.local']) assert.equal(guarded(f), true, f);
  for (const f of ['.env.example', '.env.release.example', 'apps/web/.env.example', '.env.sample', 'src/env.ts']) assert.equal(guarded(f), false, f);
});

test('a repository that names a template as protected keeps it protected', () => {
  assert.equal(isProtectedBy('.env.example', '.env.example'), true);
  assert.equal(isProtectedBy('**/*.example', '.env.example'), true);
});
