import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isBareHome, whereLines, whereTo } from '../src/core/open-where.ts';

test('onecrew with no workspace here opens any folder the person names', () => {
  const at = mkdtempSync(join(tmpdir(), 'crew-where-'));
  try {
    assert.deepEqual(whereTo('2', ['/a', '/b'], at), { open: '/b' });
    assert.deepEqual(whereTo(`"${at}"`, [], homedir()), { open: at });
    assert.deepEqual(whereTo('.', [], at), { open: at });
    assert.deepEqual(whereTo('~', [], '/', at), { open: at });
    assert.deepEqual(whereTo('s', [], at), { setup: true });
    assert.deepEqual(whereTo('', ['/a'], at), { leave: true }, 'Enter sets nothing up');
    assert.ok('problem' in whereTo('3', ['/a'], at));
    assert.equal(isBareHome(at, at), true);
    assert.equal(isBareHome(join(at, 'project'), at), false);
    const said = whereLines(at, ['/a'], 'https://crew.example.com').join('\n');
    assert.match(said, /1\) \/a[\s\S]*https:\/\/crew\.example\.com/);
  } finally { rmSync(at, { recursive: true, force: true }); }
});
