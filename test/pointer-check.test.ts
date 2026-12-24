// A pointer file for another agent may name the rule files, never repeat them.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runChecks } from '../src/core/standards/checks.ts';
import { installStandards } from '../src/core/standards/install.ts';
import { defaultOptions } from '../src/core/standards/options.ts';

const make = (agents: ('claude' | 'gemini' | 'codex')[]) => {
  const root = mkdtempSync(join(tmpdir(), 'crew-pointers-'));
  const o = { ...defaultOptions('demo'), agents };
  installStandards(root, o, { actions: {} });
  return { root, o };
};
const check = async (root: string, o: ReturnType<typeof make>['o']) => {
  const report = await runChecks(root, o, { tier: 'fast', only: ['agents.pointers'], files: ['AGENTS.md'] });
  return report.results.find((r) => r.id === 'agents.pointers')!;
};

for (const [agent, file] of [['claude', 'CLAUDE.md'], ['codex', 'AGENTS.md'], ['gemini', 'GEMINI.md']] as const) {
  test(`${agent} gets its instruction file`, () => {
    assert.ok(existsSync(join(make([agent]).root, file)));
  });
}

test('the generated pointers pass, copied rule text fails, and so does a path to a file that is gone', async () => {
  const { root, o } = make(['claude', 'gemini', 'codex']);
  assert.deepEqual((await check(root, o)).details, []);
  const rule = readFileSync(join(root, '.claude/rules/code-quality.md'), 'utf8').split('\n').find((l) => l.startsWith('- ') && l.length > 60)!;
  const was = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  appendFileSync(join(root, 'AGENTS.md'), `\n${rule}\n`);
  const copied = await check(root, o);
  assert.equal(copied.status, 'fail');
  assert.match(copied.details.join('\n'), /AGENTS\.md: repeats a line of \.claude\/rules\/code-quality\.md/);
  writeFileSync(join(root, 'AGENTS.md'), `${was}\nMy own note about this project.\n`);
  assert.equal((await check(root, o)).status, 'pass', 'your own words are not rule text');
  unlinkSync(join(root, '.claude/rules/code-quality.md'));
  assert.match((await check(root, o)).details.join('\n'), /points at \.claude\/rules\/code-quality\.md, which does not exist/);
});
