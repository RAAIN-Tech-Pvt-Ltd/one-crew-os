// Every way an agent can misbehave over the protocol ends as it should, and is never reported as done.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { runTask } from '../src/core/acp/run.ts';
import type { TaskOptions } from '../src/core/acp/run.ts';

const AGENT = join(process.cwd(), 'test', 'fixtures', 'acp-agent.mjs');

async function go(mode: string, extra: Partial<TaskOptions> = {}) {
  const said: string[] = [];
  const result = await runTask({
    file: process.execPath, args: [AGENT, mode], cwd: process.cwd(), env: process.env, prompt: 'add a button',
    out: (l) => said.push(l), input: null, ...extra,
  });
  return { result, text: said.join('\n') };
}

/** Answers once the question is on screen, not after a guessed delay; askMs ends the test if it never is. */
async function answering(line: string) {
  const input = new PassThrough();
  const said: string[] = [];
  const result = await runTask({
    file: process.execPath, args: [AGENT, 'permission'], cwd: process.cwd(), env: process.env, prompt: 'p', input, askMs: 60_000,
    out: (l) => { said.push(l); if (l.startsWith('answer with the number')) setImmediate(() => input.write(line)); },
  });
  return { result, text: said.join('\n') };
}

test('a normal turn shows what the agent did and ends as done', async () => {
  const { result, text } = await go('ok');
  assert.deepEqual([result.outcome, result.stopReason, result.toolCalls], ['done', 'end_turn', 1]);
  assert.match(text, /standin 1\.0 connected/);
  assert.match(text, /> Edit app\.ts\n {2}done: Edit app\.ts/);
  assert.match(text, /done: add a button/);
});

test('a missing program and an old protocol say what to do, without hanging', async () => {
  const missing = await go('ok', { file: 'no-such-agent-program' });
  assert.equal(missing.result.outcome, 'failed');
  assert.match(missing.text, /could not start the agent/);
  const old = await go('old');
  assert.equal(old.result.stopReason, 'version');
  assert.match(old.text, /onecrew agent start/);
});

test('an agent that wants a sign-in says so', async () => {
  const { result, text } = await go('auth');
  assert.equal(result.stopReason, 'auth');
  // What Gemini CLI 0.71.1 answers when it has no key.
  assert.equal((await go('nokey')).result.stopReason, 'auth');
  assert.match(text, /onecrew agent login/);
});

test('no answer on start is a timeout, and the agent is ended', async () => {
  const { result, text } = await go('silent', { limits: { startMs: 600 } });
  assert.equal(result.stopReason, 'timeout');
  assert.match(text, /no answer to initialize/);
});

test('a crash mid-turn is interrupted, never done', async () => {
  const { result, text } = await go('crash');
  assert.equal(result.outcome, 'failed');
  assert.match(text, /interrupted: the agent stopped \(exit 9\)/);
  assert.doesNotMatch(text, /^finished/m);
});

test('junk is dropped and counted, and a flood of it ends the agent', async () => {
  const huge = await go('huge', { limits: { maxLine: 2000 } });
  assert.equal(huge.result.outcome, 'done');
  assert.match(huge.text, /1 line\(s\) from the agent were not protocol messages/);
  const flood = await go('flood', { limits: { maxJunk: 10 } });
  assert.equal(flood.result.stopReason, 'junk');
  assert.equal(flood.result.outcome, 'failed');
});

test('a turn over its time is cancelled; an agent that ignores the cancel is ended', async () => {
  const polite = await go('hang', { timeoutMs: 400 });
  assert.deepEqual([polite.result.outcome, polite.result.stopReason], ['stopped', 'cancelled'], polite.text);
  const deaf = await go('deaf', { timeoutMs: 400, limits: { cancelMs: 400 } });
  assert.equal(deaf.result.stopReason, 'timeout');
  assert.equal(deaf.result.outcome, 'failed');
});

test('permission is refused when nobody can answer, and is the person\'s choice when they can', async () => {
  const alone = await go('permission');
  assert.match(alone.text, /refused: nobody can answer/);
  assert.match(alone.text, /outcome \{"outcome":"selected","optionId":"no"\}/);

  const answered = await answering('1\n');
  assert.match(answered.text, /Delete the database/);
  assert.match(answered.text, /outcome \{"outcome":"selected","optionId":"yes"\}/);

  assert.match((await answering('sure why not\n')).text, /outcome \{"outcome":"selected","optionId":"no"\}/, 'an unclear answer refuses');

  const quiet = new PassThrough();
  assert.match((await go('permission', { input: quiet, askMs: 300 })).text, /"optionId":"no"/, 'no answer refuses');
});

test('files the client never offered are refused, and secrets are kept out of the log', async () => {
  assert.match((await go('fs')).text, /refused -32601/);
  const secret = await go('secret');
  assert.doesNotMatch(secret.text, /ABCDEFGHIJKLMNOP/);
  assert.match(secret.text, /left out/);
  assert.match(secret.text, /plain line/);
});
