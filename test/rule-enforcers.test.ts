import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runChecks } from '../src/core/standards/checks.ts';
import { defaultOptions, type StandardsOptions } from '../src/core/standards/options.ts';
import { allowChecks } from '../src/core/trust.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-enforcers-home-'));
const root = mkdtempSync(join(tmpdir(), 'crew-enforcers-'));
mkdirSync(join(root, '.claude', 'rules'), { recursive: true });
writeFileSync(join(root, '.claude', 'rules', 'own.md'), '# Own\n\nEnforced by: `tools.governance`, `docs.links`.\n');

const check = async (more: Partial<StandardsOptions>) => {
  const o = { ...defaultOptions('demo'), ...more };
  allowChecks(root, o);
  const r = await runChecks(root, o, { tier: 'full', files: ['.claude/rules/own.md'], only: ['rules.hygiene'] });
  return { ok: r.ok, said: r.results.flatMap((x) => x.details).join('\n') };
};

test('an enforcer nobody declared is reported, with how to declare it', async () => {
  const r = await check({});
  assert.equal(r.ok, false);
  assert.match(r.said, /'tools\.governance', which does not exist[\s\S]*standards set ruleEnforcers/);
});

test('a repository can name its own enforcers by id, family, step or command', async () => {
  assert.equal((await check({ ruleEnforcers: ['tools.governance'] })).ok, true);
  assert.equal((await check({ ruleEnforcers: ['tools.*'] })).ok, true);
  assert.equal((await check({ steps: { fast: [{ id: 'tools.governance', command: 'x' }], full: [], pr: [] } })).ok, true);
  assert.equal((await check({ ruleEnforcersCommand: 'node -e "console.log(\'tools.governance\')"' })).ok, true);
  assert.equal((await check({ ruleEnforcers: ['tools.other'] })).ok, false, 'a different id explains nothing');
  assert.match((await check({ ruleEnforcersCommand: 'node -e "process.exit(3)"' })).said, /ruleEnforcersCommand failed/);
});
