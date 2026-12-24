import './own-home.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addChoices, choiceLines, openSignIn, pickChoice, signInWindow } from '../src/core/agentpane/connect.ts';
import { runDash } from '../src/ui/dash.ts';
import { captureStdout } from './helpers.ts';

process.env.ONECREW_AGENTS = 'none';

test('every provider is offered, by number or name, those that take another account first', () => {
  const choices = addChoices();
  assert.deepEqual(choices.filter((c) => c.adds).map((c) => c.id).sort(), ['claude', 'codex', 'gemini', 'opencode']);
  assert.ok(choices.some((c) => c.id === 'copilot' && !c.adds && /agent start copilot/.test(c.note)));
  assert.equal(pickChoice('1', choices), choices[0]);
  assert.equal(pickChoice('OpenCode', choices)?.id, 'opencode');
  assert.equal(pickChoice('0', choices), undefined);
  assert.ok(choiceLines(choices).length <= 9, 'the whole offer fits the message area');
  for (const c of choices) assert.ok(choiceLines(choices).join('\n').includes(`${choices.indexOf(c) + 1}. ${c.name}`), c.id);
});

test('a provider without a tab opens its sign-in in a window, only when it is installed', async () => {
  const started: string[][] = [];
  assert.match(await openSignIn('copilot', async () => '/x/copilot', (cmd, args) => { started.push([cmd, ...args]); }), /opened in a new window/);
  assert.match(started[0]!.join(' '), /copilot/);
  assert.match(await openSignIn('copilot', async () => null, () => { throw new Error('started'); }), /not installed/);
  assert.throws(() => signInWindow('x&calc', [], 'win32'), /cannot be started/);
});

test('account add with no provider asks on Home, at the product prompt', async () => {
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 150));
  const status = { root: '/w', git: null, repos: [], projects: [], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };
  try {
    const done = runDash({ call: async () => status, onEvent: () => () => undefined } as never, { run: async () => undefined });
    await wait();
    for (const key of 'account add') process.stdin.emit('keypress', key, { name: key });
    written.length = 0;
    process.stdin.emit('keypress', undefined, { name: 'return' });
    await wait();
    const screen = written.join('');
    assert.match(screen, /\[ Inbox \]/);
    assert.match(screen, /Which provider\?[\s\S]*Claude Code[\s\S]*provider number or name/);
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await wait();
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); }
});
