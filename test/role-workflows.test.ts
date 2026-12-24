// Role assistants in workflows (issue 165): a role that is on takes its steps, a role that may only read never gets a
// step that changes files, every gate stays a person's, and each role's reliability is counted.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { addAccount } from '../src/core/agentpane/connect.ts';
import { readSchedule } from '../src/core/schedule/run.ts';
import { roleCommand } from '../src/core/roles/cli.ts';
import { readSettings } from '../src/core/roles/pack.ts';
import { applyProfile } from '../src/core/roles/profile.ts';
import { renderRoles, roleReliability } from '../src/core/roles/reliability.ts';
import { packsAt, storeAt } from '../src/core/roles/service.ts';
import type { Item, RunLog } from '../src/core/roles/store.ts';
import { workflowCommand, type WorkflowIO } from '../src/core/workflows/cli.ts';
import { runs } from '../src/core/workflows/engine.ts';
import { WORKFLOWS } from '../src/core/workflows/templates.ts';

const HOME = mkdtempSync(join(tmpdir(), 'crew-rolework-home-'));
process.env.ONECREW_HOME = HOME;

function workspace(enabled: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'crew-rolework-'));
  mkdirSync(join(dir, '.onecrew'), { recursive: true });
  writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'flow', workDir: '.work' }));
  writeFileSync(join(dir, '.onecrew', 'roles.json'), JSON.stringify({ enabled, connections: ['issues', 'ci', 'pull-requests', 'github-issue', 'releases'] }));
  const out: string[] = [];
  const calls: { args: string[]; input: string }[] = [];
  const spawner: Spawner = async (_cmd, args, o) => { calls.push({ args, input: o.input }); return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: `answer ${calls.length}`, session_id: `s${calls.length}` }), stderr: '' }; };
  const store = new AgentOpsStore(join(dir, 'ops'));
  addAccount('claude', undefined, store, true);
  const io: WorkflowIO = { out: (t) => out.push(t), env: { ONECREW_HOME: HOME }, has: async (c) => c === 'claude', deps: { store, spawner, gate: async () => ({ code: 0, output: 'ok' }) } };
  const run = async (...a: string[]) => { out.length = 0; const code = await workflowCommand(a, dir, dir, io); return { code, text: out.join('\n') }; };
  return { dir, calls, run, where: { root: dir, home: HOME } };
}

test('the developer and QA roles carry a feature from plan to a checked change, and the owner decides at both gates', async () => {
  const w = workspace(['developer', 'qa']);
  await w.run('start', 'feature', 'export invoices');
  const planned = await w.run('run');
  assert.match(planned.text, /Plan it \(Developer assistant\)[^]*a person is needed here[^]*Approve the plan/);
  const said = (i: number) => w.calls[i]!.input;
  assert.doesNotMatch(said(0), /You are the/, 'a step whose role is off is any agent’s');
  assert.match(said(2), /You are the Developer assistant\./);
  assert.deepEqual(w.calls[2]!.args.slice(-2), ['--permission-mode', 'plan'], 'planning is read-only, for the developer too');

  await w.run('approve');
  assert.match((await w.run('run')).text, /changes files\. Let the agent do it with/, 'nothing is changed until the person allows it');
  const built = await w.run('run', '--edit');
  assert.equal(built.code, 0, built.text);
  assert.match(built.text, /Implement \(Developer assistant\)[^]*Check it does what was asked \(QA assistant\)[^]*Approve the change/);
  const implement = w.calls.find((c) => /"Implement"/.test(c.input))!;
  assert.deepEqual(implement.args.slice(-2), ['--permission-mode', 'acceptEdits']);
  const verify = w.calls.find((c) => /You are the QA assistant/.test(c.input))!;
  assert.deepEqual(verify.args.slice(-2), ['--permission-mode', 'plan'], 'QA is started without the means to change a file');
  const run = runs(w.dir)[0]!;
  const step = (id: string) => run.records[run.steps.findIndex((s) => s.id === id)]!;
  assert.match(step('implement').by!, /^Developer assistant \(/);
  assert.equal(step('approve-plan').by, 'person');
  assert.equal(step('approve-change').status, 'waiting');
  assert.deepEqual(storeAt(w.where).runs().map((r) => [r.role, r.outcome]), [['developer', 'ok'], ['developer', 'ok'], ['qa', 'ok']]);
});

test('a role that may only read is refused a step that changes files, even when a workflow of your own gives it one', async () => {
  const w = workspace(['qa']);
  mkdirSync(join(w.dir, '.onecrew', 'workflows'));
  writeFileSync(join(w.dir, '.onecrew', 'workflows', 'quick.json'), JSON.stringify({ id: 'quick', title: 'Quick', steps: [{ id: 'fix', kind: 'agent', title: 'Fix it', do: 'Fix it.', edits: true, role: 'qa' }] }));
  await w.run('start', 'quick', 'a typo');
  const r = await w.run('run', '--edit');
  assert.equal(r.code, 1);
  assert.match(r.text, /refused: "Fix it" changes files, and the QA assistant may only read/);
  assert.equal(w.calls.length, 0, 'the agent was never started');
  assert.deepEqual(packsAt(w.where).packs.filter((p) => p.edits).map((p) => p.name), ['developer'], 'one shipped role may change files');
  writeFileSync(join(w.dir, '.onecrew', 'workflows', 'quick.json'), JSON.stringify({ id: 'quick', title: 'Quick', steps: [{ id: 'go', kind: 'approve', title: 'Go', do: 'Decide.', role: 'qa' }] }));
  assert.match((await w.run('show', 'quick')).text, /a gate is a person's/);
});

test('a marketing draft stops at the owner, and nothing is published', async () => {
  const w = workspace(['marketing']);
  await w.run('start', 'launch', 'the first version');
  const r = await w.run('run', '--edit');
  assert.match(r.text, /Draft the materials \(Marketing and sales assistant\)[^]*a person is needed here/);
  assert.equal(w.calls.length, 2);
  assert.ok(w.calls.every((c) => c.args.includes('plan')), 'a draft is words, not a change');
  const launch = WORKFLOWS.find((x) => x.id === 'launch')!;
  const publish = launch.steps.findIndex((s) => s.id === 'publish');
  assert.equal(launch.steps[publish]!.kind, 'person');
  assert.ok(launch.steps.slice(0, publish).some((s) => s.kind === 'approve'));
});

test('every role a built-in workflow names is a shipped role that may do what the step does', () => {
  const packs = packsAt(workspace().where).packs;
  for (const f of WORKFLOWS) for (const s of f.steps.filter((x) => x.role)) {
    const p = packs.find((x) => x.name === s.role);
    assert.ok(p, `${f.id}: ${s.role}`);
    if (s.edits) assert.equal(p.edits, 'workflow', `${f.id}: ${s.id}`);
  }
});

test('one setup answer switches on the roles, their schedule and the workflows they take part in', async () => {
  const w = workspace();
  const r = applyProfile(w.where, 'solo-founder');
  assert.ok(['developer', 'qa', 'marketing'].every((x) => r.on.includes(x)), r.on.join());
  assert.deepEqual(r.workflows, [{ id: 'feature', roles: ['developer', 'qa'] }, { id: 'bugfix', roles: ['developer', 'qa'] }, { id: 'launch', roles: ['marketing'] }]);
  const jobs = readSchedule(w.dir).jobs.filter((j) => j.check === 'role').length;
  assert.equal(jobs, readSettings(w.dir).enabled.length, 'each has its cadence');
  const lines: string[] = [];
  await roleCommand(['setup', 'solo-founder'], w.dir, (t) => lines.push(t), { home: HOME });
  assert.match(lines.join('\n'), /They take their steps in these workflows, and you decide at each gate: feature \(developer, qa\)/);
});

test('reliability is counted for each role: finished, turned down, redone and what it cost', () => {
  const log = (role: string, outcome: RunLog['outcome'], o: Partial<RunLog> = {}): RunLog => ({ at: 1, role, trigger: 'schedule', outcome, findings: 0, spent: 0, ...o });
  const item = (role: string, o: Partial<Item>): Item => ({ id: 'I-1', kind: 'review', role, title: 't', severity: 'low', status: 'open', createdAt: 1, updatedAt: 1, ...o });
  const rows = roleReliability(
    [log('qa', 'ok', { spent: 0.4 }), log('qa', 'failed', { spent: 0.2 }), log('qa', 'refused'), log('developer', 'ok', { trigger: 'workflow:f-1/implement' }), log('developer', 'ok', { trigger: 'workflow:f-1/implement' })],
    [item('qa', { status: 'done' }), item('qa', { status: 'rejected' }), item('qa', { status: 'read', reason: 'sent back: no evidence' }), item('qa', { status: 'rejected', to: 'team-lead' }), item('cto', { status: 'open' })],
  );
  assert.deepEqual(rows.map((r) => r.role), ['developer', 'qa'], 'a role with nothing to count is not listed');
  const qa = rows[1]!;
  assert.deepEqual([qa.runs, qa.completionRate, qa.approved, qa.turnedDown, qa.interventionsPerRun], [2, 0.5, 1, 2, 1], 'a refused run and a note between roles say nothing');
  assert.equal(Math.round(qa.costPerSuccess! * 100), 60);
  assert.deepEqual([rows[0]!.redone, rows[0]!.costPerSuccess], [1, null], 'a step done twice was sent back once');
  assert.match(renderRoles(rows).join('\n'), /developer .*steps redone 1.*cost not known/);
  assert.match(renderRoles([])[0]!, /No role has run yet/);
});
