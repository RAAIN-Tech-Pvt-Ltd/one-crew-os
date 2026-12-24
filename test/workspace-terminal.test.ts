// The workspace terminal reaches the agents and the monitoring views, and the installer ends in a set-up project.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentVerb } from '../src/core/agents/cli.ts';
import { Client } from '../src/core/daemon/client.ts';
import { execute } from '../src/ui/commands.ts';
import type { Ctx } from '../src/ui/commands.ts';
import { waitFor } from './helpers.ts';

const HERE = join(import.meta.dirname, '..');

function project(): { root: string; web: string } {
  const root = mkdtempSync(join(tmpdir(), 'onecrew terminal '));
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-terminal-home-'));
  execFileSync('git', ['init', '-q', root]);
  mkdirSync(join(root, 'web'));
  writeFileSync(join(root, 'package.json'), '{"scripts":{"test":"node -e 0"}}');
  writeFileSync(join(root, 'web', 'package.json'), '{"scripts":{"dev":"node -e 0"}}');
  return { root, web: join(root, 'web') };
}

const freePort = (): Promise<number> => new Promise((done) => {
  const s = createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); });
});

test('agent start opens the agent\'s own CLI in the named project, and says how to install a missing one', async () => {
  const p = project();
  const runs: { args: string[]; cwd: string; agent: string | undefined }[] = [];
  const said: string[] = [];
  // Any program on PATH stands in for the vendor CLI.
  const io = { out: (t: string) => said.push(t), env: { ...process.env, ONECREW_AGENT_CLAUDE_COMMAND: 'node', ONECREW_AGENT_GEMINI_COMMAND: 'no-such-gemini' }, run: async (_f: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => { runs.push({ args, cwd, agent: env.ONECREW_AGENT }); return 0; } };
  assert.equal(await runAgentVerb(['agent', 'start', 'claude', 'web'], false, p.root, io), 0);
  assert.equal(runs[0]?.cwd.toLowerCase(), p.web.toLowerCase());
  assert.equal(runs[0]?.agent, 'claude');
  assert.equal(await runAgentVerb(['agent', 'start', 'gemini'], false, p.root, io), 1);
  assert.match(said.join('\n'), /Gemini CLI is not installed\. Install it:/);
  assert.equal(await runAgentVerb(['agent', 'start', 'claude', 'nope'], false, p.root, io), 2);
  assert.equal(runs.length, 1);
});

test('the console reaches agents and usage, and monitor serves the dashboard as a job it can stop', async () => {
  const p = project();
  const client = await Client.open(p.root);
  const said: string[] = [];
  const ctx: Ctx = { client, out: (t) => said.push(t), interactive: false, json: false, ask: null };
  try {
    await execute('agent', ctx);
    await execute('usage report', ctx);
    await execute('agent start claude', ctx);
    const text = said.join('\n');
    assert.ok(!text.includes('unknown command'), text);
    assert.match(text, /Claude Code[\s\S]*No usage recorded[\s\S]*needs the terminal/);

    const port = await freePort();
    await execute(`monitor usage --port ${port}`, ctx);
    const page = await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/`)).text(), 'the dashboard to answer');
    assert.match(page, /crew usage/);
    await execute('monitor stop', ctx);
    assert.match(said.join('\n'), /stopped monitor:dashboard/);
  } finally {
    await client.call('shutdown', { stopServices: true }).catch(() => undefined);
    client.close();
  }
});

test('the installer sets a project up from start to finish', () => {
  const p = project();
  const r = spawnSync(process.execPath, [join(HERE, 'scripts', 'setup', 'install.mjs'), '--folder', p.root, '--yes', '--no-link', '--no-open'], { encoding: 'utf8', env: { ...process.env }, timeout: 120_000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Step 5 of 5/);
  const launcher = process.platform === 'win32' ? 'onecrew-deck.cmd' : process.platform === 'darwin' ? 'onecrew-deck.command' : 'onecrew-deck.desktop';
  assert.ok(existsSync(join(p.root, launcher)));
  assert.ok(existsSync(join(HERE, 'scripts', 'setup', 'install.mjs')), 'the step-by-step installer the one-line install runs');
});
