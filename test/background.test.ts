// Slow checks run beside the work: a result is believed only for the files it checked, and failures still come back.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runSetup } from '../src/core/setup.ts';
import { setOption } from '../src/core/repo/api.ts';
import { checksCommand, lastRun, waitFor } from '../src/core/standards/background.ts';
import { runHook } from '../src/core/standards/hooks.ts';
import { defaultOptions, loadOptions, saveOptions } from '../src/core/standards/options.ts';
import type { StandardsOptions } from '../src/core/standards/options.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-bg-home-'));
const ENTRY = join(import.meta.dirname, '..', 'bin', 'onecrew.js');

function repo(): { root: string; o: StandardsOptions; write: (f: string, t: string) => void; git: (...a: string[]) => void } {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-bg-'));
  const git = (...a: string[]) => void execFileSync('git', ['-C', root, ...a], { stdio: 'pipe' });
  const write = (f: string, t: string) => writeFileSync(join(root, f), t);
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 't@example.test'], ['user.name', 'T'], ['core.autocrlf', 'false']]) git('config', k!, v!);
  // A step that takes a moment and fails while a file named "broken" exists.
  write('step.mjs', "import {existsSync} from 'node:fs'; await new Promise(r=>setTimeout(r,700)); process.exit(existsSync('broken')?1:0);\n");
  const o: StandardsOptions = { ...defaultOptions('demo'), slowChecks: 'background', steps: { fast: [{ id: 'slow', command: 'node step.mjs' }], full: [], pr: [] } };
  saveOptions(root, o);
  git('add', '-A');
  git('commit', '-qm', 'start');
  return { root, o, write, git };
}

const stop = async (root: string) => runHook('check-on-stop', JSON.stringify({ cwd: root, session_id: 's' }), process.env, root);

test('ending a turn does not wait for slow checks, says they are unverified, and a failure comes back', async () => {
  const r = repo();
  r.write('broken', '');
  const first = await stop(r.root);
  assert.equal(first.code, 0);
  assert.match(first.stdout ?? '', /running in the background[\s\S]*Not verified yet/);
  assert.equal(lastRun(r.root)?.status, 'running', 'the turn ended while the check was still going');
  assert.equal((await waitFor(r.root, 60_000))?.status, 'fail');
  const told = await runHook('check-results', JSON.stringify({ cwd: r.root }), process.env, r.root);
  assert.match(told.stdout ?? '', /FAILED \(step:slow\)/);
  assert.equal((await runHook('check-results', JSON.stringify({ cwd: r.root }), process.env, r.root)).stdout, undefined, 'told once');
  assert.match((await stop(r.root)).stdout ?? '', /"decision":"block"/);
});

test('a pass is reused at commit only for exactly the same files', async () => {
  const r = repo();
  r.write('a.txt', 'one\n');
  r.git('add', '-A');
  const said: string[] = [];
  await checksCommand(r.root, r.o, ['start'], ENTRY, (t) => said.push(t));
  assert.match(said[0] ?? '', /started in the background/);
  assert.equal(await checksCommand(r.root, r.o, ['wait'], ENTRY, (t) => said.push(t)), 0);
  const commit = () => runHook('verify-commit', JSON.stringify({ cwd: r.root, tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }), process.env, r.root);
  assert.match((await commit()).stderr ?? '', /already passed in the background/);
  r.write('broken', '');
  r.git('add', '-A');
  assert.equal((await commit()).code, 2, 'changed files are checked again, and fail');
  await checksCommand(r.root, r.o, ['status'], ENTRY, (t) => said.push(t));
  assert.match(said.join('\n'), /Files changed since/);
});

test('instant checks are never deferred', async () => {
  const r = repo();
  r.write('key.js', `const k = 'ghp_${'a'.repeat(36)}';\n`);
  const result = await stop(r.root);
  assert.match(result.stdout ?? '', /"decision":"block"[\s\S]*secrets\.scan/);
});

// ---- the choice: set in setup, changed later, foreground or background, and a failure is not hidden --------------------

async function setupRepo(answer: string): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-bg-setup-'));
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', scripts: { lint: 'node -e "process.exit(1)"', test: 'node -e "process.exit(0)"' } }));
  await runSetup({ say: () => undefined, ask: async (_q, key) => (key === 'slow-checks' ? answer : '') }, { cwd: root, yes: true, preset: { standards: 'standard' } });
  return root;
}

test('setup with the default records background, and a slow check then runs as a background job', async () => {
  const root = await setupRepo('');
  const o = loadOptions(root) as StandardsOptions;
  assert.equal(o.slowChecks, 'background');
  assert.ok(o.steps.fast.length + o.steps.full.length > 0, 'setup found the project\'s checks');
  const result = await stop(root);
  assert.match(result.stdout ?? '', /running in the background/);
  assert.equal(lastRun(root)?.status, 'running');
  await waitFor(root, 60_000);
});

test('choosing no background in setup records wait, and the check then runs inline with no background job', async () => {
  const root = await setupRepo('n');
  assert.equal((loadOptions(root) as StandardsOptions).slowChecks, 'wait');
  const result = await stop(root);
  assert.doesNotMatch(result.stdout ?? '', /running in the background/);
  assert.match(result.stdout ?? '', /"decision":"block"/, 'the failing lint step is reported in this turn');
  assert.equal(lastRun(root), null, 'no background job was started');
});

test('the choice is changed later with standards set, and a wrong value is refused', () => {
  const r = repo();
  assert.equal(setOption(r.root, 'slowChecks', ['wait']).slowChecks, 'wait');
  assert.equal(setOption(r.root, 'slowChecks', ['background']).slowChecks, 'background');
  assert.throws(() => setOption(r.root, 'slowChecks', ['sometimes']), /slowChecks is wait or background/);
  assert.equal((loadOptions(r.root) as StandardsOptions).slowChecks, 'background', 'a refused value changes nothing');
});

test('a background failure makes checks wait and checks status exit 1, and a pass exits 0', async () => {
  const bad = repo();
  bad.write('broken', '');
  bad.git('add', '-A');
  await checksCommand(bad.root, bad.o, ['start'], ENTRY, () => undefined);
  assert.equal(await checksCommand(bad.root, bad.o, ['wait'], ENTRY, () => undefined), 1);
  assert.equal(await checksCommand(bad.root, bad.o, ['status'], ENTRY, () => undefined), 1);
  const good = repo();
  await checksCommand(good.root, good.o, ['start'], ENTRY, () => undefined);
  assert.equal(await checksCommand(good.root, good.o, ['wait'], ENTRY, () => undefined), 0);
});

test('a step that names a file by its path on this computer is saved with the path from the repository', () => {
  const { root, o } = repo();
  saveOptions(root, { ...o, steps: { ...o.steps, full: [{ id: 'build', command: `node "${join(root, 'scripts', 'build.mjs')}"` }] } });
  assert.match(loadOptions(root)!.steps.full[0]!.command, /^node "scripts[\\/]build\.mjs"$/);
});
