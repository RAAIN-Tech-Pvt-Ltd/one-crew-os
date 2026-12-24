import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { holdersOf, portsIn } from '../src/core/ports.ts';
import { isAlive } from '../src/core/proc.ts';
import { execute } from '../src/ui/commands.ts';
import { newScope } from '../src/ui/scope.ts';
import { waitGone } from './helpers.ts';

test('ports come from what the project said, and a refused one is told apart', () => {
  assert.deepEqual(portsIn(['api on http://localhost:3000', 'Error: listen EADDRINUSE: address already in use 127.0.0.1:4173', 'time 12:30']), { taken: 4173, all: [3000, 4173] });
  assert.deepEqual(portsIn(['no ports here']), { taken: null, all: [] });
});

test('free on a project tab finds its port, shows the holder, and stops it only after a yes', async (t) => {
  const child = spawn(process.execPath, ['-e', "require('net').createServer().listen(0,'127.0.0.1',function(){console.log(this.address().port)});setTimeout(()=>{},60000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => { child.kill(); });
  const port = Number(await new Promise<string>((r) => child.stdout.once('data', (d) => r(String(d).trim()))));
  assert.ok((await holdersOf(port)).some((h) => h.pid === child.pid));
  const lines = [`Error: listen EADDRINUSE: address already in use 127.0.0.1:${port}`];
  const status = { projects: [{ name: 'repo' }], entries: [], daemon: { pid: 1 } };
  const client = { call: async (m: string) => (m === 'status' ? status : m === 'logs' ? lines : []) };
  const said: string[] = [];
  const scope = newScope();
  scope.active = 'repo';
  const ctx = (answer: string) => ({ client: client as never, out: (x: string) => { said.push(x); }, interactive: true, json: false, ask: async () => answer, scope });
  await execute('free', ctx('n'));
  assert.ok(isAlive(child.pid!), 'a no leaves it running');
  assert.match(said.join('\n'), new RegExp(`port ${port} is held by pid ${child.pid}`));
  await execute('free', ctx('y'));
  await waitGone(child.pid!, 'holder stopped');
});

test('a project with several ports asks which one', async () => {
  const client = { call: async (m: string) => (m === 'status' ? { projects: [{ name: 'api' }], entries: [], daemon: { pid: 1 } } : m === 'logs' ? ['http://localhost:3000', 'http://localhost:3001'] : []) };
  const said: string[] = [];
  await execute('free api', { client: client as never, out: (x) => { said.push(x); }, interactive: true, json: false, ask: null });
  assert.match(said.join('\n'), /several ports: 3000, 3001\. Say which: free 3000/);
});
