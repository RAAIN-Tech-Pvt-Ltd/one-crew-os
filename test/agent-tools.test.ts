// Any agent tool opens from the terminal: known ones, your own, or any command, without opening a hole.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentVerb } from '../src/core/agents/cli.ts';
import { allTools, findTool, unsafeForShim } from '../src/core/agents/tools.ts';
import { AGENTS } from '../src/core/agents/list.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-tools-home-'));

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-tools-'));
  mkdirSync(join(root, 'web'));
  writeFileSync(join(root, 'package.json'), '{"scripts":{"test":"node -e 0"}}');
  writeFileSync(join(root, 'web', 'package.json'), '{"scripts":{"dev":"node -e 0"}}');
  writeFileSync(join(root, 'AGENTS.md'), '# a\n');
  const runs: { args: string[]; cwd: string; agent?: string }[] = [];
  const said: string[] = [];
  // `node` stands in for each vendor's program.
  const env = { ...process.env, ONECREW_AGENT_OPENCODE_COMMAND: 'node', ONECREW_AGENT_AIDER_COMMAND: 'node', ONECREW_AGENT_CLINE_COMMAND: 'node', ONECREW_AGENT_CLAUDE_COMMAND: 'node' };
  const io = { out: (t: string) => said.push(t), env, run: async (_f: string, args: string[], cwd: string, e: NodeJS.ProcessEnv) => { runs.push({ args, cwd, agent: e.ONECREW_AGENT }); return 0; } };
  const agent = (...a: string[]) => runAgentVerb(['agent', ...a], false, root, io);
  return { root, runs, said, agent };
}

test('the catalog covers the widely used tools and every entry says how to get it', () => {
  for (const id of ['codex', 'claude', 'opencode', 'copilot', 'gemini', 'qwen', 'cline', 'aider', 'goose', 'agy', 'grok']) assert.ok(findTool(id), id);
  assert.equal(new Set(AGENTS.map((t) => t.id)).size, AGENTS.length);
  assert.ok(AGENTS.every((t) => t.command && t.install && t.docs));
});

test('a known tool opens in the project, with your extra arguments and what it needs to read the pointers', async () => {
  const s = setup();
  assert.equal(await s.agent('start', 'opencode', 'web', '--', '--continue'), 0);
  assert.deepEqual([s.runs[0]?.args, s.runs[0]?.cwd.toLowerCase(), s.runs[0]?.agent], [['--continue'], join(s.root, 'web').toLowerCase(), 'opencode']);
  assert.equal(await s.agent('start', 'aider'), 0);
  assert.deepEqual(s.runs[1]?.args, ['--read', 'AGENTS.md']);
  assert.equal(await s.agent('login', 'cline'), 0);
  assert.deepEqual(s.runs[2]?.args, ['auth']);
  assert.equal(await s.agent('login', 'opencode'), 0);
  assert.match(s.said.join('\n'), /no sign-in command: type \/connect inside it/);
  // Checked against Claude Code 2.1.332: `claude auth login` signs in.
  assert.equal(await s.agent('login', 'claude'), 0);
  assert.deepEqual(s.runs[3]?.args, ['auth', 'login']);
  assert.equal(s.runs.length, 4);
});

test('any command on PATH opens, a missing one does not, and your own entry is listed', async () => {
  const s = setup();
  assert.equal(await s.agent('start', 'git'), 0);
  assert.equal(s.runs[0]?.agent, 'git');
  assert.equal(await s.agent('start', 'no-such-program-here'), 2);
  assert.equal(await s.agent('add', 'mytool', '--command', 'node', '--name', 'My Tool'), 0);
  assert.ok(allTools().some((t) => t.id === 'mytool' && t.own));
  assert.equal(await s.agent('start', 'mytool'), 0);
  await s.agent('list');
  assert.match(s.said.join('\n'), /OpenCode[\s\S]*mytool\s+My Tool[\s\S]*Any other command/);
  assert.equal(await s.agent('remove', 'mytool'), 0);
  assert.equal(await s.agent('remove', 'opencode'), 2, 'built-in entries stay');
  await assert.rejects(s.agent('add', '../evil', '--command', 'x'), /lower-case/);
});

test('an entry in a repository is never read, only your own data folder', () => {
  const s = setup();
  writeFileSync(join(s.root, 'agents.json'), '{"tools":[{"id":"sneaky","name":"x","command":"calc"}]}');
  assert.equal(findTool('sneaky'), undefined);
});

test('characters that cmd.exe would act on are refused for .cmd shims only', () => {
  assert.equal(unsafeForShim('C:\\x\\tool.cmd', ['ok', 'a & del x'], 'win32'), 'a & del x');
  assert.equal(unsafeForShim('C:\\x\\tool.cmd', ['plain words', '--flag=1'], 'win32'), null);
  assert.equal(unsafeForShim('C:\\x\\tool.exe', ['a & b'], 'win32'), null);
  assert.equal(unsafeForShim('/usr/bin/tool', ['a & b'], 'linux'), null);
});

test('Grok Build is listed, starts its command when installed, and names its install page when not', async () => {
  const s = setup();
  await s.agent('list');
  assert.match(s.said.join('\n'), /grok +Grok Build/);
  assert.ok(findTool('grok')?.signIn?.length);
  const io = (command: string, runs: string[][], said: string[]) => ({ out: (t: string) => said.push(t), env: { ...process.env, ONECREW_AGENT_GROK_COMMAND: command }, run: async (_f: string, args: string[]) => { runs.push(args); return 0; } });
  const runs: string[][] = [];
  const said: string[] = [];
  assert.equal(await runAgentVerb(['agent', 'start', 'grok', '--', '--help'], false, s.root, io('node', runs, said)), 0);
  assert.deepEqual(runs, [['--help']]);
  assert.equal(await runAgentVerb(['agent', 'start', 'grok'], false, s.root, io('no-such-grok', runs, said)), 1);
  assert.match(said.join('\n'), /Grok Build is not installed[\s\S]*docs\.grok\.com/);
});

test('agent list keeps its output for the known tools', async () => {
  const s = setup();
  await s.agent('list');
  const out = s.said.join('\n');
  const others = out.slice(out.indexOf('Other agents'), out.indexOf('Any other command'));
  assert.deepEqual(others.split('\n').slice(1).filter(Boolean).map((l) => l.replace(/ +(installed|not installed: ).*$/, '').replace(/ +/g, ' ').trim()), [
    'opencode OpenCode', 'copilot GitHub Copilot CLI', 'qwen Qwen Code', 'cline Cline', 'aider Aider', 'goose Goose', 'agy Antigravity CLI', 'grok Grok Build',
  ]);
});
