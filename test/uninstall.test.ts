// Uninstall goes part by part, can keep any part, and never destroys what the person wrote.
import { machine, repo as gitRepo } from './module-helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { workspacePaths } from '../src/core/paths.ts';
import { uninstall } from '../src/core/uninstall.ts';
import { installStandards, gitConfig } from '../src/core/standards/install.ts';
import { applyPreset, defaultOptions } from '../src/core/standards/options.ts';
import { BACKUP, uninstallStandards } from '../src/core/standards/uninstall.ts';

const WORK = defaultOptions('x').workDir;

const repo = () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-uninstall-'));
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(join(root, 'AGENTS.md'), 'my own rules\n');
  const options = applyPreset(defaultOptions(root), 'strict');
  installStandards(root, options, { actions: {} });
  mkdirSync(join(root, options.workDir), { recursive: true });
  writeFileSync(join(root, options.workDir, 'queue.json'), '{}');
  writeFileSync(join(root, 'CLAUDE.md'), 'changed by me\n');
  return root;
};

test('everything the kit wrote goes; your files, your changes and the work map stay', () => {
  const root = repo();
  const { steps } = uninstallStandards(root);
  assert.ok(steps.every((s) => s.status === 'done'), JSON.stringify(steps.filter((s) => s.status !== 'done')));
  assert.ok(!existsSync(join(root, '.onecrew')));
  assert.ok(!existsSync(join(root, '.claude', 'rules')));
  assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), 'my own rules\n');
  assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), 'changed by me\n');
  assert.ok(existsSync(join(root, WORK, 'queue.json')));
  assert.equal(gitConfig(root, 'core.hooksPath'), null);
  assert.ok(!existsSync(join(root, '.claude', 'settings.json')), 'a settings file holding only the hooks goes with them');
  assert.throws(() => uninstallStandards(root), /not installed/);
});

test('full moves changed files and the work map to the backup folder rather than deleting them', () => {
  const root = repo();
  const { backup } = uninstallStandards(root, { full: true });
  assert.ok(!existsSync(join(root, 'CLAUDE.md')) && !existsSync(join(root, WORK)));
  const [stamp] = readdirSync(join(root, BACKUP));
  assert.equal(backup, `${BACKUP}/${stamp}`);
  assert.equal(readFileSync(join(root, BACKUP, stamp!, 'CLAUDE.md'), 'utf8'), 'changed by me\n');
});

test('a kept part stays tracked, and the rest is removed', () => {
  const root = repo();
  uninstallStandards(root, { full: true, keep: ['core', 'work'] });
  assert.ok(existsSync(join(root, '.claude', 'rules', 'engineering-contract.md')));
  assert.ok(existsSync(join(root, WORK, 'queue.json')));
  assert.ok(!existsSync(join(root, '.githooks')));
  const lock = JSON.parse(readFileSync(join(root, '.onecrew', 'standards.lock.json'), 'utf8')) as { files: Record<string, { pack: string }> };
  assert.deepEqual([...new Set(Object.values(lock.files).map((f) => f.pack))], ['core']);
  assert.throws(() => uninstallStandards(root, { keep: ['nothing'] }), /no part 'nothing'/);
});

test('the one command asks full or custom, then each part, and says how every step ended', async () => {
  const root = repo();
  writeFileSync(join(root, '.onecrew', 'schedule.json'), '{}');
  const home = mkdtempSync(join(tmpdir(), 'crew-uninstall-home-'));
  const records = workspacePaths(root, home).dir;
  mkdirSync(records, { recursive: true });
  writeFileSync(join(home, 'theme.json'), '{}');
  const said: string[] = [];
  const asked: string[] = [];
  // Custom; untick the to-do list; go on; go back once, change nothing, remove.
  const ask = async (q: string) => {
    asked.push(q);
    if (q.startsWith('Type 1 or 2')) return '2';
    if (q.startsWith('Your choice')) {
      const row = /(\d+)  \[x\]  Your to-do list/.exec(said.join('\n'));
      return asked.filter((a) => a.startsWith('Your choice')).length === 1 ? row![1]! : '';
    }
    return asked.filter((a) => a.includes('Uninstall now')).length === 1 ? 'back' : 'y';
  };
  assert.equal(await uninstall([], { root, workspace: root, home, userHome: home }, { out: (t) => said.push(t), ask }), 0, said.join('\n'));
  const text = said.join('\n');
  assert.match(text, /\[x\]  Working rules/);
  assert.match(text, /\[ \]  Your to-do list and its history/);
  assert.match(text, /\[1\/\d+\] done\s+Working rules/);
  assert.match(text, /kept\s+Your to-do list and its history/);
  assert.ok(existsSync(join(root, WORK, 'queue.json')));
  assert.ok(!existsSync(records), 'the records of this repository are gone');
  assert.ok(existsSync(join(home, 'theme.json')), 'what other repositories share stays');
  assert.match(text, /kept\s+Accounts, theme and tab order/);
  assert.equal(asked.filter((a) => a.includes('Uninstall now')).length, 2, 'back returned to the choice');
  assert.equal(readdirSync(join(root, BACKUP)).length, 1);
});

test('with no terminal to ask, it removes nothing unless told what', async () => {
  const root = repo();
  const home = mkdtempSync(join(tmpdir(), 'crew-uninstall-home-'));
  assert.equal(await uninstall([], { root, workspace: root, home, userHome: home }, { out: () => undefined, ask: null }), 2);
  assert.ok(existsSync(join(root, '.onecrew', 'standards.lock.json')));
});

test('full asks about what all projects share, and mentions only a backup this run made', async () => {
  const root = repo();
  const home = mkdtempSync(join(tmpdir(), 'crew-uninstall-home-'));
  mkdirSync(join(root, BACKUP, 'older'), { recursive: true });
  writeFileSync(join(home, 'theme.json'), '{}');
  const said: string[] = [];
  const run = (answers: Record<string, string>) => uninstall([], { root, workspace: root, home, userHome: home },
    { out: (t) => said.push(t), ask: async (q) => answers[Object.keys(answers).find((k) => q.startsWith(k)) ?? ''] ?? '' });
  assert.equal(await run({ 'Type 1 or 2': '1', 'Remove them too': 'n', 'Uninstall now': 'y' }), 0);
  assert.ok(existsSync(join(home, 'theme.json')));
  assert.match(said.join('\n'), /Copies of your own files were saved in \.onecrew-removed\/\d{4}-/);
  said.length = 0;
  // The project is clean now; what is shared can still be removed.
  assert.equal(await run({ 'Type 1 or 2': '1', 'Remove them too': 'y', 'Uninstall now': 'y' }), 0);
  assert.ok(!existsSync(join(home, 'theme.json')));
  assert.doesNotMatch(said.join('\n'), /Copies of your own files/);
});

test('a rule of yours in the assistant settings stays; the ones the kit added go', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-uninstall-'));
  mkdirSync(join(root, '.claude'));
  writeFileSync(join(root, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Read(./**/.env)', 'Read(./mine)'] } }));
  installStandards(root, applyPreset(defaultOptions(root), 'standard'), { actions: {} });
  uninstallStandards(root);
  assert.deepEqual(JSON.parse(readFileSync(join(root, '.claude', 'settings.json'), 'utf8')), { permissions: { deny: ['Read(./**/.env)', 'Read(./mine)'] } });
});

test('with a project running, nothing of the history is left and nothing keeps running', async () => {
  const dir = gitRepo({ 'package.json': '{"name":"t","scripts":{"dev":"node -e \\"setInterval(()=>console.log(1),50)\\""}}\n' });
  const m = machine();
  assert.equal((await m.run(dir, 'start', 'all')).code, 0);
  const r = await m.run(dir, 'uninstall', '--yes');
  assert.equal(r.code, 0, r.text);
  await new Promise((done) => setTimeout(done, 1_500));
  const left = join(m.home, 'workspaces');
  assert.deepEqual(existsSync(left) ? readdirSync(left).filter((d) => d !== 'registry.json') : [], [], 'the service wrote nothing after its files went');
});
