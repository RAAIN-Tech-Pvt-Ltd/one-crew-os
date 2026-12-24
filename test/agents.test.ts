import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { runAgentVerb } from '../src/core/agents/cli.ts';
import { ACCOUNT_AGENTS, describeSetting, detectAll, findProvider, parseAgentSetting } from '../src/core/agents/providers.ts';
import { defaultOptions } from '../src/core/standards/options.ts';
import { renderTemplates } from '../src/core/standards/templates.ts';
import { isWindows } from './helpers.ts';

/** Fake claude, gemini and codex commands that answer --version the way the real ones do (one line). */
function fakeClis(which: string[]): { dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'crew-agents-'));
  for (const cmd of which) {
    if (isWindows) writeFileSync(join(dir, `${cmd}.cmd`), `@echo off\r\necho ${cmd} 9.9.9-fake\r\n`);
    else writeFileSync(join(dir, cmd), `#!/bin/sh\necho "${cmd} 9.9.9-fake"\n`, { mode: 0o755 });
  }
  const before = process.env.PATH;
  // Only the fake folder and the system folders that hold `which`, so a real agent on this machine does not count.
  process.env.PATH = [dir, ...(isWindows ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')] : ['/usr/bin', '/bin'])].join(delimiter);
  return { dir, done: () => { process.env.PATH = before; rmSync(dir, { recursive: true, force: true }); } };
}

test('every supported agent is known by its id and the names people use', () => {
  assert.deepEqual(ACCOUNT_AGENTS.map((p) => p.id), ['claude', 'gemini', 'codex']);
  assert.equal(findProvider('ChatGPT')?.id, 'codex');
  assert.equal(findProvider('openai')?.id, 'codex');
  assert.equal(findProvider('google')?.id, 'gemini');
  assert.equal(findProvider('anthropic')?.id, 'claude');
  assert.equal(findProvider('copilot'), undefined);
  assert.deepEqual(ACCOUNT_AGENTS.map((p) => p.instructions), ['CLAUDE.md', 'GEMINI.md', 'AGENTS.md']);
});

test('the agent setting takes a provider, an auth or both, and refuses anything else', () => {
  assert.deepEqual(parseAgentSetting('cli'), { provider: 'claude', auth: 'cli' }, 'a bare auth keeps the old meaning');
  assert.deepEqual(parseAgentSetting('apikey', { provider: 'gemini', auth: 'cli' }), { provider: 'gemini', auth: 'apikey' }, 'and keeps the chosen provider');
  assert.deepEqual(parseAgentSetting('chatgpt', { provider: 'claude', auth: 'cli' }), { provider: 'codex', auth: 'cli' }, 'a bare provider keeps the auth');
  assert.deepEqual(parseAgentSetting('gemini'), { provider: 'gemini', auth: 'later' });
  assert.deepEqual(parseAgentSetting('Gemini:APIKEY'), { provider: 'gemini', auth: 'apikey' });
  for (const bad of ['', 'sk-ant-api03-abcdef', 'codex:sk-proj-abc', 'claude:cli:x', 'copilot:cli', 'AIzaSyD-123']) {
    assert.throws(() => parseAgentSetting(bad), /agent is <provider>/, bad);
  }
  assert.match(describeSetting({ provider: 'codex', auth: 'apikey' }), /OpenAI Codex \(ChatGPT\), with your own API key \(OPENAI_API_KEY\)/);
});

test('detection finds the installed agents, their versions and which key variables are set, never the values', async () => {
  const f = fakeClis(['claude', 'codex']);
  try {
    const found = await detectAll({ PATH: process.env.PATH, OPENAI_API_KEY: 'sk-proj-secret-value' });
    const by = Object.fromEntries(found.map((d) => [d.id, d]));
    assert.equal(by.claude!.version, 'claude 9.9.9-fake');
    assert.equal(by.codex!.version, 'codex 9.9.9-fake');
    assert.equal(by.gemini!.path, null);
    assert.deepEqual(by.codex!.keysSet, ['OPENAI_API_KEY']);
    assert.ok(!JSON.stringify(found).includes('secret-value'), 'a key value is never read into the result');

    const lines: string[] = [];
    assert.equal(await runAgentVerb(['agent'], false, f.dir, { out: (t) => lines.push(t), env: { PATH: process.env.PATH }, ollama: async () => ({ installed: false, local: null }) }), 0);
    const text = lines.join('\n');
    assert.match(text, /claude\s+Claude Code\s+installed \(claude 9\.9\.9-fake\)/);
    assert.match(text, /gemini\s+Gemini CLI\s+not installed/);
    assert.match(text, /install Gemini CLI: npm install -g @google\/gemini-cli/);
    assert.match(text, /reads AGENTS\.md/);
    assert.match(text, /Local models[\s\S]*ollama\s+a model server on this machine; no account, no key\. Not installed: https:\/\/ollama\.com\/download/, 'the local server is named beside the agents');
  } finally {
    f.done();
  }
});

test('a command name override lets a differently named install count', async () => {
  const f = fakeClis(['my-gemini']);
  try {
    const found = await detectAll({ PATH: process.env.PATH, ONECREW_AGENT_GEMINI_COMMAND: 'my-gemini' });
    assert.equal(found.find((d) => d.id === 'gemini')!.version, 'my-gemini 9.9.9-fake');
  } finally {
    f.done();
  }
});

test('onecrew agent use saves provider:auth for the workspace and says where the key and the instructions go', async () => {
  const base = mkdtempSync(join(tmpdir(), 'crew-agent-use-'));  const root = join(base, 'ws');
  mkdirSync(join(root, 'web'), { recursive: true });
  writeFileSync(join(root, 'web', isWindows ? 'dev-run.ps1' : 'dev-run.sh'), '', { mode: 0o755 });
  const saved: string[] = [];
  const lines: string[] = [];
  const io = { out: (t: string) => lines.push(t), save: async (_r: string, v: string) => { saved.push(v); } };
  try {
    assert.equal(await runAgentVerb(['agent', 'use', 'chatgpt', 'apikey'], false, root, io), 0);
    assert.equal(await runAgentVerb(['agent', 'use', 'gemini', 'cli'], false, root, io), 0);
    assert.deepEqual(saved, ['codex:apikey', 'gemini:cli']);
    assert.match(lines.join('\n'), /reads the key from OPENAI_API_KEY[\s\S]*onecrew stores no key/);
    assert.match(lines.join('\n'), /Its instruction file is GEMINI\.md/);
    assert.throws(() => parseAgentSetting('copilot'));
    await assert.rejects(runAgentVerb(['agent', 'use', 'gemini', 'sk-123'], false, root, io), /agent is <provider>/);
    assert.equal(saved.length, 2, 'nothing invalid is saved');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('the local model server is listed with its models, and a stopped one is actionable and non-zero', async () => {
  const f = fakeClis(['claude']);
  try {
    const lines: string[] = [];
    const ollama = async () => ({ installed: true, local: { host: 'http://127.0.0.1:11434', models: [{ name: 'llama3:8b', parameterSize: '8B' }, { name: 'qwen2.5-coder:7b', parameterSize: null }] } });
    const io = { out: (t: string) => lines.push(t), env: { PATH: process.env.PATH }, ollama };
    assert.equal(await runAgentVerb(['agent'], false, f.dir, io), 0);
    const text = lines.join('\n');
    assert.match(text, /Local models/);
    assert.match(text, /ollama\s+a model server on this machine; no account, no key\. running on http:\/\/127\.0\.0\.1:11434: llama3:8b \(8B\), qwen2\.5-coder:7b/);
    assert.match(text, /onecrew config set ollama\.host/);
    // The JSON list carries the local server with its models.
    lines.length = 0;
    assert.equal(await runAgentVerb(['agent'], true, f.dir, io), 0);
    const listed = JSON.parse(lines.join('')) as { local: { host: string; models: { name: string }[] } };
    assert.deepEqual([listed.local!.host, listed.local!.models.map((m) => m.name)], ['http://127.0.0.1:11434', ['llama3:8b', 'qwen2.5-coder:7b']]);
    // A stopped server is an actionable state: the line says how to start it, and the exit code is not zero.
    lines.length = 0;
    assert.equal(await runAgentVerb(['agent', 'ollama'], false, f.dir, { ...io, ollama: async () => ({ installed: true, local: null }) }), 1);
    assert.match(lines.join('\n'), /Ollama not running \(looked for it on http:\/\/127\.0\.0\.1:11434; start it: ollama serve/);
    // Not installed: the download page is named, non-zero again.
    lines.length = 0;
    assert.equal(await runAgentVerb(['agent', 'ollama'], false, f.dir, { ...io, ollama: async () => ({ installed: false, local: null }) }), 1);
    assert.match(lines.join('\n'), /Ollama is not installed: https:\/\/ollama\.com\/download/);
    // A pull goes through the injected hook, and a refused pull is non-zero with the server's answer.
    lines.length = 0;
    let pulled = '';
    assert.equal(await runAgentVerb(['agent', 'ollama', 'pull', 'llama3:8b'], false, f.dir, { ...io, ollamaPull: async (m) => (pulled = m, 'success') }), 0);
    assert.equal(pulled, 'llama3:8b');
    assert.match(lines.join('\n'), /Pulled llama3:8b: success/);
    lines.length = 0;
    assert.equal(await runAgentVerb(['agent', 'ollama', 'pull', 'llama3:8b'], false, f.dir, { ...io, ollamaPull: async () => { throw new Error('the Ollama server did not answer'); } }), 1);
    assert.match(lines.join('\n'), /did not answer/);
  } finally {
    f.done();
  }
});

test('the standards kit writes a map for each agent, and the Gemini and Codex maps name every rule', () => {
  const o = defaultOptions('demo');
  const t = renderTemplates(o);
  const paths = t.map((x) => x.path);
  for (const p of ['CLAUDE.md', 'GEMINI.md', 'AGENTS.md']) assert.ok(paths.includes(p), p);
  const rules = paths.filter((p) => p.startsWith('.claude/rules/'));
  assert.ok(rules.includes('.claude/rules/session-continuity.md'), 'rules from later packs are included too');
  const gemini = t.find((x) => x.path === 'GEMINI.md')!.content;
  const agents = t.find((x) => x.path === 'AGENTS.md')!.content;
  for (const r of rules) {
    assert.ok(gemini.includes(`\n@${r}\n`) || gemini.includes(`\n@${r}`), `GEMINI.md imports ${r}`);
    assert.ok(agents.includes(`- \`${r}\``), `AGENTS.md lists ${r}`);
  }
  assert.match(gemini, /^# GEMINI\.md: demo/);
  assert.match(agents, /ONECREW_AGENT=codex/);

  const onlyClaude = renderTemplates({ ...o, agents: ['claude'] }).map((x) => x.path);
  assert.ok(onlyClaude.includes('CLAUDE.md') && !onlyClaude.includes('GEMINI.md') && !onlyClaude.includes('AGENTS.md'));
});
