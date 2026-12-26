import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversation } from '../src/core/agentpane/conversation.ts';

test('a transcript is read as requests, words, steps, questions, checks and changes', () => {
  const parts = conversation(['', 'you> Fix the total', '     and the tax', 'I will look.', '', '- one', '  - nested', '> Read src/a.ts', '> Bash npm test', '    > Grep total', '-- tests passed: npm test',
    '? Bash rm -r dist', '  risk: high', '', '  type  yes  ·  no', '> Glob x', '  answered: no', '```ts', '> not a step', '-- not a mark', '```', '! Bash was not allowed. To allow it: allow Bash, then ask again',
    'changes: 2 files', 'OUTSIDE SCOPE: b.ts', '  detail: onecrew runs changes run-1', '-- done', '', 'you> Next', '  warning from the program', '-- failed (exit 1)']);
  assert.deepEqual(parts.filter((p) => p.kind === 'you'), [{ kind: 'you', text: 'Fix the total\nand the tax' }, { kind: 'you', text: 'Next' }]);
  assert.deepEqual(parts[1], { kind: 'said', text: 'I will look.\n\n- one\n  - nested' });
  assert.deepEqual(parts[2], { kind: 'steps', steps: [{ tool: 'Read', given: 'src/a.ts' }, { tool: 'Bash', given: 'npm test' }, { tool: 'Grep', given: 'total', sub: true }] });
  assert.deepEqual(parts[3], { kind: 'check', ok: true, text: 'npm test' });
  assert.deepEqual(parts.find((p) => p.kind === 'asked'), { kind: 'asked', tool: 'Bash', given: 'rm -r dist', lines: ['risk: high'], answer: 'no' });
  assert.deepEqual(parts.filter((p) => p.kind === 'said')[1], { kind: 'said', text: '```ts\n> not a step\n-- not a mark\n```' });
  assert.deepEqual(parts.filter((p) => p.kind === 'problem'), [{ kind: 'problem', text: 'Bash was not allowed.', tool: 'Bash' }, { kind: 'problem', text: 'The turn failed (exit 1)' }]);
  assert.deepEqual(parts.find((p) => p.kind === 'changed'), { kind: 'changed', text: '2 files', flags: ['OUTSIDE SCOPE: b.ts'], run: 'run-1' });
  assert.deepEqual(parts.at(-2), { kind: 'aside', text: '  warning from the program' });
});

test('a transcript that starts in the middle, or is empty, is still read', () => {
  assert.deepEqual(conversation([]), []);
  assert.deepEqual(conversation(['  answered: yes', '     more']), [{ kind: 'aside', text: '  answered: yes\n     more' }]);
});
