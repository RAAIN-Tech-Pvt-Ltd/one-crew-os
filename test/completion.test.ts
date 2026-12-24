import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { completionScript } from '../src/ui/completion.ts';

test('the completion script names the program', () => {
  assert.equal(completionScript('bash', ['stop', 'start', '/']), [
    '_onecrew() { [ "$COMP_CWORD" -eq 1 ] && COMPREPLY=($(compgen -W "start stop" -- "${COMP_WORDS[1]}")); }',
    'complete -o default -F _onecrew onecrew',
  ].join('\n'));
  assert.match(completionScript('zsh', ['start']), /compdef _onecrew onecrew$/);
  assert.match(completionScript('powershell', ['start']), /-CommandName onecrew /);
  assert.throws(() => completionScript('fish', []), /usage: onecrew completion/);
});

test('the command prints a script without needing a workspace', () => {
  const bin = fileURLToPath(new URL('../bin/onecrew.js', import.meta.url));
  const r = spawnSync(process.execPath, [bin, 'completion', 'bash'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /complete -o default -F _onecrew onecrew$/m);
});

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { bare } from '../src/ui/commands.ts';

test('start and onecrew start are the same command, and onecrew is the only installed name', () => {
  assert.deepEqual(['start web', 'onecrew start web', '  ONECREW  start web'].map(bare), ['start web', 'start web', 'start web']);
  assert.equal(bare('ocean'), 'ocean', 'only the whole word is a prefix');
  const bin = (JSON.parse(readFileSync('package.json', 'utf8')) as { bin: Record<string, string> }).bin;
  assert.deepEqual(Object.keys(bin), ['onecrew']);
  const help = execFileSync(process.execPath, [bin.onecrew!, '--help'], { encoding: 'utf8' });
  assert.doesNotMatch(help, /\boc\b/);
});

test('the completion script of every shell names the program', () => {
  for (const shell of ['bash', 'zsh', 'powershell'] as const) {
    const s = completionScript(shell, ['start']);
    assert.ok(/\bonecrew\b/.test(s) && !/\boc\b/.test(s), shell);
  }
});
