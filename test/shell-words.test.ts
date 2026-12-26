import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { withArgs } from '../src/core/daemon/supervisor.ts';
import { shellWords } from '../src/core/shell-words.ts';

test('an argument given to a script stays an argument, whatever a shell would make of it', () => {
  const hard = ['plain', '--name=a b', '$(echo ran)', '`echo ran`', "it's", '"quoted"', '$HOME', 'a;b', 'c\\d', '', '*'];
  if (process.platform !== 'win32') assert.deepEqual(JSON.parse(execFileSync('/bin/sh', ['-c', `${JSON.stringify(process.execPath)} -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- ${shellWords(hard)}`], { encoding: 'utf8' })), hard);
  assert.equal(shellWords(['C:\\code', 'a & b'], 'win32'), 'C:\\code "a & b"');
  assert.equal(withArgs('npm test', []), 'npm test');
});
