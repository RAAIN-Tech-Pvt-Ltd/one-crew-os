// Ollama as onecrew sees it: a local model server with no account and no key. Its host comes from the project setting,
// then OLLAMA_HOST, then the documented default; the surfaces say plainly when it is not there.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { OLLAMA_DEFAULT_HOST, ollamaHost, ollamaLine, ollamaPull, ollamaState, ollamaUrl } from '../src/core/agents/ollama.ts';
import { defaultOptions } from '../src/core/standards/options.ts';

const ok = (body: unknown) => (async () => new Response(JSON.stringify(body))) as typeof fetch;
const fail = (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch;

test('the host comes from the project setting, then OLLAMA_HOST, then the documented default', () => {
  assert.equal(ollamaUrl('127.0.0.1:11500'), 'http://127.0.0.1:11500', 'a bare host:port gains the scheme');
  assert.equal(ollamaHost({}), OLLAMA_DEFAULT_HOST);
  assert.equal(ollamaHost({ OLLAMA_HOST: '127.0.0.1:11500' }), 'http://127.0.0.1:11500');
  assert.equal(ollamaHost({ OLLAMA_HOST: 'http://10.0.0.2:11434' }), 'http://10.0.0.2:11434');
  // The project's `.onecrew` setting outranks the environment.
  const dir = mkdtempSync(join(tmpdir(), 'crew-ollama-'));
  try {
    mkdirSync(join(dir, '.onecrew'), { recursive: true });
    writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({ ...defaultOptions('demo'), ollama: { host: '127.0.0.1:11501', model: 'qwen2.5-coder:7b' } }));
    assert.equal(ollamaHost({ OLLAMA_HOST: '127.0.0.1:11500' }, dir), 'http://127.0.0.1:11501');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the server state is what it holds, or null when nothing answers', async () => {
  const state = await ollamaState(ok({ models: [{ name: 'llama3:8b', details: { parameter_size: '8B' } }, { name: 'qwen2.5-coder:7b', details: { parameter_size: '7B' } }] }), 'http://127.0.0.1:11434');
  assert.deepEqual(state, { host: 'http://127.0.0.1:11434', models: [{ name: 'llama3:8b', parameterSize: '8B' }, { name: 'qwen2.5-coder:7b', parameterSize: '7B' }] });
  assert.equal(await ollamaState(fail, 'http://127.0.0.1:11434'), null, 'nothing answering is a state to name, not an error to throw');
  assert.equal(await ollamaState(ok({ models: [] }), 'http://127.0.0.1:11434'), null, 'a server that holds nothing says nothing');
  assert.match(ollamaLine(state, 'ignored'), /running on http:\/\/127\.0\.0\.1:11434: llama3:8b \(8B\), qwen2\.5-coder:7b \(7B\)/);
  assert.match(ollamaLine(null, 'http://127.0.0.1:11434'), /not running \(looked for it on http:\/\/127\.0\.0\.1:11434; start it: ollama serve/);
});

test('pulling names the host and the fix when the server is down, and the status when it answers', async () => {
  await assert.rejects(ollamaPull('llama3', fail, 'http://127.0.0.1:11434'), /Ollama server on http:\/\/127\.0\.0\.1:11434 did not answer[\s\S]*ollama serve[\s\S]*onecrew agent ollama pull llama3/);
  await assert.rejects(ollamaPull('llama3', (async () => new Response('no such model', { status: 404 })) as typeof fetch, 'http://127.0.0.1:11434'), /answered 404 pulling llama3/);
  assert.equal(await ollamaPull('llama3', ok({ status: 'success' }), 'http://127.0.0.1:11434'), 'success');
});
