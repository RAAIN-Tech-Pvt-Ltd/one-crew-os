// A workflow keeps its order: gates are a person's, command steps pass only on exit 0, read-only steps cannot edit,
// and a run is saved where the storage plan keeps workflow state, so the next session finds it.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { addAccount } from '../src/core/agentpane/connect.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { workflowCommand } from '../src/core/workflows/cli.ts';
import type { WorkflowIO } from '../src/core/workflows/cli.ts';
import { problems, runPlace, runs, suggest, workflows } from '../src/core/workflows/engine.ts';
import { execFileSync } from 'node:child_process';
import { workspaceId } from '../src/core/paths.ts';
import { openStorage } from '../src/core/storage/index.ts';
import { DEFAULTS, savePlan } from '../src/core/storage/plan.ts';
import { WORKFLOWS } from '../src/core/workflows/templates.ts';
import { moveRecords } from '../src/core/company/records.ts';
import { SqliteStorage } from '../src/core/storage/sqlite.ts';

// Runs are kept in the data folder's records, so each test file keeps its own.
const HOME = mkdtempSync(join(tmpdir(), 'crew-flow-home-'));
process.env.ONECREW_HOME = HOME;
const stored = (dir: string, id: string): string | undefined => {
  const s = openStorage(`sqlite:${join(HOME, 'records', `${workspaceId(dir)}.sqlite`)}`, join(HOME, 'records'));
  try { const v = s.get('workflow-runs', id); return v === undefined ? undefined : JSON.stringify(v); } finally { s.close(); }
};

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'crew-flow-'));
  mkdirSync(join(dir, '.onecrew'), { recursive: true });
  writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'flow', workDir: '.work' }));
  const out: string[] = [];
  const calls: { args: string[]; input: string }[] = [];
  const spawner: Spawner = async (_cmd, args, o) => {
    calls.push({ args, input: o.input });
    return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: `answer ${calls.length}`, session_id: `s${calls.length}` }), stderr: '' };
  };
  let checks = 1;
  const store = new AgentOpsStore(join(dir, 'ops'));
  const io: WorkflowIO = { out: (t) => out.push(t), env: {}, has: async (c) => c === 'claude', deps: { store, spawner, gate: async () => ({ code: checks, output: checks ? 'one test failed' : 'ok' }) } };
  const run = (...a: string[]) => { out.length = 0; return workflowCommand(a, dir, dir, io); };
  return { dir, out, calls, io, run, store, text: () => out.join('\n'), pass: () => { checks = 0; } };
}

test('every built-in workflow is well formed and never changes files before a person has said yes', () => {
  assert.equal(new Set(WORKFLOWS.map((w) => w.id)).size, WORKFLOWS.length);
  for (const w of WORKFLOWS) {
    assert.deepEqual(problems(w), [], w.id);
    const firstEdit = w.steps.findIndex((s) => s.edits);
    if (firstEdit >= 0) assert.ok(w.steps.slice(0, firstEdit).some((s) => s.kind === 'approve'), `${w.id} edits before a gate`);
  }
});

test('an agent is driven to the gate, only a person passes it, and edits need --edit', async () => {
  const t = setup();
  assert.equal(await t.run('start', 'feature', 'let users export invoices'), 0);
  const id = runs(t.dir)[0]!.id;
  assert.equal(await t.run('run'), 1, 'no step runs on an account nobody chose');
  assert.match(t.text(), /no coding agent account/);
  assert.equal(t.calls.length, 0);
  addAccount('claude', undefined, t.store, true);
  assert.equal(await t.run('run'), 0);
  assert.match(t.text(), /a person is needed[\s\S]*Approve the plan/);
  assert.equal(t.calls.length, 3, 'identify, analyze, plan');
  for (const c of t.calls) assert.deepEqual(c.args.slice(-2), ['--permission-mode', 'plan'], 'reading steps are read-only');
  assert.match(t.calls[2]!.input, /Goal: let users export invoices[\s\S]*Do not change any file[\s\S]*answer 2/);

  assert.equal(await t.run('done', 'looks good'), 1, 'a gate is not marked done');
  t.io.env = { CLAUDECODE: '1' };
  assert.equal(await t.run('approve'), 1);
  assert.match(t.text(), /an approval is a person's/);
  assert.equal(await t.run('skip', 'no need'), 1, 'an agent cannot skip a gate either');
  t.io.env = {};
  assert.equal(await t.run('approve', id, 'yes, option one'), 0);

  assert.equal(await t.run('run'), 0);
  assert.match(t.text(), /changes files[\s\S]*--edit/);
  assert.equal(t.calls.length, 3, 'nothing was edited without --edit');

  assert.equal(await t.run('run', '--edit'), 1, 'the failing check stops the run');
  assert.deepEqual(t.calls[3]!.args.slice(-2), ['--permission-mode', 'acceptEdits']);
  assert.match(t.text(), /one test failed[\s\S]*stays open/);
  assert.equal(await t.run('done'), 1, 'a command step cannot be marked done by hand');
  t.pass();
  assert.equal(await t.run('run', '--edit'), 0);
  assert.match(t.text(), /Approve the change/);

  const saved = runs(t.dir)[0]!;
  assert.deepEqual(saved.records.slice(0, 6).map((r) => r.status), ['done', 'done', 'done', 'done', 'done', 'done']);
  assert.equal(saved.records[3]?.note, 'yes, option one');
  assert.ok(stored(t.dir, id), 'kept in the plan\'s store');
  assert.ok(!existsSync(join(t.dir, '.work', 'workflows')), 'not in the repository');
});

test('a step sent back is redone with what was said, and secrets are not recorded', async () => {
  const t = setup();
  await t.run('start', 'bugfix', 'login fails');
  await t.run('done', 'reproduced with an empty password');
  await t.run('done', 'cause is in auth.ts');
  await t.run('back', 'cause', 'check the session cookie too');
  const run = runs(t.dir)[0]!;
  assert.deepEqual(run.records.map((r) => r.status).slice(0, 3), ['done', 'waiting', 'waiting']);
  await t.run('next');
  assert.match(t.text(), /being redone[\s\S]*check the session cookie too/);
  assert.equal(await t.run('done', `the key is AKIA${'ABCDEFGHIJKLMNOP'}`), 1);
  assert.match(t.text(), /looks like it holds a secret/);
  assert.ok(!stored(t.dir, run.id)!.includes('AKIA'));
});

test('a fitting workflow is suggested, and yours replaces the built-in of the same name, closest first', async () => {
  const t = setup();
  const all = workflows(t.dir);
  assert.equal(suggest('the checkout page crashes with an error', all)[0]?.id, 'bugfix');
  assert.equal(suggest('what price should we charge', all)[0]?.id, 'pricing');
  assert.deepEqual(suggest('zzz', all), []);

  assert.equal(await t.run('customize', 'bugfix'), 0);
  const file = join(t.dir, '.onecrew', 'workflows', 'bugfix.json');
  const mine = JSON.parse(readFileSync(file, 'utf8')) as { title: string };
  writeFileSync(file, JSON.stringify({ ...mine, title: 'Our bug process' }));
  assert.equal(workflows(t.dir).find((w) => w.id === 'bugfix')?.title, 'Our bug process');
  const project = join(t.dir, 'apps', 'web');
  mkdirSync(join(project, '.onecrew', 'workflows'), { recursive: true });
  writeFileSync(join(project, '.onecrew', 'workflows', 'bugfix.json'), JSON.stringify({ ...mine, title: 'Web bug process' }));
  assert.equal(workflows(t.dir, project).find((w) => w.id === 'bugfix')?.title, 'Web bug process');
  assert.equal(workflows(t.dir).find((w) => w.id === 'bugfix')?.title, 'Our bug process');

  writeFileSync(file, JSON.stringify({ id: 'bugfix', title: 'x', steps: [{ id: 'a', kind: 'command', title: 't', do: 'd' }] }));
  assert.equal(await t.run('list'), 1);
  assert.match(t.text(), /a command step needs "command"/);
});

test('a plan that keeps workflow state in PostgreSQL with no address refuses', async () => {
  const t = setup();
  await t.run('start', 'bugfix', 'login fails');
  savePlan(t.dir, { version: 1, mode: 'solo', choices: { ...DEFAULTS.solo, 'workflow-state': 'postgres' } });
  assert.equal(await t.run('status'), 1);
  assert.match(t.text(), /keeps workflow-state in PostgreSQL, but ONECREW_RECORDS_URL is not set/);
});

test('a plan change moves workflow runs with the other records', async () => {
  const t = setup();
  await t.run('start', 'bugfix', 'login fails');
  const id = runs(t.dir)[0]!.id;
  const pg = join(HOME, `pg-${workspaceId(t.dir)}.sqlite`);
  const open = (spec: string) => new SqliteStorage(spec.startsWith('postgres:') ? pg : spec.slice('sqlite:'.length));
  const moved = moveRecords(t.dir, DEFAULTS.solo, { ...DEFAULTS.solo, 'workflow-state': 'postgres' }, { home: HOME, env: { ONECREW_RECORDS_URL: 'postgres://server/x' }, open });
  assert.equal(moved.find((m) => m.kind === 'workflow-state')?.records, 1);
  const s = new SqliteStorage(pg);
  try { assert.equal((s.get('workflow-runs', id) as { goal: string }).goal, 'login fails'); } finally { s.close(); }
});

test('a run is named by its repository the same way on every computer, never with a user name or token', () => {
  const at = (url: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'crew-flow-git-'));
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', url]);
    return runPlace(dir);
  };
  assert.equal(at('https://someone:ghp_secret@github.com/Acme/Shop.git'), 'github.com/acme/shop');
  assert.equal(at('git@github.com:Acme/Shop.git'), 'github.com/acme/shop');
  assert.equal(at('ssh://git@github.com/acme/shop'), 'github.com/acme/shop');
  const bare = mkdtempSync(join(tmpdir(), 'crew-flow-nogit-'));
  assert.equal(runPlace(bare), `local:${workspaceId(bare)}`);
});
