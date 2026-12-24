import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyText } from '../src/ui/clipboard.ts';
import { execute } from '../src/ui/commands.ts';
import { completionScript } from '../src/ui/completion.ts';
import { editorOpener } from '../src/ui/open-in.ts';
import { newScope, use } from '../src/ui/scope.ts';
import { grade, sentences } from '../src/core/readability.ts';

const status = { root: '/w', projects: [{ name: 'web', dir: '/w/web' }], entries: [], daemon: { pid: 1 } };
const client = { call: async (method: string) => (method === 'status' ? status : []) };
const ctx = { client: client as never, out: () => undefined, interactive: false, json: false, ask: null, quit: () => undefined, scope: newScope() };

const messageOf = async (f: () => unknown): Promise<string> => {
  try { await f(); } catch (err) { return (err as Error).message; }
  throw new Error('expected a refusal');
};

test('an error says what happened, why, and what to type next, in plain words (issue 36)', async () => {
  const said = [
    await messageOf(() => use(newScope(), 'nope', status as never)),
    await messageOf(() => editorOpener('/w/web', 'nope', 'linux')),
    await messageOf(() => completionScript('fish', [])),
    await messageOf(() => copyText('x', [{ cmd: 'no-such-clipboard-tool', args: [], input: (t) => Buffer.from(t) }])),
    await messageOf(() => execute('!ls', ctx)),
    await messageOf(() => execute('free web 99999', ctx)),
    await messageOf(() => execute('jobs stop job:nope', ctx)),
  ];
  for (const m of said) {
    assert.match(m, /Try:|e\.g\.|type |Install|Installing/, `${m}\n  names a next step`);
    assert.ok(sentences(m).length >= 2, `${m}\n  says why as well as what`);
    assert.ok(grade(m) <= 12, `${m}\n  reads at grade ${grade(m).toFixed(1)}`);
  }
  assert.match(said[0]!, /^unknown project 'nope': no project here has that name\. Known: web\. Try: projects/);
  assert.match(said[4]!, /^no project is chosen, so there is no folder to run it in\. Try: use <project>/);
});
