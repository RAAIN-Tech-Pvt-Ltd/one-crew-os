/** Setup asks for a preset for every assistant chosen, not only for Claude Code (#375). */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dataHome } from '../src/core/paths.ts';
import { ACCOUNT_AGENTS } from '../src/core/agents/providers.ts';
import { personalPolicy } from '../src/core/routing/policy.ts';
import { runSetup } from '../src/core/setup.ts';

async function setup(answers: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'presets-'));
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'presets-home-'));
  const asked: string[] = [], said: string[] = [];
  try {
    await runSetup({
      say: (t) => said.push(t), ask: async (q, key) => { asked.push(key); said.push(q); return answers[key] ?? ''; }, ollama: async () => null,
      ensure: async (tool) => join(root, `stand-in-${tool.command}`), spawnInteractive: async () => 0, signedIn: () => true,
    }, { cwd: root, yes: true, preset: { standards: 'skip' } });
    return { asked, text: said.join('\n'), policy: personalPolicy(join(dataHome(), 'agentops')) };
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
}
const n = (id: string): string => String(ACCOUNT_AGENTS.findIndex((a) => a.id === id) + 1);

test('each signed-in assistant is asked for its own preset, and the lists hold them in the order chosen', async () => {
  const all = ACCOUNT_AGENTS.map((a) => a.id as string);
  const r = await setup({ 'agent-provider': all.map(n).join(','), 'models-claude': '1', 'models-codex': '3', 'models-gemini': '4' });
  assert.deepEqual(r.asked.filter((k) => k.startsWith('models-')).sort(), all.map((a) => `models-${a}`).sort());
  assert.match(r.text, /Should OpenAI Codex.* favour quality or cost\?/);
  assert.deepEqual([...r.policy.plan!].sort(), ['claude:heavy:high', 'codex:standard:high'], 'the one left automatic is on no list');
  assert.match(r.text, /quality or cost  Claude Code: balanced/);
});

test('Codex alone gets defaults too, and an answer left out sets nothing', async () => {
  assert.deepEqual((await setup({ 'agent-provider': n('codex'), 'models-codex': '2' })).policy.implement, ['codex:heavy:medium']);
  assert.deepEqual((await setup({ 'agent-provider': n('codex') })).policy, {});
});
