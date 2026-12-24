import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { storageCommand } from '../src/core/storage/cli.ts';
import { CATEGORIES, DEFAULTS, PROVIDERS, readPlan, validate } from '../src/core/storage/plan.ts';

const run = (args: string[], root: string): { code: number; text: string } => { const l: string[] = []; const code = storageCommand(['plan', ...args], (t) => l.push(t), root); return { code, text: l.join('\n') }; };

test('shared timesheets on local-only SQLite are rejected with the reason, and the same choice is fine for one person', () => {
  const choices = { ...DEFAULTS.team, timesheets: 'sqlite' as const };
  const bad = validate(choices, 'team');
  assert.equal(bad.length, 1);
  assert.match(bad[0]!.message, /Timesheets is written by several people at once, and SQLite cannot take concurrent writers/);
  assert.deepEqual(validate({ ...DEFAULTS.solo }, 'solo'), []);
});

test('both defaults validate, and every category has exactly one provider in each', () => {
  for (const mode of ['solo', 'team'] as const) {
    assert.deepEqual(validate(DEFAULTS[mode], mode), []);
    for (const c of CATEGORIES) assert.equal(typeof DEFAULTS[mode][c.id], 'string', `${mode}/${c.id}`);
  }
});

test('a provider a category cannot use, an unknown one and a missing one are each named', () => {
  assert.match(validate({ ...DEFAULTS.solo, workflows: 'sqlite' }, 'solo')[0]!.message, /Workflow definitions cannot be kept in SQLite/);
  assert.match(validate({ ...DEFAULTS.solo, audit: 'nope' as never }, 'solo')[0]!.message, /not a provider/);
  const { audit: _a, ...missing } = DEFAULTS.solo;
  assert.match(validate(missing, 'solo')[0]!.message, /Audit records: no provider chosen/);
  assert.ok(Object.keys(PROVIDERS).length >= 5);
});

test('the plan is saved only with --yes, refused when invalid, and shown again on a later run', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-sp-'));
  assert.match(run(['default', 'team'], root).text, /Nothing saved/);
  assert.equal(readPlan(root), undefined);
  assert.equal(run(['default', 'team', '--yes'], root).code, 0);
  assert.equal(readPlan(root)?.mode, 'team');

  const refused = run(['set', 'timesheets=sqlite'], root);
  assert.equal(refused.code, 1);
  assert.match(refused.text, /NOT VALID: Timesheets is written by several people/);
  assert.equal(readPlan(root)?.choices.timesheets, 'postgres', 'the refused change was not written');

  assert.equal(run(['set', 'knowledge=drive', '--yes'], root).code, 0);
  const shown = run(['show'], root).text;
  assert.match(shown, /Company knowledge\s+Google Drive/);
  assert.match(shown, /team sharing one installation/);
  assert.match(readFileSync(join(root, '.onecrew', 'storage-plan.json'), 'utf8'), /"knowledge": "drive"/);
});

test('a bad pair or provider is a usage error, and a chosen provider without an adapter is said so', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-sp-'));
  assert.equal(run(['set', 'nothing=files'], root).code, 2);
  assert.equal(run(['set', 'knowledge=floppy'], root).code, 2);
  assert.match(run(['default', 'solo'], root).text, /not read or written by this program yet: .*GitHub/);
});

test('changing a saved plan lists what moves', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-sp-'));
  run(['default', 'solo', '--yes'], root);
  const t = run(['default', 'team'], root).text;
  assert.match(t, /Changes from the saved plan/);
  assert.match(t, /Timesheets: SQLite -> PostgreSQL/);
  assert.match(t, /Nothing saved/);
});
