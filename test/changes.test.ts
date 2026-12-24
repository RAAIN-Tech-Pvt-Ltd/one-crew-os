// What a run changed: per file, attributed, with the user's own work left alone, and a patch that reproduces it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { changesCommand, inScope, inspect, patchFor, renderChanges, snapshot } from '../src/core/changes.ts';

const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
const put = (root: string, rel: string, text: string): void => { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), text); };

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-changes-'));
  git(dir, 'init', '-q', '-b', 'main');
  put(dir, 'src/a.ts', 'one\ntwo\nthree\n');
  put(dir, 'src/b.ts', 'keep\n');
  put(dir, 'src/old-name.ts', 'a long enough body\nfor rename detection\nto work well\nacross lines\n');
  put(dir, 'docs/readme.md', 'hello\n');
  put(dir, 'user.txt', 'mine\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  return dir;
}

test('added, modified, renamed and deleted files are listed with line counts, scope, and the reason and task', () => {
  const dir = repo();
  const base = snapshot(dir, { scope: ['src/'], task: 'T-9', reason: 'speed up a' });
  put(dir, 'src/a.ts', 'one\nTWO\nthree\nfour\n');
  rmSync(join(dir, 'src/b.ts'));
  renameSync(join(dir, 'src/old-name.ts'), join(dir, 'src/new-name.ts'));
  put(dir, 'src/fresh.ts', 'x\ny\n');
  put(dir, 'docs/readme.md', 'hello\nworld\n');
  const c = inspect(dir, base);
  const by = Object.fromEntries(c.files.map((f) => [f.path, f]));
  assert.deepEqual(Object.keys(by).sort(), ['docs/readme.md', 'src/a.ts', 'src/b.ts', 'src/fresh.ts', 'src/new-name.ts']);
  assert.deepEqual([by['src/a.ts']!.kind, by['src/a.ts']!.added, by['src/a.ts']!.removed], ['modified', 2, 1]);
  assert.deepEqual([by['src/b.ts']!.kind, by['src/b.ts']!.removed], ['deleted', 1]);
  assert.deepEqual([by['src/fresh.ts']!.kind, by['src/fresh.ts']!.added], ['added', 2]);
  assert.deepEqual([by['src/new-name.ts']!.kind, by['src/new-name.ts']!.oldPath], ['renamed', 'src/old-name.ts']);
  assert.deepEqual(c.unexpected, ['docs/readme.md'], 'a file outside src/ is named');
  assert.equal(c.task, 'T-9');
  assert.equal(c.reason, 'speed up a');
  assert.equal(c.totals.files, 5);
  assert.match(renderChanges(c).join('\n'), /OUTSIDE SCOPE[\s\S]*Changed outside the declared scope: docs\/readme\.md/);
  // One file's diff, by its path or, for a rename, its old path; nothing for a file the run did not change.
  assert.match(patchFor(c, 'src/a.ts')!, /^diff --git a\/src\/a\.ts b\/src\/a\.ts[\s\S]*-two\n\+TWO/);
  assert.doesNotMatch(patchFor(c, 'src/a.ts')!, /fresh\.ts/, 'only that file\'s section');
  assert.match(patchFor(c, 'src/old-name.ts')!, /rename to src\/new-name\.ts/);
  assert.equal(patchFor(c, './src/fresh.ts')!.includes('+x'), true);
  assert.equal(patchFor(c, 'user.txt'), undefined);
});

test('the person’s own uncommitted changes are not counted, and a change on top of them is flagged', () => {
  const dir = repo();
  put(dir, 'user.txt', 'mine\nand my edit\n');
  put(dir, 'scratch.md', 'my notes\n');
  put(dir, 'src/b.ts', 'keep\nmy tweak\n');
  const base = snapshot(dir);
  put(dir, 'src/a.ts', 'changed\n');
  put(dir, 'src/b.ts', 'keep\nmy tweak\nthe run added this\n');
  const c = inspect(dir, base);
  assert.deepEqual(c.preExisting, ['scratch.md', 'user.txt']);
  assert.deepEqual(c.files.map((f) => [f.path, f.overUserChanges]), [['src/a.ts', false], ['src/b.ts', true]]);
  assert.match(renderChanges(c).join('\n'), /src\/b\.ts.*ON TOP OF YOUR CHANGES/);
  assert.match(renderChanges(c).join('\n'), /Your own uncommitted changes, left alone and not counted: scratch\.md, user\.txt/);
});

test('uncommitted work of the person that disappeared is named', () => {
  const dir = repo();
  put(dir, 'user.txt', 'mine\nunsaved idea\n');
  const base = snapshot(dir);
  git(dir, 'checkout', '--', 'user.txt');
  const c = inspect(dir, base);
  assert.deepEqual(c.discardedUserChanges, ['user.txt']);
  assert.match(renderChanges(c).join('\n'), /Your uncommitted changes are gone from: user\.txt/);
});

test('a commit made during the run still counts, and the patch from the record alone reproduces the final files', () => {
  const dir = repo();
  put(dir, 'user.txt', 'mine\nmy edit\n');
  const base = snapshot(dir, { scope: ['src/'] });
  put(dir, 'src/a.ts', 'one\nTWO\nthree\nfour\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'run commit', '--', 'src/a.ts');
  rmSync(join(dir, 'src/b.ts'));
  renameSync(join(dir, 'src/old-name.ts'), join(dir, 'src/new-name.ts'));
  put(dir, 'src/fresh.ts', 'x\ny');
  writeFileSync(join(dir, 'src/blob.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
  const c = inspect(dir, base);
  assert.notEqual(c.currentHead, c.baseHead);
  assert.ok(c.files.some((f) => f.path === 'src/a.ts'), 'the committed change is included');
  assert.ok(!c.files.some((f) => f.path === 'user.txt'));
  assert.ok(c.files.find((f) => f.path === 'src/blob.bin')!.binary);

  // reproduce: a fresh checkout of the base commit plus the patch from the record
  const clone = mkdtempSync(join(tmpdir(), 'crew-changes-clone-'));
  git(clone, 'init', '-q', '-b', 'main');
  git(clone, 'config', 'core.autocrlf', 'false');
  git(clone, 'fetch', '-q', dir, base.head);
  git(clone, 'checkout', '-q', '--detach', base.head);
  const patchFile = join(clone, '..', `${base.head.slice(0, 8)}.patch`);
  writeFileSync(patchFile, c.patch);
  git(clone, 'apply', '--index', patchFile);
  for (const f of ['src/a.ts', 'src/new-name.ts', 'src/fresh.ts']) assert.equal(readFileSync(join(clone, f), 'utf8'), readFileSync(join(dir, f), 'utf8'), f);
  assert.deepEqual([...readFileSync(join(clone, 'src/blob.bin'))], [0, 1, 2, 3, 0, 255]);
  assert.throws(() => readFileSync(join(clone, 'src/b.ts')), 'the deleted file is gone');
  assert.throws(() => readFileSync(join(clone, 'src/old-name.ts')), 'the renamed file moved');
  assert.equal(readFileSync(join(clone, 'user.txt'), 'utf8'), 'mine\n', 'the person’s own edit is not in the patch');
});

test('scope matching: folders, single and double stars, exact files', () => {
  assert.ok(inScope('src/a.ts', []) && inScope('src/a.ts', ['src/']) && inScope('src/a.ts', ['src/*.ts']) && inScope('src/x/a.ts', ['src/**']) && inScope('README.md', ['README.md']));
  assert.ok(!inScope('src/x/a.ts', ['src/*.ts']) && !inScope('docs/a.md', ['src/']) && !inScope('src/a.tsx', ['src/*.ts']));
});

test('onecrew changes start, show and save', () => {
  const dir = repo();
  const data = mkdtempSync(join(tmpdir(), 'crew-changes-data-'));
  const out: string[] = [];
  assert.equal(changesCommand(['show'], dir, data, (t) => out.push(t)), 1);
  assert.match(out.join('\n'), /No baseline/);
  assert.equal(changesCommand(['start', '--scope', 'src/', '--task', 'T-1'], dir, data, () => undefined), 0);
  put(dir, 'src/a.ts', 'changed\n');
  put(dir, 'docs/x.md', 'new\n');
  out.length = 0;
  assert.equal(changesCommand(['show'], dir, data, (t) => out.push(t)), 0);
  assert.match(out.join('\n'), /2 file\(s\) changed[\s\S]*task T-1[\s\S]*outside the declared scope: docs\/x\.md/);
  const file = join(data, 'record.json');
  assert.equal(changesCommand(['save', file], dir, data, () => undefined), 0);
  const rec = JSON.parse(readFileSync(file, 'utf8')) as { patch: string; totals: { files: number } };
  assert.equal(rec.totals.files, 2);
  assert.match(rec.patch, /diff --git a\/docs\/x\.md[\s\S]*diff --git a\/src\/a\.ts|diff --git a\/src\/a\.ts[\s\S]*diff --git a\/docs\/x\.md/);
  assert.equal(changesCommand(['bogus'], dir, data, () => undefined), 2);
});

test('inspecting never changes the person’s own staging area', () => {
  const dir = repo();
  put(dir, 'user.txt', 'mine\nstaged edit\n');
  git(dir, 'add', 'user.txt');
  put(dir, 'src/a.ts', 'unstaged edit\n');
  put(dir, 'untracked.txt', 'x\n');
  const base = snapshot(dir);
  put(dir, 'src/b.ts', 'run edit\n');
  const before = git(dir, 'status', '--porcelain');
  assert.match(before, /^M  user\.txt$/m, 'staged before');
  inspect(dir, base);
  inspect(dir, base);
  assert.equal(git(dir, 'status', '--porcelain'), before, 'nothing was staged, unstaged or removed');
});
