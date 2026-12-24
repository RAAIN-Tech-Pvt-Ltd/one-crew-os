import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { test } from 'node:test';
import { onecrewEntry } from '../src/core/entry.ts';

test('the entry to start onecrew again is the launcher, never the script that is running', () => {
  const entry = onecrewEntry();
  assert.equal(basename(entry), 'onecrew.js');
  assert.ok(existsSync(entry), `${entry} exists`);
  assert.notEqual(entry, process.argv[1], 'a test file or tool is not the launcher: starting it again is a fork bomb');
});
