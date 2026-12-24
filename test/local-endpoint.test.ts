// A local session: only pairings each CLI documents are started, the environment is built for that child alone,
// and a small context window is named before the session starts.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentVerb } from '../src/core/agents/cli.ts';
import { knownContext, localPlan, LOCAL_SUPPORT } from '../src/core/agents/local-endpoint.ts';
import { isWindows } from './helpers.ts';

function fakeClis(which: string[]): { dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'crew-local-'));
  for (const cmd of which) {
    if (isWindows) writeFileSync(join(dir, `${cmd}.cmd`), `@echo off\r\necho ${cmd} 9.9.9-fake\r\n`);
    else writeFileSync(join(dir, cmd), `#!/bin/sh\necho "${cmd} 9.9.9-fake"\n`, { mode: 0o755 });
  }
  const before = process.env.PATH;
  process.env.PATH = `${dir}${isWindows ? ';' : ':'}${before ?? ''}`;
  return { dir, done: () => { process.env.PATH = before; rmSync(dir, { recursive: true, force: true }); } };
}

const live = { installed: true, local: { host: 'http://127.0.0.1:11434', models: [{ name: 'llama3.2:3b', parameterSize: '3B' }] } };

test('a documented pairing gets its arguments, and an undocumented one is refused with the reason', () => {
  const codex = localPlan('codex', 'llama3.2:3b', '127.0.0.1:11434');
  assert.ok(codex.ok);
  assert.deepEqual(codex.args, ['--oss', '--local-provider', 'ollama', '--model', 'llama3.2:3b']);
  assert.deepEqual(codex.env, { OLLAMA_HOST: '127.0.0.1:11434' }, 'the overlay is the child environment, not a saved setting');

  const other = localPlan('codex', 'llama3.2:3b', 'http://10.0.0.2:11434');
  assert.ok(other.ok);
  assert.deepEqual(other.args.slice(5), ['-c', 'model_providers.ollama.base_url="http://10.0.0.2:11434/v1"'], 'another host is named');

  const opencode = localPlan('opencode', 'qwen3:8b', '127.0.0.1:11434');
  assert.ok(opencode.ok);
  assert.deepEqual(opencode.args, ['--model', 'ollama/qwen3:8b']);

  for (const id of ['claude', 'gemini']) {
    const refused = localPlan(id, 'llama3.2:3b', '127.0.0.1:11434');
    assert.equal(refused.ok, false, `${id} cannot use the OpenAI-compatible endpoint`);
    if (!refused.ok) assert.match(refused.why, /speaks the (Anthropic|Gemini) API/);
    assert.equal('args' in LOCAL_SUPPORT[id]!, false);
  }
});

test('a model whose published window is below what the agent needs is warned about, and an unknown one is not judged', () => {
  const small = localPlan('codex', 'qwen2.5-coder:7b', '127.0.0.1:11434');
  assert.ok(small.ok);
  assert.match(small.warnings[0] ?? '', /qwen2\.5-coder:7b holds 32,768 tokens of context and codex needs about 64,000/);
  assert.match(small.warnings[0] ?? '', /num_ctx 64000/);
  const enough = localPlan('codex', 'llama3.2:3b', '127.0.0.1:11434');
  assert.ok(enough.ok);
  assert.deepEqual(enough.warnings, []);
  const unknown = localPlan('codex', 'my-own-model:latest', '127.0.0.1:11434');
  assert.ok(unknown.ok);
  assert.deepEqual(unknown.warnings, [], 'an unpublished window is unknown, not small');
  assert.equal(knownContext('qwen2.5-coder:7b'), 32_768);
  assert.equal(knownContext('my-own-model:latest'), null);
  // A window measured by the caller wins over the table.
  const measured = localPlan('codex', 'llama3.2:3b', '127.0.0.1:11434', 8_192);
  assert.ok(measured.ok);
  assert.match(measured.warnings[0] ?? '', /8,192 tokens/);
});

test('onecrew agent start --local runs the supported CLI with the overlay, and leaves the parent environment alone', async () => {
  const f = fakeClis(['codex']);
  const parent = { PATH: process.env.PATH, ANTHROPIC_API_KEY: 'unrelated' };
  const runs: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const lines: string[] = [];
  try {
    const code = await runAgentVerb(['agent', 'start', 'codex', '--local', 'llama3.2:3b'], false, f.dir, {
      out: (t) => lines.push(t),
      env: parent,
      ollama: async () => live,
      run: async (_file, args, _cwd, env) => (runs.push({ args, env }), 0),
    });
    assert.equal(code, 0);
    // A Windows .cmd shim is started through cmd.exe, so its prefix is not the CLI's own argument list.
    const args = runs[0]!.args[0] === '/d' ? runs[0]!.args.slice(3) : runs[0]!.args;
    assert.deepEqual(args.slice(0, 5), ['--oss', '--local-provider', 'ollama', '--model', 'llama3.2:3b']);
    assert.equal(runs[0]!.env.OLLAMA_HOST, '127.0.0.1:11434');
    assert.deepEqual(parent, { PATH: process.env.PATH, ANTHROPIC_API_KEY: 'unrelated' }, 'the parent environment is never written');
    assert.match(lines.join('\n'), /codex will use llama3\.2:3b from the Ollama server on http:\/\/127\.0\.0\.1:11434/);
  } finally { f.done(); }
});

test('an unsupported pairing and an absent server are refused before anything starts', async () => {
  const f = fakeClis(['gemini', 'codex']);
  const lines: string[] = [];
  let started = false;
  const io = { out: (t: string) => lines.push(t), env: { PATH: process.env.PATH }, ollama: async () => live, run: async () => (started = true, 0) };
  try {
    assert.equal(await runAgentVerb(['agent', 'start', 'gemini', '--local', 'llama3.2:3b'], false, f.dir, io), 2);
    assert.match(lines.join('\n'), /not started: Gemini CLI speaks the Gemini API/);
    assert.equal(started, false);
    lines.length = 0;
    assert.equal(await runAgentVerb(['agent', 'start', 'codex', '--local'], false, f.dir, { ...io, ollama: async () => ({ installed: true, local: null }) }), 1);
    assert.match(lines.join('\n'), /Ollama is not running on http:\/\/127\.0\.0\.1:11434/);
    assert.equal(started, false);
  } finally { f.done(); }
});

test('--local with no model uses the project setting or the first model the server holds', async () => {
  const f = fakeClis(['codex']);
  const runs: { args: string[] }[] = [];
  try {
    const io = { out: () => {}, env: { PATH: process.env.PATH }, ollama: async () => live, run: async (_f: string, args: string[]) => (runs.push({ args }), 0) };
    assert.equal(await runAgentVerb(['agent', 'start', 'codex', '--local'], false, f.dir, io), 0);
    const args = runs[0]!.args[0] === '/d' ? runs[0]!.args.slice(3) : runs[0]!.args;
    assert.deepEqual(args.slice(3, 5), ['--model', 'llama3.2:3b'], 'the first model the server holds is named');
  } finally { f.done(); }
});
