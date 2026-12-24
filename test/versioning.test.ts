// The advice a person gets before a number is published.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { calendarVersion, isBehind, recommendScheme, versionNotes } from '../src/core/release/versioning.ts';

test('a first release is told what its number promises', () => {
  assert.match(versionNotes('0.1.0', null, 'semver')[0]!, /pre-release/);
  assert.match(versionNotes('1.0.0', null, 'semver')[0]!, /says it is stable/);
});

test('an ordinary next number says nothing; going to 1.0, skipping and mixing schemes are said', () => {
  assert.deepEqual(versionNotes('1.2.4', '1.2.3', 'semver'), []);
  assert.match(versionNotes('1.0.0', '0.4.0', 'semver')[0]!, /first stable/);
  assert.match(versionNotes('1.5.0', '1.2.3', 'semver')[0]!, /skips/);
  assert.match(versionNotes('2026.12.0', '1.2.3', 'semver')[0]!, /date/);
  assert.match(versionNotes('1.2.4', null, 'calver')[0]!, /YEAR.MONTH/);
});

test('a number never goes backwards, and date versions count within a month', () => {
  assert.equal(isBehind('1.2.3', '1.2.3'), true);
  assert.equal(isBehind('1.10.0', '1.9.0'), false);
  const december = new Date(2026, 11, 13);
  assert.equal(calendarVersion(null, december), '2026.12.0');
  assert.equal(calendarVersion('2026.12.0', december), '2026.12.1');
  assert.equal(calendarVersion('2026.11.4', december), '2026.12.0');
});

test('the scheme suggested follows what the folder is', () => {
  const at = (pkg: object) => { const d = mkdtempSync(join(tmpdir(), 'crew-ver-')); writeFileSync(join(d, 'package.json'), JSON.stringify(pkg)); return recommendScheme(d).scheme; };
  assert.equal(at({ bin: { x: 'x.js' } }), 'semver');
  assert.equal(at({ private: true, scripts: { start: 'node server.js' } }), 'calver');
});
