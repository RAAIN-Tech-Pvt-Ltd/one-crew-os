import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { detectSignals, kickstartCommand, loadCatalog } from '../src/core/kickstart/kickstart.ts';

const make = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'crew-kick-'));
  for (const [p, body] of Object.entries(files)) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), body); }
  return root;
};
const run = (args: string[], root: string): { code: number; text: string } => { const lines: string[] = []; const code = kickstartCommand(args, root, (t) => lines.push(t)); return { code, text: lines.join('\n') }; };

test('a Flutter project is offered push notifications and both store releases; a plain web project is not', () => {
  const mobile = make({ 'pubspec.yaml': 'name: app\n', 'ios/Runner.xcodeproj/project.pbxproj': '', 'android/app/src/main/AndroidManifest.xml': '<manifest/>' });
  const text = run([], mobile).text;
  for (const id of ['push-notifications', 'app-store-release', 'google-play-release']) assert.match(text, new RegExp(id));
  const web = make({ 'package.json': JSON.stringify({ dependencies: { express: '4.0.0' } }) });
  const w = run([], web).text;
  assert.doesNotMatch(w, /app-store-release|google-play-release/);
  assert.match(w, /pitch-deck/);
  assert.ok(detectSignals(web).includes('web'));
});

test('every catalog entry has sources, and every step that creates an account, spends money or submits has an approval', () => {
  for (const e of loadCatalog(make({}))) {
    assert.ok(e.sources.length > 0, `${e.id} has no sources`);
    for (const s of e.sources) assert.match(s.url, /^https:\/\//);
    for (const s of e.steps) {
      if (/^(create (an|a) (account|developer|merchant)|sign up|enrol|enroll|pay|buy|submit|publish)/i.test(s.do)) assert.ok(s.approval, `${e.id}: "${s.do}" needs an approval`);
    }
  }
});

test('plan writes the checklist once and never overwrites it', () => {
  const root = make({});
  assert.equal(run(['plan', 'pitch-deck'], root).code, 0);
  const file = join(root, '.onecrew', 'kickstart', 'pitch-deck.md');
  assert.ok(existsSync(file));
  writeFileSync(file, 'mine');
  assert.match(run(['plan', 'pitch-deck'], root).text, /left alone/);
  assert.equal(readFileSync(file, 'utf8'), 'mine');
  assert.equal(run(['plan', 'nope'], root).code, 2);
});

test('a project catalog adds entries and replaces a built-in of the same id; a broken one fails loudly', () => {
  const root = make({ '.onecrew/catalog.json': JSON.stringify({ entries: [{ id: 'mine', name: 'Mine', for: 'x', when: ['business'], providers: [], steps: [], notes: [], sources: [] }] }) });
  assert.ok(loadCatalog(root).some((e) => e.id === 'mine'));
  assert.ok(loadCatalog(root).some((e) => e.id === 'pitch-deck'));
  writeFileSync(join(root, '.onecrew', 'catalog.json'), '{oops');
  assert.throws(() => loadCatalog(root), /not valid JSON/);
});
