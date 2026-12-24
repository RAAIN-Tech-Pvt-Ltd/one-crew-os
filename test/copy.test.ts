import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copySelection, copyText } from '../src/ui/clipboard.ts';
import { execute } from '../src/ui/commands.ts';
import { newScope } from '../src/ui/scope.ts';
import { mouseStart, MOUSE_ON } from '../src/ui/tabs.ts';

test('copy puts the open project\'s output on the clipboard', async () => {
  const asked: unknown[] = [];
  const client = { call: async (m: string, p?: unknown) => { if (m === 'status') return { projects: [{ name: 'web' }], entries: [] }; asked.push(p); return ['one', 'two']; } };
  const scope = newScope();
  scope.active = 'web';
  let copied = '';
  const said: string[] = [];
  const ctx = { client: client as never, out: (t: string) => { said.push(t); }, interactive: true, json: false, ask: null, scope, copy: async (t: string) => { copied = t; return 'fake'; } };
  await execute('copy', ctx);
  await execute('copy 50', ctx);
  assert.equal(copied, 'one\ntwo');
  assert.deepEqual(asked, [{ name: 'web', n: 200 }, { name: 'web', n: 50 }]);
  assert.match(said[0]!, /copied 2 line\(s\) of web/);
});

test('a missing clipboard program is an error, and Windows keeps the terminal\'s own selection', async () => {
  await assert.rejects(copyText('x', [{ cmd: 'no-such-clipboard-tool', args: [], input: (t) => Buffer.from(t) }]), /nothing could copy/);
  assert.equal(mouseStart({}, 'win32'), '');
  assert.equal(mouseStart({ ONECREW_MOUSE: '1' }, 'win32'), MOUSE_ON);
  assert.equal(mouseStart({}, 'linux'), MOUSE_ON);
});

test('a selection goes to the terminal by OSC 52 and then to the first system program that works', async () => {
  const written: string[] = [];
  const missing = { cmd: 'no-such-clipboard-tool', args: [], input: (t: string) => Buffer.from(t) };
  const works = { cmd: process.execPath, args: ['-e', 'process.stdin.resume()'], input: (t: string) => Buffer.from(t) };
  assert.equal(await copySelection('hi', (x) => written.push(x), [missing, works]), process.execPath);
  assert.deepEqual(written, ['\u001b]52;c;aGk=\u0007']);
});
