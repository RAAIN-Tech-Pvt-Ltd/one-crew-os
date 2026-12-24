import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureStdout } from './helpers.ts';

const home = mkdtempSync(join(tmpdir(), 'crew-deck-pane-'));
process.env.ONECREW_HOME = home;
const { runDash } = await import('../src/ui/dash.ts');
const { PaneStore } = await import('../src/core/agentpane/sessions.ts');
const { AgentPane } = await import('../src/core/agentpane/pane.ts');
const { askFile, clearAsk } = await import('../src/core/agentpane/permit.ts');
const { contextFor } = await import('../src/core/agentpane/context.ts');
const { sessionPacket } = await import('../src/core/agentpane/packet.ts');
const { execute } = await import('../src/ui/commands.ts');

const root = mkdtempSync(join(tmpdir(), 'crew-deck-root-'));
const status = { root, git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], projects: [], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };

test('a signed-in agent has a tab, and sessions switch by key, command and click', async () => {
  const store = new PaneStore(root);
  const first = store.create('claude', 'claude');
  store.say(first.id, ['you> first question', '> Task look around', '    found it']);
  const second = store.create('claude', 'claude');
  store.say(second.id, ['you> second question']);
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 250));
  const type = async (line: string) => { written.length = 0; for (const c of line) process.stdin.emit('keypress', c, { name: c }); process.stdin.emit('keypress', '\r', { name: 'return' }); await wait(); };
  try {
    const done = runDash({ root, call: async () => status, onEvent: () => () => undefined } as never, { run: async () => undefined, agents: [{ id: 'claude', provider: 'claude' }] });
    await wait();
    assert.match(written.join(''), /Coding agents: claude/, 'the signed-in agent is named on the Inbox');
    await type('tab agents');
    assert.match(written.join(''), /❯ second question[\s\S]*Ask Claude anything/);
    assert.match(written.join(''), /This run · s\d[\s\S]*no run recorded yet/, 'the panel says so when a session has no run');
    written.length = 0;
    process.stdin.emit('keypress', undefined, { meta: true, name: 'up' });
    await wait();
    assert.match(written.join(''), /❯ first question/, 'Alt+Up');
    await type('session 2');
    assert.match(written.join(''), /❯ second question/);
    const row = Number([...written.join('').matchAll(/\u001b\[(\d+);1H([^\u001b]*(?:\u001b\[[\d;]*m[^\u001b]*)*)/g)].find((m) => / s1 (idle|done|new)/.test(m[2]!))?.[1]);
    written.length = 0;
    process.stdin.emit('data', Buffer.from(`\u001b[<0;95;${row}M\u001b[<0;95;${row}m`));
    await wait();
    assert.match(written.join(''), /❯ first question/, 'a click on the session');
    await type('sub 1');
    assert.match(written.join(''), /sub-agent 1: look around[\s\S]*found it/);
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); }
});

test('every session, on any provider or account, is told the same context, and can carry on any other', async () => {
  const pane = new AgentPane(root, new PaneStore(root));
  pane.store.note('the release is on Friday');
  const first = pane.current('claude', 'claude');
  pane.store.say(first.id, ['you> fix the login page', 'half done: the form is fixed, the test is not']);
  const codex = pane.current('codex', 'codex');
  const told = contextFor(pane.store, codex);
  assert.match(told.text, /the release is on Friday[\s\S]*fix the login page/);
  assert.equal(contextFor(pane.store, { ...codex, told: told.told }).text, '', 'nothing changed, nothing is told again');
  pane.store.note('ship on Monday instead');
  assert.match(contextFor(pane.store, { ...codex, told: told.told }).text, /changed since[\s\S]*Monday/);
  assert.match(pane.carryOn(first.id, 'codex', 'codex'), /carries on/);
  const carrying = pane.store.list().at(-1)!;
  assert.equal(carrying.from, first.id);
  assert.match((await sessionPacket(pane.store, carrying.from!, { why: 'test' }))!.text, /half done: the form is fixed/);
});

test('the Agents tab says when a session is waiting for an answer, and leaving the deck ends no session', async () => {
  const store = new PaneStore(root);
  const session = store.create('claude', 'claude');
  mkdirSync(store.dir, { recursive: true });
  writeFileSync(askFile(store, session.id), JSON.stringify({ tool: 'Bash' }));
  const calls: string[] = [];
  const written: string[] = [];
  const release = captureStdout(written);
  try {
    const done = runDash({ root, call: async (method: string) => { calls.push(method); return status; }, onEvent: () => () => undefined } as never, { run: async () => undefined, agents: [{ id: 'claude', provider: 'claude' }] });
    await new Promise((r) => setTimeout(r, 400));
    assert.match(written.join(''), /Agents \?/, 'the Agents tab carries the mark from the first screen');
    assert.match(written.join(''), /asks to use/, 'the Inbox says which session waits');
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); clearAsk(store, session.id); }
  assert.deepEqual(calls.filter((m) => m === 'stop' || m === 'shutdown'), [], 'sessions are jobs of the service and keep running');
});

test('down is the mode that ends sessions: it asks the service to stop everything it runs', async () => {
  const sent: unknown[] = [];
  const client = { call: async (method: string, params: unknown) => { sent.push([method, params]); return { stopped: [] }; } };
  await execute('down', { client: client as never, out: () => undefined, interactive: false, json: false, ask: null, quit: () => undefined });
  assert.deepEqual(sent, [['shutdown', { stopServices: true, endSession: true }]]);
});
