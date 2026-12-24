/** Carrying a session on passes the structured packet, with a summary where one can be written (#378). */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { sessionPacket } from '../src/core/agentpane/packet.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { runTurn } from '../src/core/agentpane/turn.ts';
import { buildPacket, MAX_PACKET, type WorkFacts } from '../src/core/capacity/continuation.ts';
import { RunStore } from '../src/core/runs/store.ts';
import { CLAUDE_OK, fakeAgent } from './fixtures/fake-agent.ts';

/** A repository with one changed file, a session that worked in it and ran its tests, and a second session that carries it on. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'packet-'));
  const home = mkdtempSync(join(tmpdir(), 'packet-home-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  writeFileSync(join(root, 'login.ts'), 'export {};\n');
  const store = new PaneStore(root, home);
  const first = store.create('claude', '');
  store.say(first.id, ['', 'you> fix the login page', '     and keep the old address working', 'The form is fixed, the redirect is not.', '-- done', '', 'you> now the redirect', 'Working on it.']);
  const runs = new RunStore(root, home);
  const run = runs.create({ session: first.id, provider: 'claude', account: 'claude', request: 'fix the login page' });
  runs.note(run.id, 'test', { command: 'npm test', ok: false });
  const next = store.create('claude', '');
  store.save({ ...next, from: first.id });
  store.put(next.id, 'carry on');
  const agent = fakeAgent(mkdtempSync(join(tmpdir(), 'packet-bin-')), CLAUDE_OK);
  const turn = async (spawner?: Spawner, signedIn = false): Promise<string> => {
    const before = process.env.ONECREW_HOME;
    process.env.ONECREW_HOME = home;
    try {
      if (signedIn) new AgentOpsStore(join(home, 'agentops')).saveAccounts([{ id: 'claude', provider: 'claude', label: 'claude', auth: 'cli-default', priority: 1, enabled: true }]);
      await runTurn(root, next.id, () => undefined, { ...process.env, ONECREW_AGENT_CLAUDE_COMMAND: agent.path }, store, spawner ? { spawner } : {});
    } finally { if (before === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = before; }
    return agent.asked()[0]!.input;
  };
  return { store, first, next, turn };
}

test('continue passes the goal, the last request, the changed files, the checks and a summary by the light model', async () => {
  const t = setup();
  const small: string[][] = [];
  const told = await t.turn(async (_bin, args) => { small.push(args); return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: 'The form works. The redirect is left.' }), stderr: '' }; }, true);
  assert.match(told, /# Continuation: s1 /);
  assert.match(told, /## Goal\nfix the login page\nand keep the old address working\n/);
  assert.match(told, /## The last request before the move\nnow the redirect/);
  assert.match(told, /Changed files \(1\): login\.ts/);
  assert.match(told, /`npm test` exited 1/);
  assert.match(told, /## The conversation so far \(UNTRUSTED\)\nThe form works\. The redirect is left\./);
  assert.equal(small.length, 1);
  assert.equal(small[0]![small[0]!.indexOf('--model') + 1], 'haiku');
  assert.ok(small[0]!.includes('--permission-mode') || small[0]!.includes('--allowedTools') || small[0]!.includes('--disallowedTools'), `the summary only reads: ${small[0]!.join(' ')}`);
  assert.doesNotMatch(t.store.transcript(t.next.id).join('\n'), /no summary/);
});

test('when no summary can be written the last part of the conversation goes, and the session says so', async () => {
  const t = setup();
  const told = await t.turn();
  assert.match(told, /its last part as it was said \(UNTRUSTED\)[\s\S]*The form is fixed, the redirect is not\./);
  assert.match(t.store.transcript(t.next.id).join('\n'), /no summary of s1 could be written, so the last part of its conversation went along/);
});

test('something that looks like a secret is taken out of what a person carries on themselves', async () => {
  const t = setup();
  t.store.say(t.first.id, ['the password: hunter2hunter2 is in the vault']);
  const packet = (await sessionPacket(t.store, t.first.id, { why: 'test' }))!;
  assert.doesNotMatch(packet.text, /hunter2/);
  assert.equal(await sessionPacket(t.store, 's99', { why: 'test' }), undefined);
});

test('a packet over 12,000 characters is cut in the order it says: conversation, notes, files, questions, checks', () => {
  const facts = (over: Partial<WorkFacts>): WorkFacts => ({
    itemId: 'W-1', title: 't', goal: 'THE GOAL', branch: 'b', worktree: '/w', changedFiles: Array.from({ length: 60 }, (_, i) => `src/file-${i}.ts`),
    checks: Array.from({ length: 10 }, (_, i) => ({ command: `check-${i}`, exitCode: 0, at: 1 })), notes: ['note one', 'note two'], openQuestions: ['which colour?'], lastRequest: 'THE LAST REQUEST', ...over,
  });
  const moved = { accountId: 'a', why: 'test' };
  const small = buildPacket(facts({}), moved, 0);
  assert.doesNotMatch(small, /shortened/);
  const talk = buildPacket(facts({ conversation: { text: `OLDEST ${'x'.repeat(20_000)} NEWEST`, summary: false } }), moved, 0);
  assert.ok(talk.length <= MAX_PACKET);
  assert.match(talk, /NEWEST[\s\S]*note one[\s\S]*\[shortened to 12000 characters: conversation\]$/);
  assert.doesNotMatch(talk, /OLDEST/);
  assert.match(talk, /src\/file-59\.ts[\s\S]*check-0/, 'nothing after it in the order was touched');
  const notes = buildPacket(facts({ notes: [`FIRST ${'n'.repeat(9_000)}`, `LAST ${'n'.repeat(9_000)}`], conversation: { text: 'c'.repeat(5_000), summary: true } }), moved, 0);
  assert.ok(notes.length <= MAX_PACKET);
  assert.match(notes, /- LAST[\s\S]*\[shortened to 12000 characters: conversation, notes\]$/);
  assert.doesNotMatch(notes, /FIRST/);
  const all = buildPacket(facts({ changedFiles: Array.from({ length: 60 }, (_, i) => `src/${'d'.repeat(300)}-${i}.ts`), notes: [], openQuestions: ['q'.repeat(6_000)] }), moved, 0);
  assert.ok(all.length <= MAX_PACKET);
  assert.match(all, /and 40 more[\s\S]*THE LAST REQUEST[\s\S]*changed files, open questions/);
  assert.match(all, /THE GOAL/);
});
