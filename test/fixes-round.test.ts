import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bare } from '../src/ui/commands.ts';
import { editorOpener, folderOpener, terminalOpener } from '../src/ui/open-in.ts';
import { stateOf, slashList } from '../src/core/agentpane/suggest.ts';

test('a near miss of the product name is the name: `oncrew start` runs `start`', () => {
  assert.equal(bare('oncrew start web'), 'start web');
  assert.equal(bare('onecrw status'), 'status');
  assert.equal(bare('oc stop'), 'oc stop', 'oc is not a name of the product');
  assert.equal(bare('start'), 'start');
});

test('folder, editor and terminal open with each system\'s own program, and a Windows name that cmd.exe would misread is refused', () => {
  assert.deepEqual(folderOpener('/w/a', 'darwin'), { cmd: 'open', args: ['/w/a'] });
  assert.equal(folderOpener('C:\\w', 'win32').cmd, 'explorer.exe');
  assert.equal(folderOpener('/w/a', 'linux').cmd, 'xdg-open');
  assert.deepEqual(terminalOpener('/w/a', 'darwin').args, ['-a', 'Terminal', '/w/a']);
  assert.equal(editorOpener('/w/a', 'code', 'linux').cmd, 'code');
  assert.throws(() => editorOpener('/w/a', 'devenv', 'linux'), /not available/);
  assert.throws(() => editorOpener('/w/a', 'nope', 'linux'), /no editor/);
  assert.throws(() => editorOpener('C:\\a&calc', 'code', 'win32'), /cannot pass safely/);
});

test('the vendor\'s commands are suggested beneath the box, and a session shows its state and steps', () => {
  assert.deepEqual(slashList('claude').filter((c) => ['/help', '/compact'].includes(c.name)).map((c) => c.where), ['here', 'conversation']);
  // Another program's full-screen command says it is one.
  assert.equal(slashList('gemini').find((c) => c.name === '/theme')?.where, 'window');
  assert.deepEqual(stateOf(['you> hi', '● Read a.ts', '-- done'], false), { state: 'done', steps: 1 });
  assert.equal(stateOf(['-- failed (exit 1)'], false).state, 'failed');
  assert.equal(stateOf([], true).state, 'answering');
});
