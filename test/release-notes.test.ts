// A release moves the version in every place it is kept, writes its notes from the change records and the imported
// public pull requests, and the public release page reads them back with the commands that install that version.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { bump, contributions, firstNotes, isFirst, notes, parseChange, sectionOf, versionEdits, withRelease } from '../scripts/release/prepare.mjs';
import { releaseBody, stage } from '../scripts/release/publish-release.mjs';

const ROOT = join(import.meta.dirname, '..');

test('the next version follows the part asked for', () => {
  assert.equal(bump('0.1.0', 'patch'), '0.1.1');
  assert.equal(bump('0.1.4', 'minor'), '0.2.0');
  assert.equal(bump('0.9.1', 'major'), '1.0.0');
  assert.equal(bump('0.1.0', '2.3.4'), '2.3.4');
  assert.throws(() => bump('0.1.0', 'next'), /patch, minor, major/);
});

test('every place that holds the version moves together, and a mismatch stops it', () => {
  const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
  const current = JSON.parse(read('package.json')).version as string;
  const edits = versionEdits(read, current, '9.8.7');
  assert.deepEqual(edits.map(([f]) => f), ['package.json', 'package-lock.json', 'src/core/daemon/supervisor.ts']);
  const lock = JSON.parse(edits[1]![2]);
  assert.equal(lock.version, '9.8.7');
  assert.equal(lock.packages[''].version, '9.8.7');
  assert.equal(JSON.parse(edits[0]![2]).version, '9.8.7');
  assert.match(edits[2]![2], /export const VERSION = '9\.8\.7'/);
  assert.throws(() => versionEdits(read, '0.0.9', '9.8.7'), /does not hold version 0\.0\.9/);
});

test('a record whose Release word is not one of ours stops the release instead of being left out', () => {
  for (const word of ['feature', 'fix', 'added, docs']) assert.throws(() => parseChange(`# 2026-12-06: A new tab\n\n- **Release:** ${word}\n`), /'A new tab' says Release: .*Use one of: breaking, security, added/);
});

test('change records become grouped notes; "none" and the template stay out; contributors are credited', () => {
  const rec = (title: string, release: string) => `# 2026-12-06: ${title}\n\n- **Type:** fix\n- **Release:** ${release}\n`;
  const changes = [rec('A new tab', 'added'), rec('A crash on start', 'fixed'), rec('Old flags removed', 'breaking'), rec('Internal tidy', 'none'), rec('Template', 'added | changed | fixed | security | breaking | none')]
    .map(parseChange).filter((c) => c !== null);
  assert.deepEqual(changes.map((c) => c.title), ['A new tab', 'A crash on start', 'Old flags removed']);
  const log = 'Ann\x1fImport public pull request #12\n\nPublic-PR: 12\x1eBob\x1fsome commit\x1eCi\x1fImport\n\nPublic-PR: #14 by Dee\x1e';
  const prs = contributions(log);
  assert.deepEqual(prs, [{ pr: 12, by: 'Ann' }, { pr: 14, by: 'Dee' }]);
  const section = notes('0.2.0', '2026-12-06', changes, prs, 'o/r');
  assert.ok(section.indexOf('### Breaking changes') < section.indexOf('### Added') && section.indexOf('### Added') < section.indexOf('### Fixed'));
  assert.match(section, /^## v0\.2\.0 \(2026-12-06\)/);
  assert.match(section, /- \[#12\]\(https:\/\/github\.com\/o\/r\/pull\/12\) by Ann/);
  assert.doesNotMatch(section, /Internal tidy|Template/);
});

test('the changelog keeps releases newest first, refuses one twice, and the release page reads its section back', () => {
  const first = withRelease('', notes('0.1.0', '2026-12-01', [{ title: 'First', kind: 'added' }], [], 'o/r'), '0.1.0');
  const second = withRelease(first, notes('0.2.0', '2026-12-06', [{ title: 'Second', kind: 'fixed' }], [], 'o/r'), '0.2.0');
  assert.ok(second.startsWith('# Changelog'));
  assert.ok(second.indexOf('## v0.2.0') < second.indexOf('## v0.1.0'));
  assert.throws(() => withRelease(second, '## v0.2.0 (x)\n', '0.2.0'), /already has v0\.2\.0/);
  assert.equal(sectionOf(second, '0.2.0'), '### Fixed\n\n- Second');
  assert.equal(sectionOf(second, '0.1.0'), '### Added\n\n- First');
  assert.equal(sectionOf(second, '0.3.0'), null);
  const body = releaseBody(sectionOf(second, '0.2.0')!, '0.2.0', 'o/r');
  assert.match(body, /raw\.githubusercontent\.com\/o\/r\/v0\.2\.0\/install\.sh \| ONECREW_VERSION=0\.2\.0 sh/);
  assert.match(body, /\$env:ONECREW_VERSION = '0\.2\.0'; irm https:\/\/raw\.githubusercontent\.com\/o\/r\/v0\.2\.0\/install\.ps1 \| iex/);
  assert.match(body, /SHA256SUMS/);
});

test('the first release says what the product does, and the ones after it say what changed', () => {
  const head = '# Changelog\n\nThere is no release yet.\n';
  assert.equal(isFirst(head), true);
  const section = firstNotes('1.0.0', '2027-01-01', [['Setup', 'the guided setup']]);
  assert.match(section, /The first public version[\s\S]*- \*\*Setup:\*\* the guided setup/);
  const written = withRelease(head, section, '1.0.0');
  assert.doesNotMatch(written, /There is no release yet/);
  assert.equal(isFirst(written), false);
  assert.match(sectionOf(written, '1.0.0')!, /What it does/);
});

test('the release page says which files bring their own Node.js and which need one', () => {
  const body = releaseBody('notes', '0.2.0', 'o/r');
  assert.match(body, /`onecrewos-cli` downloads and Debian packages each hold the official Node\.js program as a separate file/);
  assert.match(body, /`onecrew-cli\.tgz`[^.]* holds none and needs Node\.js 24/);
});

test('a version below 1.0.0 is published as a pre-release', () => {
  assert.equal(stage('0.1.0'), '--prerelease');
  assert.equal(stage('1.0.0'), '--latest');
});
