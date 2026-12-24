// deps, clean and health only report; and a session brief that cannot arrive is said so.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { installStandards } from '../src/core/standards/install.ts';
import { defaultOptions } from '../src/core/standards/options.ts';
import { governance } from '../src/core/tools/toolbox.ts';
import { clean, deps, health } from '../src/core/tools/upkeep.ts';
import { stillRunning } from '../src/ui/repl.ts';

const git = (root: string, ...a: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { stdio: 'pipe' });

// Every repository made here is removed when the file's tests end, so runs leave nothing in the temp folder.
const made: string[] = [];
after(() => { for (const root of made) rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 }); });

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-upkeep-'));
  made.push(root);
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, '.gitignore'), 'build/\n');
  writeFileSync(join(root, 'package.json'), '{"name":"x","dependencies":{"left-pad":"1.0.0"}}');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'first');
  return root;
}

const ctx = (root: string, o = defaultOptions('demo')) => ({ root, o, session: 's', agent: 'test' });

test('clean reports what could go, with the command, and deletes nothing', () => {
  const root = repo();
  mkdirSync(join(root, 'build'));
  writeFileSync(join(root, 'build', 'out.bin'), 'x'.repeat(2000));
  git(root, 'branch', 'finished');
  writeFileSync(join(root, 'package.json'), '{"name":"y"}');
  git(root, 'stash');
  const r = clean(ctx(root));
  const text = r.rows.map((x) => `${x.label} ${x.detail ?? ''}`).join('\n');
  assert.match(text, /ignored build output and caches/);
  assert.match(text, /build\//);
  assert.match(text, /1 local branch\(es\) already merged into main finished/);
  assert.match(text, /1 stash\(es\)/);
  assert.ok(existsSync(join(root, 'build', 'out.bin')), 'nothing was deleted');
  assert.match(execFileSync('git', ['-C', root, 'branch'], { encoding: 'utf8' }), /finished/);
});

test('deps never passes what it could not compare', async () => {
  const r = await deps(ctx(repo()));
  const npm = r.rows.find((x) => x.label.startsWith('npm'));
  assert.equal(npm?.level, 'skip', 'no node_modules: skipped, not passed');
  assert.ok(!r.rows.some((x) => x.level === 'pass' && x.label.startsWith('npm')));
});

test('health shows what is missing as skipped and what is waiting', () => {
  const r = health({ root: repo(), o: null, session: 's', agent: 'test' });
  const row = (label: RegExp) => r.rows.find((x) => label.test(x.label));
  assert.equal(row(/governance/)?.level, 'skip');
  assert.equal(row(/work map/)?.level, 'skip');
  assert.match(row(/git: main/)?.detail ?? '', /no upstream/);
});

test('a session brief that cannot arrive is reported, without running what the repository names', () => {
  const root = repo();
  const o = { ...defaultOptions('demo'), onecrewCommand: 'definitely-not-installed-here', agentPointers: false };
  installStandards(root, o, { actions: {} });
  const missing = governance(ctx(root, o)).rows.find((x) => x.label.includes('brief'));
  assert.equal(missing?.level, 'warn');
  assert.match(missing?.detail ?? '', /cannot be found/);
  writeFileSync(join(root, 'entry.js'), 'process.exit(1)');
  const here = { ...o, onecrewCommand: 'node entry.js' };
  installStandards(root, here, { actions: { 'agent-hooks': 'fix' } });
  assert.equal(governance(ctx(root, here)).rows.find((x) => x.label.includes('brief'))?.level, 'pass', 'the script was not run: it would have exited 1');
});

test('on exit nothing is claimed to be running when the daemon cannot answer', () => {
  assert.deepEqual(stillRunning(null), []);
  assert.deepEqual(stillRunning({ entries: [{ name: 'api', state: 'running' }, { name: 'web', state: 'stopped' }] } as never), ['api']);
});
