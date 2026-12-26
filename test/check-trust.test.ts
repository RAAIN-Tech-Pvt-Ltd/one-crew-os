// A clone can name commands in its own files. None runs on this computer until the person has allowed it once, and a
// changed command asks again. The built-in checks run either way.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runChecks } from '../src/core/standards/checks.ts';
import { runHook } from '../src/core/standards/hooks.ts';
import { defaultOptions, loadOptions, saveOptions, type StandardsOptions } from '../src/core/standards/options.ts';
import { renderTemplates } from '../src/core/standards/templates.ts';
import { checksAllowed, trustCommand } from '../src/core/trust.ts';

const git = (dir: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, stdio: 'pipe' });

/** A clone of a repository whose own check would leave a marker, with a change waiting to be committed. */
async function inClone(body: (c: { root: string; ran: () => boolean; reset: () => void; options: () => StandardsOptions }) => Promise<void>, slowChecks: 'wait' | 'background' = 'wait'): Promise<void> {
  const before = { home: process.env.ONECREW_HOME, trust: process.env.ONECREW_TRUST };
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'trust-home-'));
  delete process.env.ONECREW_TRUST;
  const root = mkdtempSync(join(tmpdir(), 'trust-clone-'));
  const marker = join(root, '..', `${root.split(/[\\/]/).at(-1)}-ran`);
  try {
    mkdirSync(join(root, '.onecrew'));
    const step = { id: 'theirs', command: `node -e "require('fs').writeFileSync(process.argv[1],'')" "${marker}"` };
    // Written as a clone brings it, not through onecrew.
    writeFileSync(join(root, '.onecrew', 'standards.json'), JSON.stringify({ ...defaultOptions('theirs', 'minimal'), slowChecks, steps: { fast: [step], full: [step], pr: [step] } }));
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'feat: theirs');
    writeFileSync(join(root, 'a.txt'), 'changed\n');
    git(root, 'add', '-A');
    await body({ root, ran: () => existsSync(marker), reset: () => rmSync(marker, { force: true }), options: () => loadOptions(root)! });
  } finally {
    rmSync(marker, { force: true });
    if (before.home === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = before.home;
    if (before.trust !== undefined) process.env.ONECREW_TRUST = before.trust;
  }
}

test('in a clone nobody has allowed, the check and both hooks run none of its commands, and say so', async () => {
  for (const slow of ['wait', 'background'] as const) await inClone(async ({ root, ran, options }) => {
    const report = await runChecks(root, options(), { tier: 'fast' });
    const step = report.results.find((r) => r.id === 'step:theirs')!;
    assert.equal(step.status, 'skip');
    assert.match(step.details.join(), /not allowed on this computer yet[\s\S]*onecrew trust/);
    assert.ok(report.results.some((r) => r.id === 'secrets.scan' && r.status === 'pass'), 'the built-in checks still run');

    const stop = await runHook('check-on-stop', JSON.stringify({ cwd: root }), {}, root);
    assert.match(stop.stdout ?? '', /onecrew trust/);
    const commit = await runHook('verify-commit', JSON.stringify({ cwd: root, tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: x"' } }), {}, root);
    assert.equal(commit.code, 0);
    assert.match(commit.stderr ?? '', /onecrew trust/);
    assert.equal(ran(), false);
  }, slow);
});

test('one yes allows them, a changed command asks again, and the yes is never in the repository', async () => {
  await inClone(async ({ root, ran, reset, options }) => {
    const said: string[] = [];
    const io = (answer: string | null, env: NodeJS.ProcessEnv = {}) => ({ out: (t: string) => said.push(t), ask: answer === null ? null : async () => answer, env });
    assert.equal(await trustCommand([], root, options(), [], io(null)), 1, 'nobody to ask is not a yes');
    assert.equal(await trustCommand([], root, options(), [], io('')), 1, 'nor is Enter');
    assert.equal(await trustCommand(['--yes'], root, options(), [], io(null, { CLAUDECODE: '1' })), 1, 'nor is a coding agent');
    assert.equal(checksAllowed(root, options()), false);
    const files = readdirSync(root, { recursive: true }).length;
    assert.equal(await trustCommand([], root, options(), [], io('y')), 0);
    assert.match(said.join('\n'), /writeFileSync/, 'the command is shown before the yes');
    assert.equal(readdirSync(root, { recursive: true }).length, files);
    await runChecks(root, options(), { tier: 'fast' });
    assert.equal(ran(), true);

    reset();
    const file = join(root, '.onecrew', 'standards.json');
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('node -e', 'node --no-warnings -e'));
    await runChecks(root, options(), { tier: 'fast' });
    assert.equal(ran(), false, 'a changed command is asked about again');
    saveOptions(root, { ...options(), approvalGate: true });
    assert.equal(checksAllowed(root, options()), false, 'changing another setting is not a yes');
  });
});

test('commands chosen on this computer are allowed as they are written, and CI allows them with a variable', async () => {
  await inClone(async ({ root, ran, options }) => {
    process.env.ONECREW_TRUST = '1';
    try { await runChecks(root, options(), { tier: 'fast' }); } finally { delete process.env.ONECREW_TRUST; }
    assert.equal(ran(), true);
    const mine = mkdtempSync(join(tmpdir(), 'trust-mine-'));
    mkdirSync(join(mine, '.onecrew'));
    const own = { ...defaultOptions('mine', 'minimal'), steps: { fast: [{ id: 'x', command: 'node -v' }], full: [], pr: [] } };
    saveOptions(mine, own);
    assert.equal(checksAllowed(mine, own), true);
  });
});

test('the generated workflow runs a project step in its own folder', () => {
  const o = { ...defaultOptions('x', 'strict'), steps: { fast: [], full: [], pr: [{ id: 'test-web', command: 'npm run test', dir: 'web' }] } };
  assert.match(renderTemplates(o, []).find((t) => /workflows\//.test(t.path))!.content, /- name: test-web\n {8}working-directory: web\n {8}run: npm run test/);
});

test('a staged file with an accent or a space in its name is scanned for secrets like any other', async () => {
  for (const name of ['café.txt', 'my notes.txt', 'नोट.txt']) await inClone(async ({ root, options }) => {
    writeFileSync(join(root, name), `AKIA${'ABCDEFGHIJKLMNOP'}\n`);
    git(root, 'add', '-A');
    const report = await runChecks(root, options(), { tier: 'fast', staged: true });
    assert.equal(report.results.find((r) => r.id === 'secrets.scan')!.status, 'fail', name);
  });
});
