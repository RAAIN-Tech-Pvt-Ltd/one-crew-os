import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
