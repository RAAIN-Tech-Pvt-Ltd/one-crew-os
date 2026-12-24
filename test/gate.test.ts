// The commit gate: what it lets through and, as important, what it still refuses.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runChecks } from '../src/core/standards/checks.ts';
import { runHook } from '../src/core/standards/hooks.ts';
import { defaultOptions, saveOptions } from '../src/core/standards/options.ts';
import { gitWrites } from '../src/core/standards/shell.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-gate-home-'));

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-gate-'));
  execFileSync('git', ['init', '-q', root]);
  return root;
}

test('a lockfile passes only together with its own package.json', async () => {
  const root = repo();
  const o = defaultOptions('demo');
  const verdict = async (files: string[]) => (await runChecks(root, o, { tier: 'fast', files, only: ['protect.paths'] })).ok;
  assert.equal(await verdict(['package-lock.json']), false, 'on its own it was edited by hand');
  assert.equal(await verdict(['package-lock.json', 'package.json']), true);
  assert.equal(await verdict(['web/yarn.lock', 'web/package.json']), true);
  assert.equal(await verdict(['web/package-lock.json', 'package.json']), false, 'another folder\'s manifest does not count');
  assert.equal(await verdict(['Cargo.lock', 'package.json']), false, 'other lockfiles are as protected as before');
  assert.equal(await verdict(['package-lock.json', 'package.json', '.env']), false);
});

test('commands that run git are found; text that only mentions it is not', () => {
  const verbs = (line: string) => gitWrites(line, process.cwd()).map((w) => w.verb);
  for (const line of ['git commit -m x', 'npm test && git push', 'git -c a=b commit', 'X=1 git commit', 'bash -c "git commit -m x"', 'if git push; then echo; fi', 'echo $(git push)', "bash <<'EOF'\ngit commit -m x\nEOF", "git commit -F - <<'EOF'\nmessage\nEOF", 'find . -exec git commit {} ;']) {
    assert.ok(verbs(line).length > 0, line);
  }
  for (const line of ['echo "git commit"', 'node tool.js work add "the hook checks git commit and git push"', "cat > notes.md <<'EOF'\nrun git push\nEOF", 'git log --grep=commit', 'git status']) {
    assert.deepEqual(verbs(line), [], line);
  }
});

test('the hook refuses a failing commit here and leaves a commit in another repository alone', async () => {
  const here = repo();
  const other = repo();
  saveOptions(here, defaultOptions('demo'));
  mkdirSync(join(here, 'src'));
  writeFileSync(join(here, 'src', 'key.js'), `const k = 'ghp_${'a'.repeat(36)}';\n`);
  execFileSync('git', ['-C', here, 'add', '-A']);
  const run = async (command: string) => (await runHook('verify-commit', JSON.stringify({ cwd: here, tool_name: 'Bash', tool_input: { command } }), {}, here)).code;
  const slash = other.split(String.fromCharCode(92)).join('/');
  assert.equal(await run('git commit -m x'), 2);
  assert.equal(await run(`git -C "${slash}" commit -m x`), 0);
  assert.equal(await run(`cd "${slash}" && git commit -m x`), 0);
  assert.equal(await run(`git -C "${slash}" commit -m x && git commit -m y`), 2, 'one of them is here');
  assert.equal(await run('git -C "$SOMEWHERE" commit -m x'), 2, 'unknown folder: check');
  assert.equal(await run('echo "git commit"'), 0);
});
