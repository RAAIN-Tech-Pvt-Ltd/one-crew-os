import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RULES_HELP, rulesCommand } from '../src/core/agentpane/rules-cli.ts';
import { addRule, changeSet, rules, rulesBlock, rulesFor, sessionKey, sessionRules, type Receiver } from '../src/core/agentpane/rules.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { runTurn } from '../src/core/agentpane/turn.ts';
import { RunStore } from '../src/core/runs/store.ts';

const temp = (): string => mkdtempSync(join(tmpdir(), 'crew-rules-'));
const ids = (home: string, who: Receiver): string[] => rulesFor(home, who).map((a) => a.rule.id).sort();

test('each rule reaches exactly the sessions its targets name', () => {
  const home = temp();
  const repoA = temp(); const repoB = temp();
  const s = (repo: string, id: string, agent: string, account: string): Receiver => ({ session: sessionKey(repo, id), repo, agent, account });
  const a1 = s(repoA, 's1', 'claude', 'work');
  const a2 = s(repoA, 's2', 'codex', 'home');
  const a3 = s(repoA, 's3', 'gemini', 'work');
  const b1 = s(repoB, 's1', 'claude', 'home');
  addRule(home, { text: 'everyone' });                                                          // R-1
  addRule(home, { text: 'claude only', targets: { agent: ['claude'] } });                       // R-2
  addRule(home, { text: 'claude or codex', targets: { agent: ['claude', 'codex'] } });          // R-3
  addRule(home, { text: 'work account', targets: { account: ['work'] } });                      // R-4
  addRule(home, { text: 'two accounts', targets: { account: ['work', 'home'] } });              // R-5
  addRule(home, { text: 'repo A', targets: { repo: [repoA] } });                                // R-6
  addRule(home, { text: 'claude in repo A', targets: { repo: [repoA], agent: ['claude'] } });   // R-7
  addRule(home, { text: 's1 of repo A', targets: { session: [sessionKey(repoA, 's1')] } });     // R-8
  addRule(home, { text: 's2 and s3 of A', targets: { session: [sessionKey(repoA, 's2'), sessionKey(repoA, 's3')] } }); // R-9
  assert.deepEqual(ids(home, a1), ['R-1', 'R-2', 'R-3', 'R-4', 'R-5', 'R-6', 'R-7', 'R-8']);
  assert.deepEqual(ids(home, a2), ['R-1', 'R-3', 'R-5', 'R-6', 'R-9']);
  assert.deepEqual(ids(home, a3), ['R-1', 'R-4', 'R-5', 'R-6', 'R-9']);
  assert.deepEqual(ids(home, b1), ['R-1', 'R-2', 'R-3', 'R-5'], 'session s1 of another repository is a different session');
  // The more specific comes first, so it wins a conflict: session, then repository, account, agent, shared.
  assert.deepEqual(rulesFor(home, a1).map((a) => a.rule.id), ['R-8', 'R-7', 'R-6', 'R-5', 'R-4', 'R-3', 'R-2', 'R-1']);
});

test('a rule set switched off stops reaching its sessions, and only those sessions are told', () => {
  const home = temp(); const repo = temp();
  const inSet: Receiver = { session: sessionKey(repo, 's1'), repo, agent: 'claude', account: 'work' };
  const outside: Receiver = { session: sessionKey(repo, 's2'), repo, agent: 'codex', account: 'home' };
  addRule(home, { text: 'Use tabs' });
  addRule(home, { text: 'Do not push today', sets: ['release week'] });
  changeSet(home, 'release week', { targets: { agent: ['claude'] } });
  const first = { a: sessionRules(home, inSet, undefined), b: sessionRules(home, outside, undefined) };
  assert.match(first.a.text, /Do not push today/);
  assert.doesNotMatch(first.b.text, /Do not push today/, 'the set aims at Claude Code only');
  changeSet(home, 'release week', { on: false });
  const a = sessionRules(home, inSet, first.a.told);
  const b = sessionRules(home, outside, first.b.told);
  assert.match(a.text, /Withdrawn[\s\S]*R-2 Do not push today \(no longer applies to this session\)/);
  assert.equal(b.text, '', 'a session the set never reached is told nothing');
  changeSet(home, 'release week', { on: true });
  assert.match(sessionRules(home, inSet, a.told).text, /Your rules changed[\s\S]*Do not push today/);
});

test('an expired rule is no longer sent and is told as withdrawn', () => {
  const home = temp(); const repo = temp();
  const who: Receiver = { session: sessionKey(repo, 's1'), repo, agent: 'claude', account: 'claude' };
  const now = Date.parse('2026-12-13T10:00:00Z');
  assert.equal(rulesCommand(['add', 'Freeze the payments module', '--for', '2h'], repo, home, () => undefined, now), 0);
  const first = sessionRules(home, who, undefined, now);
  assert.deepEqual(first.sent, ['R-1']);
  const later = sessionRules(home, who, first.told, now + 3 * 3_600_000);
  assert.deepEqual(later.sent, []);
  assert.match(later.text, /Withdrawn[\s\S]*R-1 Freeze the payments module \(expired\)/);
  assert.equal(sessionRules(home, who, later.told, now + 4 * 3_600_000).text, '', 'withdrawn once');
});

test('a secret is refused, and rules are stored outside the repository, readable by their owner only', () => {
  const home = temp();
  const repo = temp();
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, 'a.txt'), 'x\n');
  const before = readdirSync(repo).sort();
  const lines: string[] = [];
  assert.equal(rulesCommand(['add', `use the key ghp_${'a'.repeat(36)}`], repo, home, (t) => lines.push(t)), 1);
  assert.match(lines.join('\n'), /looks like a secret/);
  assert.equal(rules(home).length, 0);
  assert.equal(rulesCommand(['add', 'Run the tests before every commit', '--repo'], repo, home, () => undefined), 0);
  sessionRules(home, { session: sessionKey(repo, 's1'), repo, agent: 'claude', account: 'claude' }, undefined);
  assert.deepEqual(readdirSync(repo).sort(), before, 'nothing is written into the repository');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }), '?? a.txt\n');
  if (process.platform !== 'win32') assert.equal(statSync(join(home, 'rules.json')).mode & 0o777, 0o600);
});

test('a turn tells the session its rules apart from the shared context, and the run records which', async () => {
  const root = temp(); const home = temp();
  const store = new PaneStore(root, home);
  store.note('the release is on Friday');
  const seen = join(root, 'seen.txt');
  const fake = join(root, 'fake.cjs');
  writeFileSync(fake, `let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{require('fs').appendFileSync(${JSON.stringify(seen)},t+'\\n=====\\n');console.log(JSON.stringify({type:'result',session_id:'abc'}))})`);
  const command = join(root, process.platform === 'win32' ? 'fake.cmd' : 'fake.sh');
  writeFileSync(command, process.platform === 'win32' ? `@node "${fake}"\r\n` : `#!/bin/sh\nexec node "${fake}"\n`, { mode: 0o755 });
  const env = { ...process.env, ONECREW_AGENT_CLAUDE_COMMAND: command, ONECREW_HOME: home };
  const s = store.create('claude', '');
  addRule(home, { text: 'Never push to main', targets: { agent: ['claude'] } });
  addRule(home, { text: 'Codex only', targets: { agent: ['codex'] } });
  store.put(s.id, 'hello');
  assert.equal(await runTurn(root, s.id, () => undefined, env, store), 0);
  const told = readFileSync(seen, 'utf8');
  assert.match(told, /^Your rules: [^\n]*\n1\. Never push to main \(R-1\)\n\nShared context of this repository[\s\S]*the release is on Friday/);
  assert.doesNotMatch(told, /Codex only/);
  // `rules show` prints exactly what was sent.
  const shown: string[] = [];
  rulesCommand(['show', s.id], root, home, (t) => shown.push(t));
  assert.ok(told.startsWith(`${shown[0]}\n\n`), shown[0]);
  assert.deepEqual(new RunStore(root, home).list().map((r) => r.rules), [['R-1']]);
  // Deleting the session forgets it in the rules aimed at it.
  addRule(home, { text: 'just this one', targets: { session: [sessionKey(root, s.id)] } });
  store.remove(s.id);
  assert.deepEqual(rules(home).map((r) => r.id), ['R-1', 'R-2']);
});

test('the commands list, show and change rules, warn at the size limit and say where rules are not delivered', () => {
  const home = temp(); const repo = temp();
  const run = (...a: string[]): { code: number; text: string } => { const l: string[] = []; const code = rulesCommand(a, repo, home, (t) => l.push(t)); return { code, text: l.join('\n') }; };
  assert.match(run('add', 'Use the work account for client A', '--account', 'work', '--set', 'client A', '--until', '2999-01-31').text, /R-1 added for account work, in set client A {2}until 2999-01-31/);
  assert.match(run('add', 'x', '--agent', 'cursor').text, /not an agent OneCrew starts sessions with/);
  assert.match(run('list').text, /R-1 {3}on {7}Use the work account for client A\n {8}account work; set client A {2}until 2999-01-31/);
  assert.match(run('set', 'list').text, /client A +on +everywhere; rules R-1/);
  assert.match(run('show', '--agent', 'claude', '--account', 'work').text, /1\. Use the work account for client A \(R-1\)[\s\S]*R-1: aimed at account, from set client A[\s\S]*about \d+ tokens[\s\S]*Not passed to `onecrew agent start`/);
  assert.match(run('show').text, /No rule reaches this session[\s\S]*a rule aimed at one is not shown/);
  assert.equal(run('off', 'R-1').code, 0);
  assert.match(run('list').text, /R-1 {3}off/);
  assert.equal(run('until', 'R-1', 'none').code, 0);
  assert.equal(run('edit', 'R-1', 'Use the work account').code, 0);
  assert.equal(run('remove', 'R-1').code, 0);
  assert.equal(rules(home).length, 0);
  for (let i = 0; i < 12; i++) addRule(home, { text: `rule number ${i} ${'x'.repeat(400)}` });
  assert.match(run('show', '--agent', 'claude', '--account', 'a').text, /Warning: R-\d+(, R-\d+)* not sent: the rules for one session are kept under 4000 characters/);
  assert.ok(rulesBlock(rulesFor(home, { session: '', repo, agent: 'claude', account: 'a' })).text.length <= 4000);
  assert.equal(run('nonsense').code, 2);
  assert.match(RULES_HELP, /onecrew rules add/);
});

test('onecrew agent start says that its rules are not passed to a session started that way', async () => {
  const home = temp(); const dir = temp();
  const bin = temp();
  if (process.platform === 'win32') writeFileSync(join(bin, 'codex.cmd'), '@echo off\r\necho codex 9.9.9-fake\r\n');
  else writeFileSync(join(bin, 'codex'), '#!/bin/sh\necho "codex 9.9.9-fake"\n', { mode: 0o755 });
  addRule(home, { text: 'Never push to main', targets: { agent: ['codex'] } });
  const { runAgentVerb } = await import('../src/core/agents/cli.ts');
  const lines: string[] = [];
  const before = process.env.PATH;
  process.env.PATH = `${bin}${process.platform === 'win32' ? ';' : ':'}${before ?? ''}`;
  try {
    const code = await runAgentVerb(['agent', 'start', 'codex', '--account', 'none'], false, dir, { out: (t) => lines.push(t), env: { PATH: process.env.PATH, ONECREW_HOME: home }, run: async () => 0 });
    assert.equal(code, 0, lines.join('\n'));
  } finally { process.env.PATH = before; }
  assert.match(lines.join('\n'), /Your rules \(R-1\) are not passed to OpenAI Codex started this way; sessions started in OneCrew receive them/);
});
