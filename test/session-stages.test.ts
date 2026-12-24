// Stages in a manual Agents tab session: routes per session, and /staged runs plan, implement, review on their own routes.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentPane } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { routeFor } from '../src/core/schedule/routes.ts';
import { timelineLines } from '../src/core/runs/timeline.ts';
import { RunStore } from '../src/core/runs/store.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'crew-stages-'));
const client = (root: string) => ({ root, call: async () => ({ entries: [] }) }) as never;

test('routes are saved per session, shown, validated and cleared', async () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane(store.root, store);
  const c = client(store.root);
  assert.match((await pane.handle('/plan-with opus@one', 'claude', 'claude', c))!, /plan: opus@one/);
  assert.match((await pane.handle('/review-with codex', 'claude', 'claude', c))!, /review: codex/);
  assert.match((await pane.handle('/stages', 'claude', 'claude', c))!, /plan opus@one · implement automatic · review codex/);
  assert.match((await pane.handle('/plan-with nope:x:y', 'claude', 'claude', c))!, /not a route/);
  assert.match((await pane.handle('/stages', 'claude', 'claude', c))!, /plan opus@one/);
  await pane.handle('/plan-with auto', 'claude', 'claude', c);
  assert.match((await pane.handle('/stages', 'claude', 'claude', c))!, /plan automatic/);
});

test('/staged runs each stage on its own route, hands the plan to the implementation and the diff to the review', async () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane(store.root, store);
  const c = client(store.root);
  await pane.handle('/plan-with opus@one', 'claude', 'claude', c);
  await pane.handle('/implement-with sonnet@two', 'claude', 'claude', c);
  await pane.handle('/review-with codex', 'claude', 'claude', c);
  const seen: { stage: string; route: string; prompt: string }[] = [];
  pane.stagedSeams = {
    agent: async (prompt, _dir, _m, _d, job, stage = 'implement') => {
      const r = routeFor(job, stage);
      seen.push({ stage, route: `${r.provider ?? ''}:${r.model ?? ''}@${r.account ?? ''}`, prompt });
      return { code: 0, text: `${stage} output`, account: r.account ?? 'auto', model: r.model ?? r.provider ?? 'auto' };
    },
    git: () => ({ code: 0, out: 'diff --git a/x b/x\n+changed' }),
  };
  assert.match((await pane.handle('/staged fix the bug', 'claude', 'claude', c))!, /read only/);
  await pane.handle('edits on', 'claude', 'claude', c);
  const said = (await pane.handle('/staged fix the bug', 'claude', 'claude', c))!;
  assert.deepEqual(seen.map((s) => s.stage), ['plan', 'implement', 'review']);
  assert.deepEqual(seen.map((s) => s.route), ['claude:opus@one', 'claude:sonnet@two', 'codex:@']);
  assert.match(seen[0]!.prompt, /Do not change any file/);
  assert.match(seen[1]!.prompt, /plan output/);
  assert.match(seen[2]!.prompt, /\+changed/);
  assert.match(said, /plan \(opus on one\)[\s\S]*implement \(sonnet on two\)[\s\S]*review \(codex/);
  const runs = new RunStore(store.root, store.home);
  const run = runs.latest('s1')!;
  assert.equal(run.state, 'COMPLETED', 'a staged request is a run the web run view can show');
  const stages = runs.events(run.id).filter((e) => e.type === 'stage');
  assert.deepEqual(stages.map((e) => [e.data.stage, e.data.ok, e.data.account]), [['plan', true, 'one'], ['implement', true, 'two'], ['review', true, 'auto']]);
});

test('a stage that fails ends the run and says which one', async () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane(store.root, store);
  const c = client(store.root);
  await pane.handle('edits on', 'claude', 'claude', c);
  let calls = 0;
  pane.stagedSeams = { agent: async () => (++calls === 2 ? { code: 1, note: 'boom' } : { code: 0, text: 'ok' }), git: () => ({ code: 0, out: '' }) };
  const said = (await pane.handle('/staged x', 'claude', 'claude', c))!;
  assert.equal(calls, 2);
  assert.match(said, /implement did not finish: boom/);
  const runs = new RunStore(store.root, store.home);
  const run = runs.latest('s1')!;
  assert.equal(run.state, 'FAILED');
  assert.deepEqual(runs.events(run.id).filter((e) => e.type === 'stage').map((e) => [e.data.stage, e.data.ok, e.data.note ?? null]), [['plan', true, null], ['implement', false, 'boom']]);
  // runs timeline shows each stage under the phase it ran in, with how it ended.
  const text = timelineLines(run, runs.events(run.id)).join('\n');
  assert.match(text, /PLANNING[\s\S]*stage plan done/);
  assert.match(text, /EXECUTING[\s\S]*stage implement failed: boom/);
});
