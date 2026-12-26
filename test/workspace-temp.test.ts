import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { findWorkspaceRoot } from '../src/core/workspace.ts';

test('a folder with no project of its own never makes the temporary folder a workspace', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-lost-'));
  writeFileSync(join(dir, 'notes.txt'), 'x');
  try {
    assert.notEqual(findWorkspaceRoot(dir)?.toLowerCase(), resolve(tmpdir()).toLowerCase());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a new folder beside other projects does not belong to the folder that holds them', () => {
  const code = mkdtempSync(join(tmpdir(), 'crew-code-'));
  try {
    for (const d of ['shop/src', 'new']) mkdirSync(join(code, d), { recursive: true });
    writeFileSync(join(code, 'shop', 'package.json'), '{"name":"shop","scripts":{"dev":"node -e 0"}}');
    assert.equal(findWorkspaceRoot(join(code, 'new')), null, 'setup then takes the folder it runs in');
    assert.equal(findWorkspaceRoot(join(code, 'shop', 'src')), join(code, 'shop'), 'a folder inside a project belongs to it');
    assert.equal(findWorkspaceRoot(code), code, 'the folder that holds them can still be a workspace of its own');
  } finally { rmSync(code, { recursive: true, force: true }); }
});
