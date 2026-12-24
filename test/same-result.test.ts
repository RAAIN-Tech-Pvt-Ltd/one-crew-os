import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Client } from '../src/core/daemon/client.ts';
import type { StatusView } from '../src/core/protocol.ts';
import { execute, type Ctx } from '../src/ui/commands.ts';
import { makeWorkspace, opt, waitFor } from './helpers.ts';
import type { Fixture } from './helpers.ts';

describe('the console and the deck give the same result', () => {
  let fx: Fixture;
  let client: Client;

  before(async () => {
    fx = makeWorkspace();
    client = await Client.open(fx.root);
  });
  after(async () => {
    client.close();
    await fx.cleanup();
  });

  const web = async () => (await client.call<StatusView>('status')).entries.find((e) => e.name === 'web')?.state;

  // The two screens differ only in what they pass: the console opens the deck after a start, the deck does not.
  const screens: Record<string, Partial<Ctx>> = {
    console: { onStarted: () => undefined, runAttached: async () => undefined },
    deck: { onStarted: undefined, runAttached: async () => undefined },
  };

  test('start, status and stop say and do the same from either', async () => {
    const seen: Record<string, string[]> = {};
    for (const [screen, extra] of Object.entries(screens)) {
      const said: string[] = [];
      const ctx: Ctx = { client, out: (t) => { said.push(t); }, interactive: true, json: false, ask: async () => '1', ...extra };
      await execute(`start web ${opt('device', 'a').join(' ')}`, ctx);
      await waitFor(async () => (await web()) === 'running', `web running from the ${screen}`);
      const before = said.length;
      await execute('status --json', { ...ctx, json: true });
      const states = (JSON.parse(said.splice(before).join('\n')) as StatusView).entries.map((e) => `${e.name}:${e.state}`);
      await execute('stop web', ctx);
      await waitFor(async () => (await web()) === 'stopped', `web stopped from the ${screen}`);
      seen[screen] = [...said.map((l) => l.replace(/\(.*\)/, '')), ...states];
    }
    assert.deepEqual(seen.deck, seen.console);
  });
});
