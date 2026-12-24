// A typed command is echoed with its state, its answer stays on its own tab, and a second line is not lost.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureStdout } from './helpers.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-notices-'));
process.env.ONECREW_AGENTS = 'none';
const { runDash } = await import('../src/ui/dash.ts');

test('a command shows on the tab it was typed on, from sent to finished', async () => {
  const status = {
    root: '/w', git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' },
    projects: [], entries: [],
  };
  const columns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
  const rows = Object.getOwnPropertyDescriptor(process.stdout, 'rows');
  Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 40, configurable: true });
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 300));
  const key = (c: string, k: object = { name: c }) => process.stdin.emit('keypress', c, k);
  const type = async (line: string) => { for (const c of line) key(c); key('\r', { name: 'return' }); await wait(); };
  const screen = async (): Promise<string> => {
    written.length = 0;
    key('', { name: 'l', ctrl: true });
    await wait();
    return written.join('').replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '\n');
  };
  let end: () => void = () => undefined;
  let say: (text: string) => void = () => undefined;
  const ran: string[] = [];
  const run = (line: string, out: (t: string) => void) => { ran.push(line); say = out; return new Promise<undefined>((r) => { end = () => r(undefined); }); };
  try {
    const done = runDash({ root: '/w', call: async (m: string) => (m === 'status' ? status : []), onEvent: () => () => undefined } as never, { run });
    await wait();
    await type('slow job');
    assert.match(await screen(), /\$ slow job · running \d+s/, 'sent, and still going');
    await type('second job');
    assert.deepEqual(ran, ['slow job']);
    assert.match(await screen(), /not sent yet: slow job is still running/);
    assert.match(await screen(), /second job/, 'the line stays typed');
    for (let i = 0; i < 'second job'.length; i++) key('', { name: 'backspace' });

    await type('tab git');
    say('only for home');
    await wait();
    assert.doesNotMatch(await screen(), /only for home|slow job/, 'another tab shows none of it');
    end();
    await wait();
    await type('home');
    const back = await screen();
    assert.match(back, /\$ slow job · finished/);
    assert.match(back, /only for home/);

    await type('tab git');
    await type('git status');
    say('on git');
    end();
    await wait();
    assert.match(await screen(), /\$ git status · finished[\s\S]*on git/, 'a tab with sections shows the command and its answer');
    key('', { name: 'escape' });
    key('', { name: 'escape' });
    await done;
  } finally {
    release();
    process.stdin.pause();
    for (const [name, was] of [['rows', rows], ['columns', columns]] as const) { if (was) Object.defineProperty(process.stdout, name, was); else delete (process.stdout as unknown as Record<string, unknown>)[name]; }
  }
});
