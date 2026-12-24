import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { Client } from '../src/core/daemon/client.ts';
import { workspacePaths } from '../src/core/paths.ts';
import type { EntryView, StatusView } from '../src/core/protocol.ts';
import { execute } from '../src/ui/commands.ts';
import { runConsole } from '../src/ui/repl.ts';
import { captureStdout, makeWorkspace, opt, sleep, waitFor, waitGone } from './helpers.ts';
import type { Fixture } from './helpers.ts';

// The agents signed in on the machine running the tests would add tabs of their own.
process.env.ONECREW_AGENTS = 'none';

describe('auto-start belongs to the first console open of a session', () => {
  let fx: Fixture;
  let client: Client;

  const entries = async (): Promise<EntryView[]> => (await client.call<StatusView>('status')).entries;
  const running = async (): Promise<string[]> => (await entries()).filter((e) => e.state === 'running').map((e) => e.name);
  const decide = () => client.call<{ start: boolean; reason: string }>('initialAutoStart');
  const run = (line: string) => execute(line, { client, out: () => undefined, interactive: false, json: false, ask: null, quit: () => undefined });
  const restartDaemon = async () => {
    const pid = client.daemonPid;
    client.close();
    process.kill(pid);
    await waitGone(pid, 'daemon gone');
    client = await Client.open(fx.root);
  };
  const down = async () => {
    const pid = client.daemonPid;
    await run('down');
    client.close();
    await waitGone(pid, 'daemon gone after down');
    client = await Client.open(fx.root);
  };

  before(async () => {
    fx = makeWorkspace();
    client = await Client.open(fx.root);
    await client.call('config', { action: 'set', key: 'autoStart', value: 'api' });
    // The fixture's runner asks which device; answered up front so the automatic start needs nobody.
    await client.call('config', { action: 'set', key: 'startOptions.api', value: opt('device', 'a').join(' ') });
  });
  after(async () => {
    client.close();
    await fx.cleanup();
  });

  test('entering and leaving the deck twice starts each project at most once', async () => {
    const calls: string[] = [];
    const spy = new Proxy(client, {
      get(target, prop) {
        if (prop === 'call') return (method: string, params?: unknown) => { calls.push(method); return target.call(method, params); };
        const v = Reflect.get(target, prop) as unknown;
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const said: string[] = [];
    const release = captureStdout(said);
    const key = (str: string | undefined, k: object) => process.stdin.emit('keypress', str, k);
    const times = (mark: string) => said.join('').split(mark).length - 1;
    const type = (line: string) => { for (const c of line) key(c, { name: c }); key('\r', { name: 'return' }); };
    try {
      const done = runConsole(spy, { autoDash: false });
      await waitFor(async () => (await running()).includes('api'), 'api started by the first open');
      for (let i = 0; i < 2; i++) {
        await sleep(500);
        type('deck');
        // Keys sent before the screen is up are lost, so wait for what it writes, not for a length of time.
        await waitFor(async () => times('[?1049h') > i, 'the deck opened');
        key(undefined, { name: 'escape' });
        await waitFor(async () => times('[?1049l') > i, 'the deck closed');
      }
      await sleep(700);
      type('quit');
      await done;
    } finally { type('quit'); release(); process.stdin.pause(); }
    assert.equal(said.filter((t) => t.includes('starting automatically')).length, 1);
    assert.equal(calls.filter((m) => m === 'start').length, 1, calls.join(' '));
    assert.deepEqual(await running(), ['api']);
  });

  test('clear leaves the running set unchanged', async () => {
    const before = (await entries()).map((e) => [e.name, e.state, e.pid]);
    const release = captureStdout([]);
    try { await run('clear'); } finally { release(); }
    assert.deepEqual((await entries()).map((e) => [e.name, e.state, e.pid]), before);
  });

  test('a daemon restart starts nothing, and neither does the next open', async () => {
    await run('stop api');
    await restartDaemon();
    const d = await decide();
    assert.equal(d.start, false);
    assert.match(d.reason, /already open/);
    assert.deepEqual(await running(), []);
  });

  test('down ends the session, so the next open auto-starts again, once, even with earlier runs recorded', async () => {
    await down();
    assert.ok((await entries()).length > 0, 'the earlier run is still recorded');
    assert.equal((await decide()).start, true);
    assert.equal((await decide()).start, false);
    await down();
    assert.equal((await decide()).start, true);
    await restartDaemon();
    assert.equal((await decide()).start, false, 'an open that started nothing still counts');
    assert.match(readFileSync(workspacePaths(fx.root).daemonLog, 'utf8'), /auto-start no: this session is already open/);
  });
});
