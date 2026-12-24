// A public contribution is imported only when it is signed off and stays inside the published surface.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkContribution, type Manifest } from '../src/core/contribution.ts';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('scripts/release/public-manifest.json', root), 'utf8')) as Manifest;
const signed = (sha: string) => ({ sha, author: 'A <a@x.dev>', message: 'Fix it\n\nSigned-off-by: A <a@x.dev>' });

test('a signed change to published code passes; an unsigned one is refused', () => {
  assert.deepEqual(checkContribution([signed('1'.repeat(40))], ['src/cli.ts', 'test/cli.test.ts'], manifest).problems, []);
  const bad = checkContribution([{ sha: 'abcdef0123', author: 'A', message: 'Fix' }], ['src/cli.ts'], manifest);
  assert.match(bad.problems[0]!, /no Signed-off-by/);
});

test('closed, unpublished, escaping and protected paths are caught', () => {
  const c = checkContribution([signed('2'.repeat(40))], ['closed/platform/billing.ts', 'apps/onecrew-website/x.md', '../etc/passwd', 'LICENSE', 'scripts/release/sync-public.mjs'], manifest);
  assert.ok(c.problems.some((p) => /closed\/platform\/billing.ts.*closed/.test(p)));
  assert.ok(c.problems.some((p) => /apps\/onecrew-website\/x.md.*closed/.test(p)));
  assert.ok(c.problems.some((p) => /outside the repository/.test(p)));
  assert.deepEqual(c.protectedTouched.sort(), ['LICENSE', 'scripts/release/sync-public.mjs']);
  assert.match(checkContribution([signed('4'.repeat(40))], ['docs/setup.md'], manifest).problems[0]!, /describe the mistake in an issue/);
  assert.ok(checkContribution([signed('3'.repeat(40))], ['src/cli.ts'], manifest, true).problems.some((p) => /runtime dependency/.test(p)));
});

test('the import script keeps the author and sign-off, and refuses an unsigned or protected contribution', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-import-'));
  // The script runs with the same settings, or a computer that converts line endings sees every file as changed.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', env }).trim();
  try {
    const pub = join(dir, 'public');
    const priv = join(dir, 'private');
    const who = (cwd: string) => { sh(cwd, 'config', 'user.name', 'Maint'); sh(cwd, 'config', 'user.email', 'm@x.dev'); };
    const start = (cwd: string, files: Record<string, string>) => {
      for (const [f, text] of Object.entries(files)) { mkdirSync(join(cwd, f, '..'), { recursive: true }); writeFileSync(join(cwd, f), text); }
      sh(cwd, 'init', '-q', '-b', 'main'); who(cwd); sh(cwd, 'add', '.'); sh(cwd, 'commit', '-q', '-m', 'base');
    };
    // Two repositories with nothing in common but the files, as a snapshot leaves them; the public README has another home here.
    start(pub, { 'src/a.ts': 'export const a = 1;\n', 'README.md': 'Read me\n' });
    start(priv, { 'src/a.ts': 'export const a = 1;\n', 'packaging/public/README.md': 'Read me\n', 'closed/x.ts': 'private\n' });
    const contribute = (branch: string, files: Record<string, string>, ...flags: string[]) => {
      sh(pub, 'checkout', '-q', 'main'); sh(pub, 'checkout', '-q', '-b', branch);
      for (const [f, text] of Object.entries(files)) writeFileSync(join(pub, f), text);
      sh(pub, 'add', '.'); sh(pub, '-c', 'user.name=Contrib', '-c', 'user.email=c@x.dev', 'commit', '-q', ...flags, '-m', `Change ${branch}`);
    };
    contribute('good', { 'src/a.ts': 'export const a = 2;\n' }, '-s');
    contribute('unsigned', { 'src/a.ts': 'export const a = 3;\n' });
    contribute('readme', { 'README.md': 'Read me first\n' }, '-s');
    const script = fileURLToPath(new URL('scripts/release/import-public-pr.mjs', root));
    const run = (ref: string, ...extra: string[]) => { const r = spawnSync(process.execPath, [script, '--remote', pub, '--ref', `refs/heads/${ref}`, '--skip-checks', ...extra], { cwd: priv, encoding: 'utf8', env }); return { code: r.status, out: r.stdout + r.stderr }; };

    const ok = run('good');
    assert.equal(ok.code, 0, ok.out);
    assert.match(ok.out, /authors kept: Contrib <c@x.dev>/);
    assert.match(sh(priv, 'log', '-1', '--format=%an|%cn|%B', 'contrib/refs-heads-good'), /Contrib\|Maint\|Change good[\s\S]*Signed-off-by: Contrib/);
    assert.equal(sh(priv, 'diff', '--name-only', 'main', 'contrib/refs-heads-good'), 'src/a.ts', 'nothing private is lost and nothing else comes along');
    assert.equal(sh(priv, 'merge-base', 'main', 'contrib/refs-heads-good'), sh(priv, 'rev-parse', 'main'), 'it merges like any branch of this repository');
    assert.equal(sh(priv, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');

    const bad = run('unsigned');
    assert.equal(bad.code, 1);
    assert.match(bad.out, /no Signed-off-by/);

    assert.match(run('readme').out, /touches protected paths \(packaging\/public\/README\.md\)/);
    const readme = run('readme', '--allow-protected');
    assert.equal(readme.code, 0, readme.out);
    assert.equal(sh(priv, 'show', 'contrib/refs-heads-readme:packaging/public/README.md'), 'Read me first');

    // What it changes has moved on here: nothing is half imported.
    writeFileSync(join(priv, 'src', 'a.ts'), 'export const b = 9;\n'); sh(priv, 'commit', '-q', '-a', '-m', 'rework');
    sh(priv, 'branch', '-D', 'contrib/refs-heads-good');
    const late = run('good');
    assert.equal(late.code, 1);
    assert.match(late.out, /no longer applies to main/);
    assert.equal(sh(priv, 'status', '--porcelain'), '');
    assert.equal(sh(priv, 'branch', '--list', 'contrib/refs-heads-good'), '');
    writeFileSync(join(priv, 'src', 'a.ts'), 'mine\n');
    assert.match(run('readme', '--allow-protected').out, /commit or stash your changes first/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
