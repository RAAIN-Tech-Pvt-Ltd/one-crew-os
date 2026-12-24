// Every argument onecrew passes to Codex and Gemini is checked against the help each CLI prints. The help was saved
// from codex-cli 0.179.0 and gemini 0.74.1 on 2026-12-18 (test/fixtures/provider-help). When a CLI changes, save its
// new help there under the new version and rerun this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildArgs, codexResumeArgs, ARGS_VERIFIED } from '../src/core/agentops/providers.ts';
import type { Account } from '../src/core/capacity/accounts.ts';
import { turnCommand } from '../src/core/agentpane/adapters.ts';
import { vendorArgs } from '../src/core/agentpane/pane.ts';
import { subcommand } from '../src/core/agentpane/inside.ts';
import { READ_ONLY_ARGS } from '../src/core/agentops/review.ts';
import { localPlan } from '../src/core/agents/local-endpoint.ts';
import { REQUIRED } from '../src/core/agentops/drift.ts';

const help = (name: string): string => readFileSync(new URL(`./fixtures/provider-help/${name}.txt`, import.meta.url), 'utf8');

interface Help { options: Set<string>; commands: Set<string>; choices: Map<string, string[]>; positional: boolean }

/** The options, subcommands and allowed values a help text lists. */
function parse(text: string): Help {
  const options = new Set<string>();
  const commands = new Set<string>();
  const choices = new Map<string, string[]>();
  let section = '';
  let last: string[] = [];
  for (const line of text.split('\n')) {
    if (/^[A-Z][A-Za-z ]*:\s*$/.test(line)) section = line.trim();
    const opt = /^\s{1,8}((?:-[A-Za-z0-9], )?--?[A-Za-z0-9][\w-]*)/.exec(line);
    if (opt && !/^\s+-\s/.test(line)) {
      last = opt[1]!.split(', ');
      for (const o of last) options.add(o);
    } else if (section.startsWith('Commands') || section.startsWith('Commands:')) {
      const cmd = /^\s{2}(?:gemini (?:mcp )?)?([a-z][\w-]*)\b/.exec(line);
      if (cmd) commands.add(cmd[1]!);
    }
    const values = /\[possible values: ([^\]]+)\]/.exec(line) ?? /\[choices: ([^\]]+)\]?/.exec(line);
    if (values && last.length) for (const o of last) choices.set(o, values[1]!.split(',').map((v) => v.trim().replace(/^"|"$/g, '')).filter(Boolean));
  }
  return { options, commands, choices, positional: /\[PROMPT\]/.test(text) };
}

/** Every flag in `args` is one the help lists, every value given to a flag with fixed values is one of them. */
function assertAccepted(h: Help, args: string[], where: string): void {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith('-') || a === '-') continue;
    const flag = a.split('=')[0]!;
    assert.ok(h.options.has(flag), `${where}: ${flag} is not in the help`);
    const allowed = h.choices.get(flag);
    if (allowed && !a.includes('=')) assert.ok(allowed.includes(args[i + 1]!), `${where}: ${flag} ${args[i + 1]} is not one of ${allowed.join(', ')}`);
  }
}

const codex = parse(help('codex-0.179.0'));
const codexExec = parse(help('codex-0.179.0-exec'));
const codexExecResume = parse(help('codex-0.179.0-exec-resume'));
const codexResume = parse(help('codex-0.179.0-resume'));
const codexMcp = parse(help('codex-0.179.0-mcp'));
const gemini = parse(help('gemini-0.74.1'));
const geminiMcp = parse(help('gemini-0.74.1-mcp'));
const acct = (provider: Account['provider']): Account => ({ id: provider, provider }) as Account;
const EDIT = { codex: ['--sandbox', 'workspace-write'], gemini: ['--approval-mode', 'auto_edit'] };

test('the parsed help is what the CLIs print: no empty sets hiding a broken parse', () => {
  assert.ok(codex.commands.has('exec') && codex.commands.has('resume') && codex.commands.has('login'));
  assert.ok(codexExec.options.has('--sandbox') && codexExec.options.has('--json'));
  assert.deepEqual(codexExec.choices.get('--sandbox'), ['read-only', 'workspace-write', 'danger-full-access']);
  assert.ok(!codexExecResume.options.has('--sandbox'), 'codex exec resume does not take --sandbox');
  assert.deepEqual(gemini.choices.get('--approval-mode'), ['default', 'auto_edit', 'yolo', 'plan']);
  assert.deepEqual(gemini.choices.get('--output-format'), ['text', 'json', 'stream-json']);
  assert.ok(codexMcp.commands.has('list') && geminiMcp.commands.has('list'));
});

test('codex runs: a new turn and a resumed one, with no extra arguments, read-only, and edits', () => {
  for (const extra of [[], READ_ONLY_ARGS.codex, EDIT.codex]) {
    const fresh = buildArgs({ account: acct('codex'), prompt: '', cwd: '.', model: 'gpt-5', effort: 'high', extraArgs: extra })!;
    assert.equal(fresh.args[0], 'exec');
    assert.equal(fresh.args.at(-1), '-', 'the prompt is read from standard input');
    assertAccepted(codexExec, fresh.args.slice(1, -1), `codex exec ${extra.join(' ')}`);
    const resumed = buildArgs({ account: acct('codex'), prompt: '', cwd: '.', model: 'gpt-5', effort: 'high', resume: 'abc', extraArgs: extra })!;
    assert.deepEqual(resumed.args.slice(0, 3), ['exec', 'resume', 'abc']);
    assertAccepted(codexExecResume, resumed.args.slice(3, -1), `codex exec resume ${extra.join(' ')}`);
  }
});

test('a sandbox choice on a codex resume goes in as config, which codex exec resume accepts', () => {
  assert.deepEqual(codexResumeArgs(['--sandbox', 'read-only']), ['-c', 'sandbox_mode="read-only"']);
  assert.deepEqual(codexResumeArgs(['-s', 'workspace-write', '--json']), ['-c', 'sandbox_mode="workspace-write"', '--json']);
  assert.deepEqual(codexResumeArgs(['--sandbox=read-only']), ['-c', 'sandbox_mode="read-only"']);
  assert.deepEqual(codexResumeArgs(['--skip-git-repo-check']), ['--skip-git-repo-check']);
});

test('codex in the pane: each turn, the program on its own screen, and its own commands', () => {
  for (const edits of [true, false]) {
    for (const resume of [undefined, 'abc']) {
      const t = turnCommand('codex', { edits, resume, model: 'gpt-5', effort: 'low' });
      const h = resume ? codexExecResume : codexExec;
      assertAccepted(h, t.args.slice(resume ? 3 : 1, -1), `pane codex edits=${edits} resume=${resume ?? ''}`);
      assert.equal(t.args.at(-1), '-');
    }
  }
  assert.deepEqual(vendorArgs('codex', 'hi', 'abc').slice(0, 2), ['resume', 'abc']);
  assert.ok(codexResume.positional, 'codex resume takes a prompt after the session id');
  for (const [name, args] of [['/login', []], ['/logout', []], ['/usage', []], ['/doctor', []], ['/mcp', []]] as const) {
    const sub = subcommand('codex', name, [...args])!;
    assert.ok(codex.commands.has(sub[0]!), `codex ${sub[0]} is a subcommand`);
    if (sub[0] === 'mcp') assert.ok(codexMcp.commands.has(sub[1]!));
  }
});

test('codex against a local Ollama server', () => {
  for (const host of ['127.0.0.1:11434', 'gpu-box:11434']) {
    const plan = localPlan('codex', 'qwen3-coder', host);
    assert.ok(plan.ok);
    assertAccepted(codex, plan.args, `codex local ${host}`);
    assert.match(help('codex-0.179.0'), /--local-provider[\s\S]*?\(lmstudio or ollama\)/);
  }
});

test('gemini runs, pane turns and its own commands', () => {
  for (const extra of [[], READ_ONLY_ARGS.gemini, EDIT.gemini]) {
    for (const resume of [undefined, 'latest']) {
      const r = buildArgs({ account: acct('gemini'), prompt: '', cwd: '.', model: 'gemini-2.5-pro', resume, extraArgs: extra })!;
      assertAccepted(gemini, r.args, `gemini ${extra.join(' ')} resume=${resume ?? ''}`);
    }
  }
  for (const edits of [true, false]) for (const resume of [undefined, 'abc']) assertAccepted(gemini, turnCommand('gemini', { edits, resume, model: 'gemini-2.5-pro' }).args, `pane gemini edits=${edits}`);
  assertAccepted(gemini, vendorArgs('gemini', 'hi'), 'gemini on its own screen');
  assertAccepted(gemini, ['--acp'], 'gemini as an ACP agent');
  const mcp = subcommand('gemini', '/mcp', [])!;
  assert.ok(gemini.commands.has(mcp[0]!) && geminiMcp.commands.has(mcp[1]!));
});

test('the drift check asks the installed CLIs for options that are really there, and both are marked checked', () => {
  for (const o of REQUIRED.codex) assert.ok(codex.options.has(o) || codex.commands.has(o), `codex ${o}`);
  for (const o of REQUIRED.gemini) assert.ok(gemini.options.has(o), `gemini ${o}`);
  assert.equal(ARGS_VERIFIED.codex, true);
  assert.equal(ARGS_VERIFIED.gemini, true);
});
