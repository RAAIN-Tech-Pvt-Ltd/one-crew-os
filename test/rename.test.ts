import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Client } from '../src/core/daemon/client.ts';
import type { StatusView } from '../src/core/protocol.ts';
import { execute } from '../src/ui/commands.ts';
import { newScope } from '../src/ui/scope.ts';
import { makeWorkspace, opt, waitFor } from './helpers.ts';
import type { Fixture } from './helpers.ts';

describe('renaming a project', () => {
  let fx: Fixture;
  let client: Client;
  const scope = newScope();
  const run = async (line: string) => { const said: string[] = []; await execute(line, { client, out: (t) => { said.push(t); }, interactive: true, json: false, ask: null, scope }); return said.join('\n'); };
  const status = () => client.call<StatusView>('status');

  before(async () => { fx = makeWorkspace(); client = await Client.open(fx.root); });
  after(async () => { client.close(); await fx.cleanup(); });

  test('the new name is shown and taken everywhere, settings follow, and the first name brings it back', async () => {
    await client.call('config', { action: 'set', key: 'autoStart', value: 'web' });
    await run('use web');
    assert.match(await run('rename web storefront'), /renamed web to storefront/);
    assert.equal(scope.active, 'storefront');
    const s = await status();
    assert.deepEqual(s.projects.map((p) => p.name).sort(), ['api', 'mobile', 'storefront']);
    assert.deepEqual(s.autoStart, ['storefront']);
    await run(`start ${opt('device', 'a').join(' ')}`);
    await waitFor(async () => (await status()).entries.some((e) => e.name === 'storefront' && e.state === 'running'), 'storefront running');
    await assert.rejects(run('rename storefront shop'), /is running; stop it first/);
    await run('stop');
    await assert.rejects(run('rename storefront api'), /already a project/);
    await assert.rejects(run('rename storefront home'), /not a usable name/);
    await run('projects rename storefront web');
    assert.ok((await status()).projects.some((p) => p.name === 'web'));
  });
});
