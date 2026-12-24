// One registry: every agent of the two former lists is in it, with the same details.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACCOUNT_IDS, AGENTS } from '../src/core/agents/list.ts';
import { ACCOUNT_AGENTS } from '../src/core/agents/providers.ts';
import { allTools } from '../src/core/agents/tools.ts';

test('every agent is in the one registry, once, in the order the screens show', () => {
  const ids = ['codex', 'claude', 'opencode', 'copilot', 'gemini', 'qwen', 'cline', 'aider', 'goose', 'agy', 'grok'];
  assert.deepEqual(AGENTS.map((a) => a.id), ids);
  assert.deepEqual(allTools('no-such-home').map((t) => t.id), ids);
  assert.ok(allTools('no-such-home').every((t) => !('account' in t)), 'account details stay out of the tool view');
});

test('account details derive from the registry and keep their names, sign-in and instruction files', () => {
  assert.deepEqual(
    ACCOUNT_AGENTS.map((p) => [p.id, p.name, p.command, p.signIn.join(' '), p.keyEnv.join(' '), p.instructions, p.aliases.join(' ')]),
    [
      ['claude', 'Claude Code', 'claude', '', 'ANTHROPIC_API_KEY', 'CLAUDE.md', 'anthropic claude-code'],
      ['gemini', 'Gemini CLI', 'gemini', '', 'GEMINI_API_KEY GOOGLE_API_KEY', 'GEMINI.md', 'google gemini-cli'],
      ['codex', 'OpenAI Codex (ChatGPT)', 'codex', 'login', 'OPENAI_API_KEY', 'AGENTS.md', 'openai chatgpt gpt'],
    ],
  );
});

test('every id that accounts and routing know is a registry entry', () => {
  for (const id of [...ACCOUNT_IDS, ...ACCOUNT_AGENTS.map((p) => p.id)]) assert.ok(AGENTS.some((a) => a.id === id), id);
  assert.ok(ACCOUNT_AGENTS.every((p) => (ACCOUNT_IDS as readonly string[]).includes(p.id)));
});
