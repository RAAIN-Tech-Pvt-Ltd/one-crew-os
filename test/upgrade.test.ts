// Agents are told what was added, and an upgrade refreshes it without touching what you changed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkDiscovery, INVENTORY, RULE_FILE, stripBlock } from '../src/core/standards/discovery.ts';
import { detectExisting, installStandards, standardsStatus } from '../src/core/standards/install.ts';
import { governance } from '../src/core/tools/toolbox.ts';
import { defaultOptions, saveOptions } from '../src/core/standards/options.ts';
import { upgrade, upgradeProject } from '../src/core/upgrade.ts';

function repo(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-up-'));
  execFileSync('git', ['init', '-q', root]);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
}
const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n');

test('a repository with its own CLAUDE.md and AGENTS.md still tells every agent, without touching your words', () => {
  const root = repo({ 'CLAUDE.md': '# Mine\n', 'AGENTS.md': '# My agents\n\nKeep this.\n' });
  const o = defaultOptions('demo');
  installStandards(root, o, { actions: { core: 'keep' } });
  assert.equal(read(root, 'CLAUDE.md'), '# Mine\n', 'your CLAUDE.md is not touched');
  assert.deepEqual(checkDiscovery(root).filter((c) => !c.ok), []);
  assert.match(read(root, RULE_FILE), /managed with OneCrew OS[\s\S]*\.onecrew\/README\.md/);
  assert.match(read(root, INVENTORY), /session-continuity\.md/);
  assert.equal(stripBlock(read(root, 'AGENTS.md')), '# My agents\n\nKeep this.\n');
  installStandards(root, o, { actions: { core: 'keep' } });
  assert.equal(read(root, 'AGENTS.md').split('onecrew:begin').length, 2, 'one block, however often it is installed');
  assert.equal(standardsStatus(root, o).rows.find((r) => r.path === 'AGENTS.md')?.state, 'ok', 'the block does not count as your change');
});

test('pointers can be turned off', () => {
  const root = repo();
  installStandards(root, { ...defaultOptions('demo'), agentPointers: false }, { actions: {} });
  assert.ok(!existsSync(join(root, RULE_FILE)));
  assert.ok(existsSync(join(root, INVENTORY)));
});

test('the session hook is added beside hooks of your own when asked', () => {
  const root = repo();
  mkdirSync(join(root, '.claude'));
  writeFileSync(join(root, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] } }));
  installStandards(root, { ...defaultOptions('demo'), sessionHook: true }, { actions: { 'agent-hooks': 'keep' } });
  const s = JSON.parse(read(root, '.claude/settings.json')) as { hooks: Record<string, { hooks: { command: string }[] }[]>; permissions?: unknown };
  assert.equal(s.hooks.Stop?.length, 1, 'your hooks are as they were');
  assert.match(s.hooks.SessionStart?.[0]?.hooks[0]?.command ?? '', /hook session-start/);
  assert.equal(s.permissions, undefined);
});

test('upgrading a project refreshes what you have not changed, and keeps what you have', () => {
  const root = repo();
  installStandards(root, defaultOptions('demo'), { actions: {} });
  const mine = '.claude/commands/next.md';
  writeFileSync(join(root, mine), 'Run it my way.\n');
  saveOptions(root, { ...defaultOptions('demo'), onecrewCommand: 'node bin/onecrew.js' });
  assert.match(upgradeProject(root).join('\n'), /refreshed [1-9]/);
  assert.match(read(root, '.claude/commands/pause.md'), /node bin\/onecrew\.js pause/);
  assert.equal(read(root, mine), 'Run it my way.\n');
  assert.deepEqual(upgradeProject(root), ['files already current'], 'a second upgrade changes nothing');
  assert.deepEqual(upgradeProject(repo()), ['no rules or hooks installed here: nothing to update']);
});

test('upgrade goes through every registered project and says what it did in each', async () => {
  const root = repo();
  installStandards(root, defaultOptions('demo'), { actions: {} });
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-home-'));
  try {
    writeFileSync(join(process.env.ONECREW_HOME, 'workspaces.json'), JSON.stringify({ workspaces: [{ root, companions: [] }] }));
    const said: string[] = [];
    assert.equal(await upgrade({ pull: false, link: false, out: (t) => said.push(t) }), 0);
    assert.ok(said.includes(`   ${root}`) && said.includes('     files already current'), said.join('\n'));
  } finally { delete process.env.ONECREW_HOME; }
});

test('hooks removed by hand are reported with a fix that puts them back, and install fills them', () => {
  const root = repo();
  const o = defaultOptions('demo');
  installStandards(root, o, { actions: {} });
  const file = join(root, '.claude', 'settings.json');
  const settings = JSON.parse(readFileSync(file, 'utf8')) as { hooks: Record<string, unknown> };
  delete settings.hooks.PreToolUse;
  writeFileSync(file, JSON.stringify(settings));
  const ctx = { root, o, session: 's', agent: 'test' };

  const broken = governance(ctx).rows.find((r) => r.label.includes('not wired'));
  assert.ok(broken, 'the missing hooks are reported');
  assert.match(broken.fix ?? '', /standards update/);

  const hooks = detectExisting(root, o).packs.find((p) => p.pack === 'agent-hooks');
  assert.equal(hooks?.recommend, 'fix', 'a partly removed set is filled, not kept');
  installStandards(root, o, { actions: { 'agent-hooks': hooks!.recommend } });
  assert.equal(governance(ctx).rows.find((r) => r.label.includes('hook'))?.level, 'pass');
});
