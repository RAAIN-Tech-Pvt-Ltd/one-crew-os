import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTestCommand, readLine } from '../src/core/agentpane/adapters.ts';
import { stateOf } from '../src/core/agentpane/suggest.ts';
import { editorOpener } from '../src/ui/open-in.ts';
import { headerRows } from '../src/ui/header.ts';

test('a test run an agent makes is followed to its result, and the session shows it', () => {
  assert.ok(isTestCommand('npm run test'));
  assert.ok(!isTestCommand('git log --grep test'));
  const use = readLine('claude', '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"npm test"}}]}}');
  assert.deepEqual(use.find((e) => e.kind === 'step-id'), { kind: 'step-id', id: 't1', command: 'npm test' });
  assert.deepEqual(readLine('claude', '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":true}]}}'), [{ kind: 'step-end', id: 't1', ok: false }, { kind: 'tool-end', id: 't1', ok: false }]);
  assert.equal(readLine('codex', '{"type":"item.completed","item":{"type":"command_execution","command":"pytest","exit_code":0}}').at(-1)?.kind, 'step-end');
  assert.deepEqual(stateOf(['> Bash npm test', '-- tests failed: npm test', '-- done'], false), { state: 'done', steps: 1, tests: 'failed' });
});

test('more editors open a project, and the header offers no upgrade while nothing is for sale', () => {
  for (const tool of ['eclipse', 'studio', 'pycharm', 'webstorm', 'rider']) assert.equal(editorOpener('/w', tool, 'linux').args[0], '/w');
  const rows = headerRows({ root: '/w', git: { branch: 'dev', ahead: 0, behind: 0, total: 0 }, daemon: { pid: 1, startedAt: 0, version: '1' } } as never, 140, 30, 'Free and open source');
  const line = rows[2]!.map((s) => s.t).join('');
  assert.match(line, /Free and open source/);
  assert.doesNotMatch(line, /upgrade/);
});
