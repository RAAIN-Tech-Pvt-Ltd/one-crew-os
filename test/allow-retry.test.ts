import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readLine } from '../src/core/agentpane/adapters.ts';
import { AgentPane } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'crew-retry-'));

test('allowing a refused tool asks the refused request again, and only then', async () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane('.', store);
  const calls: string[] = [];
  const client = { root: '/w', call: async (m: string) => { calls.push(m); return m === 'status' ? { entries: [] } : {}; } };
  const s = pane.current('claude', 'claude');
  assert.match((await pane.handle('allow Bash', 'claude', 'claude', client as never))!, /ask again$/);
  assert.equal(calls.length, 0, 'nothing refused, nothing asked');
  store.say(s.id, ['you> run the build', '     and report', '! Bash was not allowed. To allow it: allow Bash, then ask again']);
  assert.match((await pane.handle('allow Bash', 'claude', 'claude', client as never))!, /asking again$/);
  assert.ok(calls.includes('runAgent'));
  assert.equal(store.take(s.id), 'run the build\nand report');
});

test('a Gemini test run is followed to its result', () => {
  assert.equal(readLine('gemini', '{"type":"tool_use","tool_id":"a","tool_name":"shell","parameters":{"command":"npm test"}}').at(-1)?.kind, 'step-id');
  assert.deepEqual(readLine('gemini', '{"type":"tool_result","tool_id":"a","status":"error"}'), [{ kind: 'step-end', id: 'a', ok: false }, { kind: 'tool-end', id: 'a', ok: false }]);
});
