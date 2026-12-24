// What an editor types to activate an environment is not taken as a command; ordinary commands still are.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { injectedInterrupt, isActivation } from '../src/ui/activation.ts';

test('activation commands of the common shells and tools are recognized', () => {
  for (const line of [
    String.raw`c:\Users\a\work\api\.venv\Scripts\activate`,
    '& c:/Users/a/work/api/.venv/Scripts/Activate.ps1',
    String.raw`& "C:\My Work\api\.venv\Scripts\Activate.ps1"`,
    'source /home/a/api/.venv/bin/activate',
    '. /home/a/api/venv/bin/activate.fish',
    String.raw`C:\Users\a\api\.venv\Scripts\activate.bat`,
    'conda activate base',
    '& C:/tools/miniconda3/Scripts/conda.exe shell.powershell hook',
    'pyenv shell 3.12',
    'poetry shell',
  ]) assert.ok(isActivation(line), line);
  for (const line of ['start backend', 'logs web activate', '!source .venv/bin/activate', 'dispatch "conda activate base"', 'activate']) assert.ok(!isActivation(line), line);
});

test('an early interrupt is ignored only in VS Code', () => {
  assert.ok(injectedInterrupt(1000, { TERM_PROGRAM: 'vscode' }, 5000));
  assert.ok(!injectedInterrupt(1000, { TERM_PROGRAM: 'vscode' }, 60_000));
  assert.ok(!injectedInterrupt(1000, {}, 5000));
});
