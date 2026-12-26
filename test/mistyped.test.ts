// A mistyped option is said and changes nothing, and no command that is written down anywhere is refused for one.
import assert from 'node:assert/strict';
import { writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { HELP_OF, mistyped } from '../src/core/help.ts';
import { HELP } from '../src/ui/commands.ts';
import { EXAMPLES } from '../src/ui/examples.ts';
import { tokenize } from '../src/core/repo/commands.ts';
import { machine, repo } from './module-helpers.ts';

const refused = (line: string): string | null => mistyped(tokenize(line), HELP);

test('an option the command does not know is named, with the nearest one it does know', () => {
  assert.match(refused('rules add x --agnet codex')!, /^unknown option '--agnet'; did you mean '--agent'\? Nothing was done/);
  for (const line of ['changes save --zzz', 'sync export --zzz', 'daemon stop --zzz', 'git status --zzz', 'role runs --zzz', 'theme dark --zzz', 'setup --yess', 'usage kpi --zzz']) assert.match(refused(line) ?? '', /unknown option '--(zzz|yess)'/, line);
});

test('what belongs to a project, another program or a person\'s own words is left alone', () => {
  for (const line of ['start web --port 3000', 'run web/dev --zzz', 'exec web -- npm --zzz', 'risk rm --recursive x', 'ask "why does --zzz fail"', 'agent start claude -- --zzz', 'send web --zzz', 'nosuch --zzz']) assert.equal(refused(line), null, line);
});

test('every command in the help and the examples is accepted', () => {
  const wrong: string[] = [];
  for (const [, line] of Object.entries(EXAMPLES)) { const said = refused(line); if (said) wrong.push(`${line}: ${said}`); }
  for (const [verb, text] of Object.entries(HELP_OF)) for (const o of text.match(/--[a-z][a-z-]*/g) ?? []) assert.equal(refused(`${verb} x ${o}`), null);
  assert.deepEqual(wrong, []);
});

test('in a shell a slip runs nothing, and --help never starts anything', async () => {
  const dir = repo({ 'package.json': '{"name":"t","scripts":{"dev":"node -e \\"require(\'fs\').writeFileSync(\'ran\',\'\');setInterval(()=>{},9e8)\\""}}\n' });
  writeFileSync(join(dir, 'a.txt'), 'x');
  const m = machine();
  const odd = await m.run(dir, 'changes', 'save', '--zzz');
  assert.deepEqual([odd.code, existsSync(join(dir, '--zzz'))], [2, false], odd.text);
  for (const args of [['start', 'all', '--help'], ['restart', 'all', '-h'], ['rebuild', 'all', '--help']]) {
    const r = await m.run(dir, ...args);
    assert.deepEqual([r.code, r.text.startsWith(`onecrew ${args[0]}`), existsSync(join(dir, 'ran'))], [0, true, false], r.text);
  }
});

test('a file that cannot be read, or a port that is taken, is said in plain words', async () => {
  const dir = repo({ 'a.txt': 'x\n' }), m = machine();
  const taken = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => taken.once('listening', r));
  const port = String((taken.address() as { port: number }).port);
  const said = await Promise.all([['site', 'ai-visits', 'gone.log'], ['work', 'import', 'gone.md'], ['changes', 'start'], ['modules', 'trust', 'a.txt'], ['usage', 'dashboard', '--port', port], ['site', 'ai-visits', '']].map((a) => m.run(dir, ...a)));
  taken.close();
  assert.match(said[0]!.text, /could not read .*gone\.log: there is no such file/);
  assert.match(said[1]!.text, /could not read .*gone\.md: there is no such file/);
  assert.match(said[3]!.text, /a\.txt: it is not JSON/);
  assert.match(said[4]!.text, new RegExp(`port ${port} is in use.*--port ${Number(port) + 1}`));
  for (const r of said) assert.doesNotMatch(r.text, /ENOENT|EADDRINUSE|\n\s+at |must be of type/, r.text);
  const save = await m.run(dir, 'changes', 'save', 'no/such/out.json');
  assert.match(save.text, /could not write no\/such\/out\.json: there is no such folder/);
});
