import './own-home.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execute } from '../src/ui/commands.ts';
import { runDash, type DashIO } from '../src/ui/dash.ts';
import { captureStdout } from './helpers.ts';

// The agents signed in on the machine running the tests would add tabs of their own.
process.env.ONECREW_AGENTS = 'none';

const base = { root: '/x', git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], projects: [], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };

test('agent start runs attached where there is a terminal, and elsewhere names the command and the remedy', async () => {
  const said: string[] = [];
  const ran: string[][] = [];
  const ctx = { client: { root: '/x' } as never, out: (t: string) => { said.push(t); }, interactive: true, json: false, ask: null };
  await execute('agent start claude', { ...ctx, runAttached: async (_cmd, args) => { ran.push(args); } });
  assert.deepEqual(ran[0]?.slice(1), ['agent', 'start', 'claude']);
  assert.deepEqual(said, []);
  await execute('agent start claude', ctx);
  assert.match(said.join('\n'), /'agent start claude' needs the terminal[\s\S]*onecrew agent start claude/);
});

test('while a program is attached, the deck neither paints nor reads keys', async () => {
  const client = { call: async () => base, onEvent: () => () => undefined };
  const io: DashIO = { run: async () => undefined };
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 1200));
  const escape = () => process.stdin.emit('keypress', undefined, { name: 'escape' });
  let left = false;
  const deck = runDash(client as never, io).then((r) => { left = true; return r; });
  try {
    await wait();
    await io.suspend?.(async () => {
      written.length = 0;
      escape();
      await wait();
      assert.deepEqual(written, [], 'nothing is painted over the attached program');
      assert.equal(left, false, 'its keys do not drive the deck');
    });
    escape();
    assert.equal(await deck, 'leave');
  } finally { release(); process.stdin.pause(); }
});
