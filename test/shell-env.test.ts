import { test } from 'node:test';
import { Client } from '../src/core/daemon/client.ts';
import { execute } from '../src/ui/commands.ts';
import { newScope } from '../src/ui/scope.ts';
import { makeWorkspace, waitFor } from './helpers.ts';

test('a command run with ! has the person\'s PATH and environment', async () => {
  const fx = makeWorkspace();
  const client = await Client.open(fx.root);
  process.env.ONECREW_PROBE = 'carried';
  try {
    const scope = newScope();
    scope.active = 'web';
    await execute('!node -e "console.log(Boolean(process.env.PATH || process.env.Path), process.env.ONECREW_PROBE)"', { client, out: () => undefined, interactive: true, json: false, ask: null, scope });
    await waitFor(async () => (await client.call<string[]>('logs', { name: 'web:sh', n: 20 })).some((l) => l.includes('true carried')), 'the environment in the output');
  } finally {
    delete process.env.ONECREW_PROBE;
    client.close();
    await fx.cleanup();
  }
});
