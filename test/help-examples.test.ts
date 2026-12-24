import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { commandList } from '../src/ui/commands.ts';
import { commandRows, verbOf } from '../src/ui/commands-tab.ts';
import { COMPANY_ROWS, EVERYDAY } from '../src/ui/everyday.ts';
import { EXAMPLES } from '../src/ui/examples.ts';

test('every command that takes something after its name has a worked example, and each starts with that name', () => {
  const list = commandList();
  const known = new Set(list.map((c) => verbOf(c.command)));
  const takesMore = new Set(list.filter((c) => {
    const verb = verbOf(c.command);
    const usage = c.description.includes('   ') ? c.description.split('   ')[0]! : '';
    return c.command.slice(verb.length).trim() || usage.trim();
  }).map((c) => verbOf(c.command)));
  assert.deepEqual([...takesMore].filter((v) => !EXAMPLES[v]), [], 'commands with no example');
  assert.deepEqual(Object.keys(EXAMPLES).filter((v) => !known.has(v)), [], 'examples for commands that do not exist');
  for (const [verb, example] of Object.entries(EXAMPLES)) assert.ok(example.startsWith(verb), `${example} starts with ${verb}`);
});

test('the Help screen shows each example once, under its command', () => {
  const rows = commandRows(commandList(), {}, 'all', 'start', 400).map((r) => r.text);
  assert.equal(rows.filter((t) => t.trim() === 'e.g. start web').length, 1);
  const git = commandRows(commandList(), {}, 'git', '', 400).map((r) => r.text);
  assert.equal(git.filter((t) => t.trim() === 'e.g. git status').length, 1, 'git has many lines but one example');
});

test('every command in default help and in the README\'s everyday table exists', () => {
  const root = join(import.meta.dirname, '..');
  const full = spawnSync(process.execPath, [join(root, 'bin', 'onecrew.js'), 'help', 'advanced'], { encoding: 'utf8' }).stdout;
  // The words of a command up to its first value: `agent start <name>` is `agent start`.
  const literal = (c: string): string[] => { const words = c.split(' '); const end = words.findIndex((w) => !/^[a-z][a-z-]*$/.test(w)); return words.slice(0, end < 0 ? words.length : end); };
  const known = (c: string): boolean => {
    const [first, second] = literal(c);
    const lines = full.split('\n').filter((l) => new RegExp(`(^|[\\s|])${first}([\\s|]|$)`).test(l));
    return lines.length > 0 && (!second || lines.some((l) => new RegExp(`[\\s|(,]${second}([\\s|),]|$)`).test(l)));
  };
  // In this repository the public README is under packaging/public; in the published one it is the README itself.
  const source = join(root, 'packaging', 'public', 'README.md');
  const readme = readFileSync(existsSync(source) ? source : join(root, 'README.md'), 'utf8');
  const table = readme.slice(readme.indexOf('## Everyday commands'), readme.indexOf('\n## ', readme.indexOf('## Everyday commands') + 5));
  const inReadme = [...table.matchAll(/`onecrew ([^`]+)`/g)].map((m) => m[1]!).filter((c) => !c.startsWith('-') && !c.startsWith('help'));
  assert.ok(inReadme.length > 10);
  const inHelp = [...EVERYDAY.flatMap(([, rows]) => rows), ...COMPANY_ROWS].map(([c]) => c);
  assert.deepEqual([...inReadme, ...inHelp].filter((c) => !known(c)), []);
  assert.equal(known('nosuchcommand'), false);
  assert.equal(known('agent nosuchword'), false);
});
