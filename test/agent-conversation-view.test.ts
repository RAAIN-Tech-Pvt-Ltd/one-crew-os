// What an agent says and does, as it is written down and read: markdown, steps with what they gave back, plans, thoughts.
import './own-home.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readLine, showEvent } from '../src/core/agentpane/adapters.ts';
import { codeLine } from '../src/core/agentpane/code.ts';
import { conversation } from '../src/core/agentpane/conversation.ts';
import { inline, wrapSpans } from '../src/core/agentpane/inline.ts';
import { prose, showTranscript } from '../src/core/agentpane/markdown.ts';
import { activity } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { foldSteps } from '../src/core/agentpane/steps.ts';
import { arrange, resultLines, saidLines } from '../src/core/agentpane/transcript.ts';
import { runTurn } from '../src/core/agentpane/turn.ts';
import { displayWidth } from '../src/ui/ansi.ts';

const text = (md: string, width = 60): string[] => prose(md.split('\n'), width).map((r) => r.text.trimEnd());
const temp = (): string => mkdtempSync(join(tmpdir(), 'crew-view-'));

test('no punctuation of markdown is left in a line, also with one mark inside another', () => {
  const plain = (s: string): string => inline(s, 'gray').map((x) => x.t).join('');
  assert.equal(plain('**The fix (`33d6972a6`) is _done_**'), 'The fix (33d6972a6) is done');
  assert.equal(plain('***both*** and ~~gone~~ and __strong__'), 'both and gone and strong');
  assert.equal(plain('a &lt;b&gt; &amp; <kbd>Esc</kbd> \\*kept\\*'), 'a <b> & Esc *kept*');
  assert.equal(plain('see [the `total`](src/a.ts) and <https://x.test>'), 'see the total (src/a.ts) and https://x.test');
  assert.equal(plain('snake_case_name, 2 * 3 * 4, ``a`b``, ~5'), 'snake_case_name, 2 * 3 * 4, a`b, ~5', 'what is not a mark stays');
  assert.deepEqual(inline('**a `b`**', 'gray'), [{ t: 'a ', c: 'gray', bold: true }, { t: 'b', c: 'yellow', bold: true }]);
  assert.equal(inline('*x*', 'gray')[0]!.italic, true);
  assert.equal(plain('&#27;[31m'), '&#27;[31m', 'an entity never becomes a control character');
});

test('quotes, tasks, nested lists, rules and fences are drawn as what they are', () => {
  assert.deepEqual(text('> **note** one\n> - two\n\n- [x] done\n- [ ] open\n  - deep\n3. three\n\n---\n~~~sh\nls | wc\n~~~'),
    ['▎ note one', '▎ • two', '', '☑ done', '☐ open', '  ◦ deep', '3. three', '', '─'.repeat(40), '┌ sh', '│ ls | wc', '└']);
  assert.deepEqual(text('````md\n```js\nx\n```\n````'), ['┌ md', '│ ```js', '│ x', '│ ```', '└'], 'a longer fence holds a shorter one');
});

test('a table keeps every word: long cells go on below, and one too wide for the screen becomes lists', () => {
  const md = '| File | What **changed** |\n|:--|--:|\n| `a.ts` | the total is worked out before the coupon is taken off |\n| x \\| y | `p|q` |';
  const rows = text(md, 40);
  assert.ok(prose(md.split('\n'), 40).every((r) => displayWidth(r.text) <= 40));
  assert.ok(!rows.join('').includes('…'));
  assert.deepEqual(rows.slice(2).join(' ').match(/[a-z]+/g)!.filter((w) => /total|worked|coupon|taken/.test(w)), ['total', 'worked', 'coupon', 'taken']);
  assert.match(rows.at(-1)!, /^x \| y +│ +p\|q$/, 'a bar in code or after a backslash is text, and a column can end at the right');
  const many = text(`|${'name|'.repeat(9)}\n|${'-|'.repeat(9)}\n|${'value here|'.repeat(9)}`, 40);
  assert.equal(many[0], 'name: value here');
  assert.deepEqual(text('a | b\n--- | ---\n1 | 2'), ['a │ b', '──┼──', '1 │ 2']);
});

test('text is cut by the columns it takes, and a wrapped line says how it goes on', () => {
  for (const r of prose(['注文合計'.repeat(12), '**注文** '.repeat(20)], 25)) assert.ok(displayWidth(r.text) <= 25, r.text);
  assert.deepEqual(wrapSpans([{ t: 'one two three', c: 'gray' }], 8).map((r) => [r.text.trim(), r.join]), [['one two', undefined], ['three', ' ']]);
  assert.deepEqual(wrapSpans([{ t: 'abcdefghij', c: 'gray' }], 4).map((r) => r.join), [undefined, '', '']);
});

test('a comment or a text over several lines of code stays one', () => {
  const first = codeLine('a /* one', 'ts');
  assert.deepEqual(codeLine('two */ let', 'ts', first.held).spans.map((s) => [s.t, s.c]), [['two */', 'darkgray'], [' ', 'gray'], ['let', 'magenta']]);
  assert.equal(codeLine('select 1 -- why', 'sql').spans.at(-1)!.c, 'darkgray');
  assert.ok(codeLine('i--; // why', 'ts').spans.some((s) => s.t === '// why' && s.c === 'darkgray'));
});

test('what the agent says is never read as a step, a request or a problem', () => {
  const words = '> Read this first\n! careful\n-- done\nyou> no\n? maybe\n± 5\n    indented\nchanges: many';
  const lines = ['you> go', ...saidLines(words), '> Read a.ts', '-- done'];
  const parts = conversation(lines);
  assert.deepEqual(parts.map((p) => p.kind), ['you', 'said', 'steps']);
  assert.equal(parts[1]!.kind === 'said' && parts[1]!.text, words, 'and the words are as they were');
  const drawn = showTranscript(lines, 60).map((r) => r.text);
  assert.ok(drawn.includes('▎ Read this first'));
  assert.equal(drawn.filter((l) => l.startsWith('●')).length, 1);
});

test('what a step gave back stands under it, also when several ran at once', () => {
  const log = ['you> go', '> Bash one', '> Bash two', '⎿2 failed 4200', '⎿ no such file', '⎿1 ok 100', '⎿ fine', '-- done'];
  assert.deepEqual(arrange(log), ['you> go', '> Bash one', '⎿1 failed 4200', '⎿ no such file', '> Bash two', '⎿1 ok 100', '⎿ fine', '-- done']);
  assert.deepEqual(arrange(arrange(log)), arrange(log));
  const steps = conversation(log).find((e) => e.kind === 'steps');
  assert.deepEqual(steps, { kind: 'steps', steps: [{ tool: 'Bash', given: 'one', ok: false, ms: 4200, output: ['no such file'] }, { tool: 'Bash', given: 'two', ok: true, ms: 100, output: ['fine'] }] });
  const closed = foldSteps(arrange(log), new Set(), false).map((l) => l.text);
  assert.ok(closed.includes('2 steps · Bash 2 · 1 failed'));
  const open = showTranscript(foldSteps(arrange(log), 'all', false), 60);
  assert.deepEqual(open.slice(3, 7).map((r) => r.text), ['● Bash(one) · failed · 4s', '  ⎿ no such file', '● Bash(two)', '  ⎿ fine']);
  assert.equal(open[3]!.spans[0]!.c, 'red');
  const live = showTranscript(foldSteps(arrange(['you> go', '> Bash one', '⎿1 ok 10', '> Bash two']), new Set(), true), 60);
  assert.deepEqual(live.filter((r) => r.text.startsWith('●')).map((r) => r.spans[0]!.c), ['green', 'yellow'], 'one still running looks different');
});

test('a result is told in the few lines that matter', () => {
  assert.deepEqual(resultLines('Read', true, 'a\nb\nc'), ['3 lines']);
  assert.deepEqual(resultLines('Grep', true, 'No files found'), ['nothing found']);
  assert.deepEqual(resultLines('Edit', true, 'The file was updated'), []);
  assert.deepEqual(resultLines('Bash', true, '1\n2\n3\n4\n5\n6'), ['… 3 lines before', '4', '5', '6']);
  assert.deepEqual(resultLines('Read', false, '<tool_use_error>\u001b[31mgone\u001b[0m</tool_use_error>'), ['gone']);
});

test('the task list is one list, as it stood last, and the working line says how far it is', () => {
  const list = (a: string, b: string) => [`☰${a} find it`, `☰${b} fix it`];
  const log = ['you> go', ...list('~', '-'), '> Read a.ts', '⎿1 ok 5', ...list('x', '~'), '> Bash npm test'];
  const plans = conversation(log).filter((e) => e.kind === 'plan');
  assert.deepEqual(plans, [{ kind: 'plan', tasks: [{ title: 'find it', status: 'completed' }, { title: 'fix it', status: 'in_progress' }] }]);
  assert.deepEqual(showTranscript(arrange(log), 60).map((r) => r.text).filter((l) => /[☑◐☐]/.test(l)), ['☑ find it', '◐ fix it']);
  assert.match(activity(log, 0, 65_000), /1m 5s · step 2 · Bash npm test · task 2 of 2: fix it$/);
  assert.match(activity([...log, '⎿1 ok 5'], 0, 1000), /step 2 · thinking/);
  assert.match(activity(['you> go', 'Looking'], 0, 1000), /1s · writing/);
});

test('a thought is one line that opens', () => {
  const log = ['you> go', '∴ The total is wrong', '∴ because of tax', 'It is the tax.'];
  assert.deepEqual(foldSteps(log, new Set(), true).map((l) => l.text), ['you> go', 'Thought · The total is wrong', 'It is the tax.']);
  assert.equal(foldSteps(log, new Set([1]), false).length, 5);
  assert.deepEqual(conversation(log)[1], { kind: 'thought', text: 'The total is wrong\nbecause of tax' });
});

const events = (p: 'claude' | 'codex' | 'gemini' | 'opencode', e: unknown) => readLine(p, JSON.stringify(e));
test('every program tells its steps, what they gave back, its edits, thoughts and tasks', () => {
  const item = (type: string, i: object) => events('codex', { type, item: { id: 'i1', ...i } });
  assert.deepEqual(item('item.started', { type: 'command_execution', command: "bash -lc 'npm run build'" }), [{ kind: 'tool', name: 'command', detail: 'npm run build', id: 'i1' }]);
  assert.deepEqual(item('item.completed', { type: 'command_execution', command: 'ls', aggregated_output: 'a', exit_code: 2 }).at(-1), { kind: 'tool-end', id: 'i1', ok: false, output: 'a' });
  assert.deepEqual(item('item.completed', { type: 'file_change', status: 'completed', changes: [{ path: 'a.ts', kind: 'add' }, { path: 'b.ts', kind: 'update' }] }).flatMap(showEvent), ['> Write a.ts', '> Edit b.ts']);
  assert.deepEqual(item('item.updated', { type: 'todo_list', items: [{ text: 'one', completed: true }, { text: 'two', completed: false }] }).flatMap(showEvent), ['☰x one', '☰~ two']);
  assert.deepEqual(item('item.completed', { type: 'reasoning', text: 'hm' }), [{ kind: 'thought', text: 'hm' }]);
  assert.deepEqual(item('item.completed', { type: 'mcp_tool_call', server: 'gh', tool: 'issues', arguments: { query: 'bug' }, result: { content: [{ type: 'text', text: '3' }] } }), [{ kind: 'tool', name: 'mcp__gh__issues', detail: 'bug', id: 'i1' }, { kind: 'tool-end', id: 'i1', ok: true, output: '3' }]);
  assert.deepEqual(item('item.completed', { type: 'web_search', query: 'node 24' })[0], { kind: 'tool', name: 'WebSearch', detail: 'node 24', id: 'i1' });

  const open = events('opencode', { type: 'tool_use', part: { tool: 'edit', callID: 'c', state: { status: 'completed', input: { filePath: 'a.ts', oldString: 'a', newString: 'b' }, output: 'ok', time: { start: 1000, end: 3000 } } } });
  assert.deepEqual(open, [{ kind: 'tool', name: 'edit', detail: 'a.ts', edit: ['- a', '+ b'], id: 'c' }, { kind: 'tool-end', id: 'c', ok: true, output: 'ok', ms: 2000 }]);

  assert.deepEqual(events('gemini', { type: 'message', role: 'assistant', content: 'Hel', delta: true }), [{ kind: 'delta', text: 'Hel' }]);
  assert.deepEqual(events('gemini', { type: 'result', status: 'success', stats: { input_tokens: 10, cached: 4, output_tokens: 2 } })[0], { kind: 'usage', input: 6, output: 2, cacheRead: 4, cacheWrite: 0 });
  assert.equal(events('gemini', { type: 'result', status: 'error', error: { message: 'quota' } })[0]!.kind, 'error');

  const claude = events('claude', { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'let me see' }, { type: 'tool_use', id: 't', name: 'Grep', input: { pattern: 'total', path: 'src' } }, { type: 'tool_use', id: 'u', name: 'TodoWrite', input: { todos: [{ content: 'fix', status: 'pending' }] } }] } });
  assert.deepEqual(claude.flatMap(showEvent), ['∴ let me see', '> Grep total in src', '☰- fix'], 'the list stands in place of the call that wrote it');
});

test('a whole reply: messages apart, steps with results, and the line being written is there before it ends', async () => {
  const root = temp(), store = new PaneStore(root, temp()), s = store.create('claude', '');
  const program = join(root, 'agent.mjs'), delta = (t: string) => ({ type: 'stream_event', event: { delta: { type: 'text_delta', text: t } } });
  const say = (t: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } });
  const first = [delta('First '), delta('message.'), say('First message.'), delta('> quoted'), say('> quoted'),
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Read', input: { file_path: 'a.ts' } }, { type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'ls' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'x\ny' }] } }, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'denied' }] } }, delta('Half a li')];
  const rest = [delta('ne'), say('Half a line'), { type: 'result', session_id: 'x' }];
  writeFileSync(program, `const out = (l) => l.forEach((e) => console.log(JSON.stringify(e))); process.stdin.resume(); out(${JSON.stringify(first)}); setTimeout(() => { out(${JSON.stringify(rest)}); process.exit(0); }, 900);`);
  const cmd = join(root, process.platform === 'win32' ? 'agent.cmd' : 'agent');
  writeFileSync(cmd, process.platform === 'win32' ? `@"${process.execPath}" "${program}"\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${program}"\n`, { mode: 0o755 });
  store.put(s.id, '/go');
  let drafted: string[] = [];
  const look = setInterval(() => { const d = store.drafted(s.id); if (d.length) drafted = d; }, 20);
  try { assert.equal(await runTurn(root, s.id, () => undefined, { ...process.env, ONECREW_AGENT_CLAUDE_COMMAND: cmd }, store), 0, store.transcript(s.id).join('\n')); } finally { clearInterval(look); }
  assert.deepEqual(drafted, ['Half a li']);
  assert.deepEqual(store.drafted(s.id), [], 'and is gone once the reply ended');
  const parts = conversation(store.transcript(s.id));
  const steps = parts.find((e) => e.kind === 'steps');
  assert.deepEqual(parts.filter((e) => e.kind === 'said').map((e) => e.text), ['First message.\n\n> quoted', 'Half a line']);
  assert.deepEqual(steps?.kind === 'steps' && steps.steps.map((x) => [x.tool, x.ok, x.output]), [['Read', true, ['2 lines']], ['Bash', false, ['denied']]]);
});
