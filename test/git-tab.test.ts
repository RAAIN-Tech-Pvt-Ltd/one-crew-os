// The Git tab shows a real repository, and publishing from it is the typed command, which asks and refuses the base.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as g from '../src/core/git/git.ts';
import { callRepo } from '../src/core/repo/api.ts';
import { runRepo } from '../src/core/repo/commands.ts';
import { defaultOptions } from '../src/core/standards/options.ts';
import { gitSectionRows } from '../src/ui/gitview.ts';
import { makeRepo } from './helpers.ts';

test('the tab shows branch, changed files and recent commits of a scratch repository', async () => {
  const r = makeRepo();
  const o = defaultOptions('demo');
  g.createBranch(r.root, o, 'feat/tab');
  r.write('kept.txt', 'one\n');
  g.stage(r.root, ['kept.txt']);
  await g.commit(r.root, o, { message: 'feat: keep a file' });
  r.write('kept.txt', 'two\n');
  r.write('new.txt', 'x\n');
  const data = { status: g.status(r.root), branches: g.branches(r.root, o), commits: g.log(r.root, 5) };
  const screen = (['changes', 'history'] as const).flatMap((s) => gitSectionRows(s, data, 100)).map((x) => x.text).join('\n');
  assert.match(screen, /^feat\/tab/);
  assert.match(screen, /STATE +FILE/);
  assert.match(screen, /modified +kept\.txt/);
  assert.match(screen, /new\.txt/);
  assert.match(screen, /feat: keep a file/);
});

test('git push asks first when someone can answer, and a script is not stopped to be asked', async () => {
  const run = async (argv: string[], answer: string | null) => {
    const calls: string[] = [];
    const asked: string[] = [];
    await runRepo(argv, {
      call: async <T>(method: string) => { calls.push(method); return { branch: 'feat/tab', output: '', checks: null } as T; },
      out: () => undefined, json: false, cwd: '.', who: { session: 's', agent: 'human' },
      ask: answer === null ? null : async (q: string) => { asked.push(q); return answer; },
    });
    return { calls, asked };
  };
  const no = await run(['git', 'push'], 'n');
  assert.deepEqual([no.calls, no.asked.length], [[], 1], 'declined: the same git.push is never called');
  assert.deepEqual((await run(['git', 'push'], 'y')).calls, ['git.push']);
  assert.deepEqual((await run(['git', 'push', '--yes'], 'n')).calls, ['git.push']);
  assert.deepEqual((await run(['git', 'push'], null)).calls, ['git.push']);
});

test('a push to the base branch is refused', async () => {
  const r = makeRepo();
  await assert.rejects(g.push(r.root, defaultOptions('demo'), { noCheck: true }), /refusing to push to the base branch|detached|no commits/);
});

test('a scope shows one project\'s changes and history, not the whole repository\'s', async () => {
  const r = makeRepo({ 'README.md': 'readme\n', 'api/package.json': '{"name":"api","scripts":{"dev":"node ."}}\n' });
  const o = defaultOptions('demo');
  g.createBranch(r.root, o, 'feat/scope');
  r.write('api/inside.txt', 'change\n');
  r.write('outside.txt', 'change\n');
  const scoped = g.status(r.root, 'api');
  const whole = g.status(r.root);
  assert.deepEqual(scoped.untracked, ['api/inside.txt'], 'only what changed under the project');
  assert.deepEqual([...whole.untracked].sort(), ['api/inside.txt', 'outside.txt']);
  g.stage(r.root, ['outside.txt']);
  await g.commit(r.root, o, { message: 'chore: root only' });
  const scopedLog = g.log(r.root, 10, 'api').map((c) => c.subject);
  const wholeLog = g.log(r.root, 10).map((c) => c.subject);
  assert.ok(wholeLog.includes('chore: root only'));
  assert.ok(!scopedLog.includes('chore: root only'), 'a commit outside the project is not its history');
  assert.ok(scopedLog.includes('chore: init'), 'the commit that created the project still is');
});

test('the api scopes git.status and git.log to a named project, and refuses a name that is no project', async () => {
  const r = makeRepo({ 'README.md': 'readme\n', 'api/package.json': '{"name":"api","scripts":{"dev":"node ."}}\n' });
  r.write('api/inside.txt', 'change\n');
  r.write('outside.txt', 'change\n');
  const scoped = await callRepo(r.root, 'git.status', { project: 'api' }) as ReturnType<typeof g.status>;
  assert.deepEqual(scoped.untracked, ['api/inside.txt']);
  const whole = await callRepo(r.root, 'git.status', {}) as ReturnType<typeof g.status>;
  assert.deepEqual([...whole.untracked].sort(), ['api/inside.txt', 'outside.txt']);
  const scopedLog = await callRepo(r.root, 'git.log', { project: 'api', n: 5 }) as ReturnType<typeof g.log>;
  assert.ok(scopedLog.every((c) => c.subject === 'chore: init'));
  await assert.rejects(callRepo(r.root, 'git.status', { project: 'nope' }), /no project 'nope' in this workspace/);
  await assert.rejects(callRepo(r.root, 'git.log', { project: 'nope' }), /no project 'nope' in this workspace/);
});
