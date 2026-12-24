import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Client } from '../src/core/daemon/client.ts';
import type { StatusView } from '../src/core/protocol.ts';
import { execute } from '../src/ui/commands.ts';
import { makeWorkspace, opt, waitFor } from './helpers.ts';
import type { Fixture } from './helpers.ts';

describe('start, stop and restart with several targets', () => {
  let fx: Fixture;
  let client: Client;

  const running = async (): Promise<string[]> => (await client.call<StatusView>('status')).entries.filter((e) => e.state === 'running').map((e) => e.name).sort();
  const run = async (line: string, json = false): Promise<string> => {
    const said: string[] = [];
    await execute(line, { client, out: (t) => { said.push(t); }, interactive: false, json, ask: null });
    return said.join('\n');
  };

  before(async () => {
    fx = makeWorkspace();
    client = await Client.open(fx.root);
  });
  after(async () => {
    client.close();
    await fx.cleanup();
  });

  test('an unknown target among known ones changes nothing and names it', async () => {
    await assert.rejects(run('start web api nope'), /unknown project 'nope'/);
    await assert.rejects(run('stop web nope'), /unknown project 'nope'/);
    assert.deepEqual(await running(), []);
  });

  test('targets start in workspace order, with one result each', async () => {
    const results = JSON.parse(await run(`start web api ${opt('device', 'a').join(' ')}`, true)) as { ok: boolean; target: string; action: string }[];
    assert.deepEqual(results.map((r) => [r.target, r.ok, r.action]), [['api', true, 'start'], ['web', true, 'start']]);
    await waitFor(async () => (await running()).length === 2, 'both running');
  });

  test('starting what runs and stopping what stopped are no-ops that succeed', async () => {
    assert.match(await run('start web api'), /already running: api, web/);
    await run('stop web api');
    const again = JSON.parse(await run('stop web api', true)) as { ok: boolean; message: string }[];
    assert.deepEqual(again.map((r) => [r.ok, r.message]), [[true, 'not running'], [true, 'not running']]);
  });

  test('a target that cannot start fails the command after the others have run', async () => {
    const quiet = { client, out: () => undefined, interactive: false, json: false };
    // web is started once with its question answered, so a restart can reuse the answer; mobile has none.
    await execute('start web', { ...quiet, ask: async () => '1' });
    await run('stop web');
    await assert.rejects(execute('restart mobile web', { ...quiet, ask: null }), /restart failed for: mobile\. /);
    await waitFor(async () => (await running()).includes('web'), 'web started');
    await run('stop web');
  });
});
