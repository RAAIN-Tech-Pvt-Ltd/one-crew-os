import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { askAgents } from '../src/core/setup.ts';
import { checkDiscovery } from '../src/core/standards/discovery.ts';
import { installStandards } from '../src/core/standards/install.ts';
import { defaultOptions } from '../src/core/standards/options.ts';

test('one provider gets only its own instruction file, and only it is checked', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-agents-'));
  installStandards(root, { ...defaultOptions('demo'), agents: ['claude'] }, { actions: {} });
  assert.ok(existsSync(join(root, 'CLAUDE.md')));
  assert.ok(!existsSync(join(root, 'AGENTS.md')) && !existsSync(join(root, 'GEMINI.md')));
  assert.deepEqual(checkDiscovery(root, ['claude']).map((c) => [c.agent, c.ok]), [['Claude Code', true]]);
});

test('setup keeps a one-provider answer, and says what naming more than one can trip', async () => {
  const said: string[] = [];
  const answers = ['claude', 'nope', 'codex'];
  const ask = async () => answers.shift()!;
  assert.deepEqual(await askAgents(ask, (t) => said.push(t), undefined), ['claude']);
  assert.deepEqual(await askAgents(ask, (t) => said.push(t), undefined), ['codex']);
  assert.match(said.join('\n'),/its own checks may reject the others/);
});
