// A check that passed is not run again on the same inputs, says so, and any doubt runs it; projects run side by side.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultOptions, type Step } from '../src/core/standards/options.ts';
import { renderTemplates } from '../src/core/standards/templates.ts';
import { Passes, together } from '../src/core/testing/passes.ts';
import { runSuites, summarizeRun, type Runner, type Suite } from '../src/core/testing/tests.ts';
import { machine, repo } from './module-helpers.ts';

const FILES = {
  'package.json': '{}\n', 'shared.json': '{}\n', '.gitignore': '*.generated.js\nnode_modules/\n',
  'web/package.json': '{"name":"web"}\n', 'web/package-lock.json': '{}\n', 'web/a.js': 'process.env.WEB_MODE;\n',
  'api/package.json': '{"name":"@x/api"}\n', 'api/a.js': '\n', 'site/a.js': "import '@x/api';\n",
};
const env = { PATH: process.env.PATH };
const passes = (dir: string, more: NodeJS.ProcessEnv = {}) => new Passes(dir, { dirs: ['', 'web', 'api', 'site'], skip: ['.work'], env: { ...env, ...more }, file: join(dir, '.git/passes.json') });

test('a pass is keyed by what the project can read: its files, the shared ones, what it names, ignored files, the environment and the command', () => {
  const dir = repo(FILES);
  const keys = (more = {}) => { const p = passes(dir, more); return { web: p.key('t', 'web'), api: p.key('t', 'api'), site: p.key('t', 'site'), root: p.key('t', '') }; };
  let was = keys();
  const changed = (file: string, text: string): string[] => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), text);
    const now = keys();
    const out = (Object.keys(now) as (keyof typeof now)[]).filter((k) => now[k] !== was[k]);
    was = now;
    return out;
  };
  assert.deepEqual(keys(), was, 'the same files give the same key');
  assert.deepEqual(changed('web/a.js', 'process.env.WEB_MODE; 1;\n'), ['web', 'root'], 'one project leaves the others reusable');
  assert.deepEqual(changed('api/a.js', '2;\n'), ['api', 'site', 'root'], 'a project that names another reads it');
  assert.deepEqual(changed('web/package-lock.json', '{"v":2}\n'), ['web', 'root']);
  assert.deepEqual(changed('shared.json', '{"v":2}\n'), ['web', 'api', 'site', 'root'], 'a file of no project is anyone\'s');
  assert.deepEqual(changed('web/data.generated.js', '1\n'), ['web', 'root'], 'git ignores it, a test can still read it');
  assert.deepEqual(changed('web/node_modules/.package-lock.json', '{"v":2}\n'), ['web', 'root'], 'what is installed');
  assert.deepEqual(changed('.work/queue.json', '{}\n'), [], 'records no check reads');
  assert.notEqual(keys({ WEB_MODE: 'x' }).web, was.web, 'an environment variable the files name');
  assert.equal(keys({ OTHER_THING: 'x' }).web, was.web);
  assert.notEqual(passes(dir).key('t --more', 'web'), was.web, 'the command');
});

test('another version of the tool makes a pass stale', { skip: process.platform === 'win32' ? 'needs a shell script as the tool' : false }, () => {
  const dir = repo(FILES);
  const bin = join(dir, '.git/bin');
  mkdirSync(bin);
  const key = (v: string) => {
    const at = join(bin, v);
    mkdirSync(at);
    writeFileSync(join(at, 'uv'), `#!/bin/sh\necho uv ${v}\n`, { mode: 0o755 });
    return passes(dir, { PATH: `${at}:${env.PATH}` }).key('uv run pytest', 'web');
  };
  assert.notEqual(key('1'), key('2'));
});

test('a failure is never reused, nor a later pass on the same inputs; CI and an old pass are not believed', () => {
  const dir = repo(FILES);
  const p = passes(dir);
  const k = p.key('t', 'web');
  p.record(k, true);
  assert.ok(passes(dir).passedAt(k));
  assert.equal(passes(dir, { CI: 'true' }).key('t', 'web'), null);
  assert.equal(passes(dir, { ONECREW_CHECK_CACHE: 'off' }).key('t', 'web'), null);
  writeFileSync(join(dir, '.git/passes.json'), JSON.stringify({ [k!]: { at: Date.now() - 25 * 3600_000 } }));
  assert.equal(passes(dir).passedAt(k), null, 'older than a day');
  p.record(k, false);
  p.record(k, true);
  assert.equal(passes(dir).passedAt(k), null, 'it failed and passed on the same inputs: flaky');
});

const suite = (root: string, dir: string, tier: Suite['tier'] = 'unit', command = 't'): Suite => ({ id: `${dir}/${command}`, project: dir, dir: join(root, dir), tier, command, runner: 'script', source: 'declared' });

test('a suite that passed is reported as reused; a failed or flaky one, an end-to-end one and one whose files changed while it ran are not', async () => {
  const dir = repo(FILES);
  const ran: string[] = [];
  let code = 0;
  const runner: Runner = async (_c, cwd) => { ran.push(cwd.slice(dir.length + 1)); return { exitCode: code, output: '', ms: 1 }; };
  const go = async (suites: Suite[], more = {}) => { ran.length = 0; const r = await runSuites(suites, { runner, root: dir, passes: () => passes(dir), ...more }); return r.map((x) => (x.reused ? 'reused' : x.status)); };
  const both = [suite(dir, 'web'), suite(dir, 'api')];
  assert.deepEqual([await go(both), ran.length], [['pass', 'pass'], 2]);
  writeFileSync(join(dir, 'web/a.js'), '3;\n');
  assert.deepEqual([await go(both), [...ran]], [['pass', 'reused'], ['web']]);
  const again = await runSuites(both, { runner, root: dir, passes: () => passes(dir) });
  assert.match(summarizeRun({ at: 0, selection: 'changed', partial: true, notes: [], results: again, ok: true }), /^0 suite\(s\) passed, 2 reused from an earlier pass/);

  code = 1;
  writeFileSync(join(dir, 'web/a.js'), '4;\n');
  assert.deepEqual(await go(both), ['fail', 'reused']);
  code = 0;
  assert.deepEqual([await go(both), await go(both)], [['pass', 'reused'], ['pass', 'reused']], 'web failed on these files, so it runs each time');

  let n = 0;
  writeFileSync(join(dir, 'web/a.js'), '5;\n');
  const flaky: Runner = async () => ({ exitCode: n++ ? 0 : 1, output: '', ms: 1 });
  assert.deepEqual(await go([both[0]!], { runner: flaky, retries: 1 }), ['flaky']);
  assert.deepEqual(await go([both[0]!]), ['pass']);
  const e2e = [suite(dir, 'api', 'e2e', 'e')];
  assert.deepEqual([await go(e2e), await go(e2e)], [['pass'], ['pass']]);
  const edits: Runner = async () => { writeFileSync(join(dir, 'api/a.js'), `${n++};\n`); return { exitCode: 0, output: '', ms: 1 }; };
  writeFileSync(join(dir, 'api/a.js'), 'x;\n');
  assert.deepEqual(await go([both[1]!], { runner: edits }), ['pass']);
  assert.deepEqual(await go([both[1]!]), ['pass'], 'the pass was for files that are no longer there');
});

test('projects overlap in time up to the limit, one project keeps its order, and results keep theirs', async () => {
  const log: string[] = [];
  let now = 0; let most = 0;
  const work = async (x: string): Promise<string> => { log.push(`+${x}`); most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 30)); now--; log.push(`-${x}`); return x.toUpperCase(); };
  const items = ['a1', 'a2', 'b1', 'c1'];
  assert.deepEqual(await together(items, (x) => x[0]!, 2, work), ['A1', 'A2', 'B1', 'C1']);
  assert.equal(most, 2);
  assert.ok(log.indexOf('+a2') > log.indexOf('-a1'), log.join(' '));
  assert.ok(log.indexOf('+b1') < log.indexOf('-a1'), log.join(' '));
  most = 0;
  await together(items, (x) => x[0]!, 1, work);
  assert.equal(most, 1);
});

test('standards check reuses a step that passed, runs it with --no-cache, and runs it again after an edit', async () => {
  const dir = repo({ 'package.json': '{}\n', 'a.js': '', '.onecrew/standards.json': JSON.stringify({ ...defaultOptions('x'), packs: [], steps: { fast: [{ id: 'types', command: 'node a.js' }], full: [], pr: [] } }) });
  const m = machine({ ONECREW_TRUST: '1', CI: '', GITHUB_ACTIONS: '' });
  const check = async (...more: string[]) => (await m.run(dir, 'standards', 'check', '--only', 'step:types', ...more)).text;
  assert.match(await check(), /^pass +step:types/m);
  const second = await check();
  assert.match(second, /^reused +step:types +reused: passed at .*--no-cache runs it/m);
  assert.match(second, /0 passed, 1 reused from an earlier pass \(they did not run now\)/);
  assert.match(await check('--no-cache'), /^pass +step:types/m);
  writeFileSync(join(dir, 'a.js'), '1;\n');
  assert.match(await check(), /^pass +step:types/m);
});

const kit = (pr: Step[]) => renderTemplates({ ...defaultOptions('x', 'strict'), steps: { fast: [], full: [], pr } });
const renderCi = (pr: Step[]): string => kit(pr).find((t) => t.path.endsWith('onecrew-checks.yml'))!.content;

test('the validation rule is installed and named to every agent', () => {
  const at = '.claude/rules/validation-policy.md';
  const files = new Map(kit([]).map((t) => [t.path, t.content]));
  for (const say of ['tests --changed', 'standards check --affected', 'nightly and before a release', 'Never run the full tier for one change', 'standards check --tier full', 'tests select', 'Reused, skipped or partial is never "passed"', 'sign-in']) assert.ok(files.get(at)!.includes(say), say);
  for (const f of ['AGENTS.md', 'GEMINI.md']) assert.ok(files.get(f)!.includes(at), f);
});

test('the CI file has a job a project, dependency caches, one run a pull request, and one job that fails when any did', () => {
  const text = renderCi([{ id: 'types', command: 'npm run types' }, { id: 'web', command: 'npm test', dir: 'web' }, { id: 'web2', command: 'npm run e2e', dir: 'web' }, { id: 'api', command: 'uv run pytest', dir: 'svc/api' }]);
  assert.match(text, /^ {2}project-root:$[\s\S]*^ {2}project-web:$[\s\S]*^ {2}project-svc-api:$[\s\S]*^ {2}checks:$/m);
  assert.equal(text.match(/run: npm (test|run e2e)$/gm)?.length, 2);
  assert.match(text, /cache-dependency-path: web\/package-lock\.json/);
  assert.match(text, /cache-dependency-glob: svc\/api\/uv\.lock/);
  assert.match(text, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  const last = text.slice(text.indexOf('\n  checks:'));
  assert.match(last, /if: always\(\)\n {4}needs: \[changes, project-root, project-web, project-svc-api\]/);
  for (const result of ['failure', 'cancelled']) assert.ok(last.includes(`contains(needs.*.result, '${result}')`), result);
  assert.ok(last.includes("needs.changes.result != 'success'"), 'a skipped project is only right when the choice was made');
  assert.doesNotMatch(text.slice(text.indexOf('  project-root:'), text.indexOf('  project-web:')), /if: needs\.changes/);
  assert.match(text, /schedule:\n {4}- cron:/);
  const one = renderCi([{ id: 'test', command: 'npm test' }]);
  assert.doesNotMatch(one, /changes:/);
  assert.ok(one.includes("contains(needs.*.result, 'skipped')"));
  assert.match(renderCi([]), /No steps configured/);
});

test('the CI file runs the projects a change can affect, and all of them on any doubt', { skip: process.platform === 'win32' ? 'the job runs on Linux' : false }, () => {
  const text = renderCi([{ id: 'a', command: 'npm test', dir: 'web' }, { id: 'b', command: 'npm test', dir: 'svc/api' }, { id: 'c', command: 'npm test', dir: "it's here" }]);
  const from = text.indexOf('          dirs=(');
  const script = text.slice(from, text.indexOf('\n  project-', from)).replace(/^ {10}/gm, '');
  const files = { 'web/a.js': "fetch('/x');\n", 'svc/api/a.js': '1;\n', "it's here/a.js": "import '../svc/api/a.js';\n", 'shared.json': '{}\n', 'README.md': 'x\n', 'web/README.md': 'x\n' };
  const dir = repo(files);
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const base = git('rev-parse', 'HEAD');
  const picked = (event: string, from: string): string => {
    const out = join(dir, '.git/out');
    rmSync(out, { force: true });
    execFileSync('bash', ['-e', '-o', 'pipefail', '-c', script], { cwd: dir, env: { ...process.env, EVENT: event, BASE: from, GITHUB_OUTPUT: out }, stdio: 'pipe' });
    return readFileSync(out, 'utf8').trim().split('\n').map((l) => l.replace(/^project-/, '')).filter((l) => l.endsWith('=1')).map((l) => l.slice(0, -2)).join(' ');
  };
  const after = (file: string): string => {
    git('checkout', '-q', '-B', 'work', base);
    writeFileSync(join(dir, file), 'changed\n');
    git('commit', '-qam', 'x');
    return picked('pull_request', base);
  };
  const all = 'web svc-api it-s-here';
  assert.equal(after('web/a.js'), 'web');
  assert.equal(after('svc/api/a.js'), 'svc-api it-s-here', 'a project that names the changed one');
  assert.equal(after("it's here/a.js"), 'it-s-here');
  assert.equal(after('README.md'), '', 'a document of no project');
  assert.equal(after('web/README.md'), 'web');
  assert.equal(after('shared.json'), all, 'a file of no project');
  assert.equal(picked('schedule', ''), all, 'nightly');
  assert.equal(picked('push', '0'.repeat(40)), all, 'a push whose start is unknown');
});

test('a run that writes its own ignored folder is reused, and one a file was saved during is not', () => {
  const dir = repo({ ...FILES, '.gitignore': 'build/\nnode_modules/\n' });
  const write = (file: string, text: string): void => { mkdirSync(join(dir, file, '..'), { recursive: true }); writeFileSync(join(dir, file), text); };
  const before = passes(dir);
  assert.ok(before.key('t', 'web'));
  write('web/build/out.js', '1\n');
  const built = passes(dir).keyAfter(before, 't', 'web');
  assert.notEqual(built, before.key('t', 'web'));
  before.record(built, true);
  assert.ok(passes(dir).passedAt(passes(dir).key('t', 'web')), 'nothing changed since the run ended');
  const second = passes(dir);
  second.key('t', 'web');
  write('web/a.js', '3;\n');
  assert.equal(passes(dir).keyAfter(second, 't', 'web'), null);
});
