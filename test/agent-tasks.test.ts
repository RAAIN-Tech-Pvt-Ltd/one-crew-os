// Background agent tasks run as daemon jobs, two side by side on their own items; registry entries are shown before
// they are recorded and only recorded pinned.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { installPlan, installCommand, registryCommand } from '../src/core/agents/registry.ts';
import type { RegistryAgent } from '../src/core/agents/registry.ts';
import { agentTask } from '../src/core/agents/tasks.ts';
import { addTool, findTool } from '../src/core/agents/tools.ts';
import { Client } from '../src/core/daemon/client.ts';
import type { StatusView } from '../src/core/protocol.ts';
import { storeFor } from '../src/core/work/brief.ts';
import { addItem } from '../src/core/work/ops.ts';
import { makeWorkspace, waitFor } from './helpers.ts';

const AGENT = join(process.cwd(), 'test', 'fixtures', 'acp-agent.mjs');
const entry = join(process.cwd(), 'bin', 'onecrew.js');

test('two agents run side by side in the background, each on its own item, and answer through send', async () => {
  const fx = makeWorkspace();
  const client = await Client.open(fx.root);
  try {
    addTool({ id: 'asks', name: 'Asks', command: 'node', acp: [AGENT, 'permission'] }, fx.home);
    addTool({ id: 'works', name: 'Works', command: 'node', acp: [AGENT, 'ok'] }, fx.home);
    const store = storeFor(fx.root, null);
    const who = { session: 'test', agent: 'human' };
    const one = addItem(store, who, { title: 'Add a refund button' });
    const two = addItem(store, who, { title: 'Email a receipt' });
    const said: string[] = [];
    const io = { out: (t: string) => { said.push(t); }, env: { ...process.env }, entry };

    assert.equal(await agentTask(['asks', '--item', one.id], fx.root, io), 0, said.join('\n'));
    assert.equal(await agentTask(['works', 'extra detail', '--item', two.id], fx.root, io), 0, said.join('\n'));
    assert.equal(await agentTask(['asks', '--item', one.id], fx.root, io), 1, 'an item an agent holds is not taken twice');
    assert.equal(store.load().items[one.id]?.claim?.session, `agent:asks-${one.id.toLowerCase()}`, 'the refusal leaves the running task its item');

    const asking = `agent:asks-${one.id.toLowerCase()}`;
    const working = `agent:works-${two.id.toLowerCase()}`;
    const log = async (name: string) => (await client.call<string[]>('logs', { name, n: 100 })).join('\n');
    await waitFor(async () => (await log(asking)).includes('permission #1'), 'the question');
    const running = (await client.call<StatusView>('status')).entries.filter((e) => e.state === 'running').map((e) => e.name);
    assert.ok(running.includes(asking), running.join());
    await client.call('send', { project: asking, text: '1' });
    await waitFor(async () => (await log(asking)).includes('finished'), 'the answered agent to finish');
    assert.match(await log(asking), /outcome \{"outcome":"selected","optionId":"yes"\}/);
    await waitFor(async () => (await log(working)).includes('finished'), 'the other agent to finish');
    assert.match(await log(working), /done: Work item .*Email a receipt/);

    await waitFor(async () => Object.values(store.load().items).every((i) => !i.claim), 'both items released');
    assert.ok(Object.values(store.load().items).every((i) => i.status !== 'done'), 'never marked done on an agent\'s word');
    assert.match(readFileSync(store.itemPath(one.id), 'utf8'), /Asks done \(end_turn\)/);
  } finally {
    client.close();
    await fx.cleanup();
  }
});

test('a tool with no ACP mode says what to do instead', async () => {
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-task-'));
  const said: string[] = [];
  assert.equal(await agentTask(['claude', 'x'], process.cwd(), { out: (t) => { said.push(t); }, entry }), 1);
  assert.match(said.join('\n'), /no ACP mode.*agent start claude.*agent registry/s);
});

const entry1: RegistryAgent = { id: 'good', name: 'Good', version: '1.2.0', description: 'a good one', distribution: { npx: { package: '@acme/good-acp@1.2.0', args: ['--stdio'] } } };
const registry = (agents: RegistryAgent[]) => async () => JSON.stringify({ version: '1.0.0', agents });

test('only a pinned package with plain arguments is recorded', () => {
  assert.deepEqual(installPlan(entry1), { runner: 'npx', package: '@acme/good-acp@1.2.0', command: 'npx', args: ['-y', '@acme/good-acp@1.2.0', '--stdio'] });
  const problem = (d: RegistryAgent['distribution']) => (installPlan({ ...entry1, distribution: d }) as { problem: string }).problem;
  assert.match(problem({ npx: { package: '@acme/good-acp' } }), /not pinned/);
  assert.match(problem({ npx: { package: 'good@latest' } }), /not pinned/);
  assert.match(problem({ npx: { package: 'good@1.0.0', args: ['; rm -rf /'] } }), /will not record/);
  assert.match(problem({ binary: { 'linux-x86_64': { archive: 'https://x/a.tgz', cmd: './a', sha256: 'ab'.repeat(32) } } }), /does not do[\s\S]*sha256: abab/);
});

test('nothing is recorded without a yes, and the command is shown first', async () => {
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-reg-'));
  const said: string[] = [];
  const out = (t: string) => { said.push(t); };
  await registryCommand(['good'], { out, ask: null, fetcher: registry([entry1]) });
  assert.match(said.join('\n'), /good\s+1\.2\.0\s+npx/);
  assert.equal(await installCommand(['good'], false, { out, ask: null, fetcher: registry([entry1]) }), 1);
  assert.equal(findTool('good'), undefined);
  assert.equal(await installCommand(['good'], false, { out, ask: async () => 'n', fetcher: registry([entry1]) }), 0);
  assert.equal(findTool('good'), undefined);
  assert.match(said.join('\n'), /npx -y @acme\/good-acp@1\.2\.0 --stdio/);
  assert.equal(await installCommand(['good'], false, { out, ask: async () => 'y', fetcher: registry([entry1]) }), 0);
  assert.deepEqual([findTool('good')?.command, findTool('good')?.acp, findTool('good')?.acpOnly], ['npx', ['-y', '@acme/good-acp@1.2.0', '--stdio'], true]);
});
