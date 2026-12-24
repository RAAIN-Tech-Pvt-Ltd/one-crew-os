// Checks that each installed coding agent carries a conversation on with another model: it holds two turns against a
// stand-in for the agent's service on this computer, the second with another model and the first one's id, and reads what
// the agent sent. Nothing reaches a real service, and no account is needed. Record the result in
// src/core/agentops/capabilities.ts with the version and the date.
//   node scripts/agents/model-switch.mjs [claude|codex|gemini|opencode ...]
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const seen = [];
const events = (res, list, named = false) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of list) res.write(`${named ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`);
};
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; }).on('end', () => {
    let j = {};
    try { j = JSON.parse(body); } catch { /* not a call this stand-in answers */ }
    if (req.url.includes('count_tokens')) return res.end('{"input_tokens":5}');
    if (req.url.includes('/messages')) {
      seen.push({ model: j.model, held: j.messages?.length ?? 0 });
      const message = { id: 'm', type: 'message', role: 'assistant', model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } };
      events(res, [{ type: 'message_start', message }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } }, { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } }, { type: 'message_stop' }], true);
      return res.end();
    }
    if (req.url.includes('/responses')) {
      seen.push({ model: j.model, held: j.input?.length ?? 0 });
      const item = { type: 'message', id: 'i', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'hi', annotations: [] }] };
      const response = { id: 'r', object: 'response', model: j.model, status: 'completed', output: [item], usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
      events(res, [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }], true);
      return res.end();
    }
    if (req.url.includes('enerateContent')) {
      seen.push({ model: /models\/([^:]+):/.exec(req.url)?.[1], held: j.contents?.length ?? 0 });
      events(res, [{ candidates: [{ content: { role: 'model', parts: [{ text: 'hi' }] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, totalTokenCount: 6 } }]);
      return res.end();
    }
    if (req.url.includes('/chat/completions')) {
      // OpenCode names a conversation with a call of its own, which holds no tools and is not a turn.
      if (j.tools?.length) seen.push({ model: j.model, held: j.messages?.length ?? 0 });
      const chunk = (delta, finish_reason = null) => ({ id: 'c', object: 'chat.completion.chunk', created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason }] });
      events(res, [chunk({ role: 'assistant', content: 'hi' }), chunk({}, 'stop')]);
      return res.end('data: [DONE]\n\n');
    }
    res.writeHead(404); return res.end('{}');
  });
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${server.address().port}`;

const AGENTS = {
  claude: { env: (h) => ({ CLAUDE_CONFIG_DIR: h, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: 'stand-in', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }), id: /"session_id":"([^"]+)"/, first: ['-p', '--output-format', 'json', '--model', 'opus'], next: (id) => ['-p', '--output-format', 'json', '--resume', id, '--model', 'haiku'] },
  codex: {
    env: (h) => ({ CODEX_HOME: h, STANDIN_KEY: 'stand-in' }), id: /"thread_id":"([^"]+)"/,
    files: (h) => writeFileSync(join(h, 'config.toml'), `model_provider="standin"\n[model_providers.standin]\nname="standin"\nbase_url="${url}/v1"\nwire_api="responses"\nenv_key="STANDIN_KEY"\n`),
    first: ['exec', '--json', '--skip-git-repo-check', '-m', 'gpt-6.2-astra', '-'], next: (id) => ['exec', 'resume', id, '--json', '--skip-git-repo-check', '-m', 'gpt-6-luna', '-'],
  },
  gemini: {
    env: (h) => ({ GEMINI_CLI_HOME: h, GEMINI_API_KEY: 'stand-in', GOOGLE_GEMINI_BASE_URL: url, GEMINI_CLI_TRUST_WORKSPACE: 'true' }), id: /"session_id":"([^"]+)"/,
    files: (h) => { mkdirSync(join(h, '.gemini')); writeFileSync(join(h, '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } }, general: { enableAutoUpdate: false } })); },
    first: ['--output-format', 'stream-json', '--model', 'pro', '-p', '.'], next: (id) => ['--output-format', 'stream-json', '--resume', id, '--model', 'flash', '-p', '.'],
  },
  opencode: {
    env: (h) => ({ XDG_DATA_HOME: join(h, 'd'), XDG_CONFIG_HOME: join(h, 'c'), XDG_STATE_HOME: join(h, 's') }), id: /(ses_[A-Za-z0-9]+)/,
    files: (_h, cwd) => writeFileSync(join(cwd, 'opencode.json'), JSON.stringify({ autoupdate: false, provider: { standin: { npm: '@ai-sdk/openai-compatible', options: { baseURL: `${url}/v1`, apiKey: 'stand-in' }, models: { big: {}, small: {} } } } })),
    first: ['run', '--format', 'json', '--model', 'standin/big'], next: (id) => ['run', '--format', 'json', '--session', id, '--model', 'standin/small'],
  },
};

const say = (cmd, args, cwd, env) => new Promise((done) => {
  const child = spawn(cmd, args, { cwd, env, shell: process.platform === 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const stop = setTimeout(() => child.kill(), 60_000);
  child.on('close', () => { clearTimeout(stop); done(out); });
  child.on('error', () => done(''));
  child.stdin.end('hello');
});

let bad = false;
const wanted = process.argv.slice(2);
for (const [name, a] of Object.entries(AGENTS).filter(([n]) => !wanted.length || wanted.includes(n))) {
  const version = spawnSync(name, ['--version'], { encoding: 'utf8', shell: process.platform === 'win32', timeout: 60_000 });
  if (version.status !== 0) { console.log(`${name}: not installed here, not checked`); continue; }
  const home = mkdtempSync(join(tmpdir(), 'switch-home-')), cwd = mkdtempSync(join(tmpdir(), 'switch-'));
  spawnSync('git', ['init', '-q'], { cwd });
  a.files?.(home, cwd);
  const env = { ...process.env, PWD: cwd, HOME: home, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', ...a.env(home) };
  for (const k of ['CLAUDECODE', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']) delete env[k];
  seen.length = 0;
  const out = await say(name, a.first, cwd, env);
  const one = seen.at(-1), id = a.id.exec(out)?.[1];
  if (id) await say(name, a.next(id), cwd, env);
  const two = seen.at(-1);
  const ok = Boolean(id && one && two && one !== two && one.model !== two.model && two.held > one.held);
  if (!ok) bad = true;
  console.log(`${name} ${version.stdout.trim().split('\n')[0]}: ${ok ? `yes, ${one.model} then ${two.model}, with the first turn` : `NO: ${JSON.stringify({ id, one, two })} ${out.slice(0, 300)}`}`);
  rmSync(home, { recursive: true, force: true }); rmSync(cwd, { recursive: true, force: true });
}
server.close();
process.exit(bad ? 1 : 0);
