import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { subcommand, type Runner } from '../src/core/agentpane/inside.ts';
import { AgentPane, vendorArgs } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-ws-'));
  const pane = new AgentPane(root, new PaneStore(root, mkdtempSync(join(tmpdir(), 'crew-home-'))));
  return { pane, client: { root, call: async () => ({ entries: [] }) } as never };
};
const noWindow = () => assert.fail('no window');

test('a claude command is asked in the conversation, with its value', async () => {
  const { pane, client } = setup();
  const s = pane.current('claude', 'claude');
  for (const line of ['/config autoCompact=false', '/hooks list', '/compact keep the plan']) {
    await pane.handle(line, 'claude', 'claude', client, noWindow, () => assert.fail('no subcommand'));
    assert.equal(pane.store.take(s.id), line);
  }
});

test('signing in runs behind the tab: its output is shown, and an answer reaches it without being written down', async () => {
  const { pane, client } = setup();
  const sent: string[] = [];
  let end: (code: number) => void = () => undefined;
  const asked: string[][] = [];
  const run: Runner = (_p, args, _c, _e, said) => {
    asked.push(args);
    said(['open https://example.invalid/sign-in, then paste the code']);
    return { send: (l) => sent.push(l), stop: () => end(130), done: new Promise((r) => { end = r; }) };
  };
  await pane.handle('/login', 'claude', 'claude', client, noWindow, run);
  await pane.handle('abc-123', 'claude', 'claude', client, noWindow, run);
  assert.deepEqual(asked, [['auth', 'login']]);
  assert.deepEqual(sent, ['abc-123']);
  const s = pane.current('claude', 'claude');
  const text = pane.store.transcript(s.id).join('\n');
  assert.match(text, /paste the code/);
  assert.doesNotMatch(text, /abc-123/);
  assert.equal(await pane.handle('home', 'claude', 'claude', client, noWindow, run), null);
  end(0);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(pane.store.transcript(s.id).at(-1), '-- done');
});

test('a command only a full screen can draw is explained in the tab, and nothing opens', async () => {
  const { pane, client } = setup();
  const answer = await pane.handle('/theme', 'gemini', 'gemini', client, noWindow, () => assert.fail('nothing runs'));
  assert.match(answer!, /cannot run inside this tab/);
  assert.deepEqual(subcommand('codex', '/mcp', []), ['mcp', 'list']);
  assert.deepEqual(subcommand('codex', '/login', []), ['login']);
  assert.equal(subcommand('gemini', '/login', []), null);
  assert.deepEqual(vendorArgs('claude', undefined, 'abc'), ['--resume', 'abc']);
});
