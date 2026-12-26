// Asking what a command does shows it and runs nothing, at the prompt and in a shell.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { helpRequest } from '../src/ui/command-help.ts';
import { HELP } from '../src/ui/commands.ts';
import { machine, repo } from './module-helpers.ts';

const lines = (typed: string, shell = false): string[] => {
  const r = helpRequest(typed.split(' '), HELP, shell);
  assert.ok(r && 'lines' in r, `${typed}: ${JSON.stringify(r)}`);
  return r.lines;
};

test('help for one command shows its own lines and an example, however it is asked', () => {
  for (const typed of ['help start', 'start --help', 'start -h']) assert.deepEqual([lines(typed)[0]!.split('\n')[0], lines(typed).at(-1)], ['start [project|all] [opts]', 'for example: start web']);
  assert.match(lines('down --help', true)[0]!, /^onecrew down\n/);
  assert.ok(lines('git commit --help').every((l) => !l.startsWith('git status')), 'one part of a command');
  assert.match(lines('work add --help')[0]!, /^work list\|show/);
});

test('a longer text of its own is shown instead, and another program keeps its own --help', () => {
  assert.match(lines('schedule add --help')[0]!, /^onecrew schedule add <id>/);
  assert.match(lines('qa --help')[0]!, /^onecrew qa cases/);
  assert.match(lines('start web --help')[0]!, /^start \[project/, 'nothing is started');
  for (const typed of ['start web -- --help', 'agent start claude --help', 'exec web -- npm --help', 'help', 'help advanced', 'status', 'nosuch --help']) assert.equal(helpRequest(typed.split(' '), HELP, true), null, typed);
});

test('in a shell nothing runs, an unknown word is said to be one, and a screen command says where it works', async () => {
  const dir = repo({ 'package.json': '{"name":"t","scripts":{"dev":"node -e 0"}}\n' });
  const m = machine();
  for (const args of [['upgrade', '--help'], ['down', '--help'], ['start', '--help'], ['stop', '-h'], ['cleanup', '--help'], ['clear', '--help']]) {
    const r = await m.run(dir, ...args);
    assert.equal(r.code, 0, r.text);
    assert.ok(r.text.startsWith(`onecrew ${args[0]}`), r.text);
  }
  const odd = await m.run(dir, 'upgrade', '--chek');
  assert.deepEqual([odd.code, /unknown option '--chek'; did you mean '--check'\? Nothing was done/.test(odd.text)], [2, true]);
  const no = await m.run(dir, 'help', 'nosuch');
  assert.deepEqual([no.code, /unknown command 'nosuch'/.test(no.text)], [2, true]);
  assert.match((await m.run(dir, 'tab')).text, /tab works on the screen/);
  assert.match((await m.run(dir, 'history')).text, /No agent account is connected/);
  await m.run(dir, 'down');
});
