// The chat while it answers: what is written so far, stopping it, looking for more, and several conversations.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runProvider, type Live } from '../src/core/agentops/providers.ts';
import { ChatService } from '../src/core/chat/service.ts';
import { pick } from '../src/core/drive/search.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-live-${p}-`));
function repo(files: Record<string, string>): string {
  const root = tmp('repo'), git = (...a: string[]): void => { execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', ...a], { cwd: root, stdio: 'ignore' }); };
  git('init', '-q', '-b', 'main');
  for (const [f, t] of Object.entries(files)) { mkdirSync(join(root, f, '..'), { recursive: true }); writeFileSync(join(root, f), t); }
  git('add', '-A'); git('commit', '-q', '-m', 'one');
  return root;
}
const START = { rev: 0, gen: 0, have: 0 };

test('an answer is followed as it is written, and stopping it keeps what was written', async () => {
  let live: Live | undefined, begun: () => void = () => undefined;
  const started = new Promise<void>((ok) => { begun = ok; });
  const chat = new ChatService({ root: repo({ 'a.md': '# Refunds\n\nWithin 14 days.\n' }), home: tmp('home'), answerer: () => (_p, l) => { live = l; begun(); return new Promise((_, no) => l!.signal!.addEventListener('abort', () => no(new Error('stopped')))); } });
  const q = chat.ask(undefined, 'How fast is a refund?');
  await started;
  live!.onText('SEAR');
  live!.onText('Within 14');
  const one = await chat.follow(undefined, q.id, START);
  assert.equal(one.text, 'Within 14');
  assert.equal(one.steps.at(-1)!.text, 'Writing the answer');
  const waiting = chat.follow(undefined, q.id, { rev: one.rev, gen: one.gen, have: 9 }, 5_000);
  live!.onText('Within 14 days [1]');
  const two = await waiting;
  assert.deepEqual([two.from, two.text], [9, ' days [1]'], 'only what is new');
  await assert.rejects(chat.follow('someone', q.id, START), /not here any more/, 'nobody else follows it');
  chat.stop(undefined, q.id);
  await q.done;
  assert.ok(live!.signal!.aborted);
  const [m] = chat.view(undefined);
  assert.deepEqual([m!.state, m!.answer], ['stopped', 'Within 14 days [1]']);
  assert.match(m!.cites!['1']!.ref, /a\.md/);
  assert.equal((await chat.follow(undefined, q.id, START)).state, 'stopped');
  assert.match(chat.source(undefined, q.id, '1').text, /Within 14 days/, 'what the source said can be read again');
  assert.throws(() => chat.source(undefined, q.id, '2'), /not here any more/);
});

test('an answer that needs other words gets them, twice at most, and the request is never shown as an answer', async () => {
  const prompts: string[] = [], root = repo({ 'a.md': '# Holiday\n\nAsk your lead.\n', 'b.md': '# Vacation entitlement\n\nIt is 25 days.\n' });
  const chat = new ChatService({ root, home: tmp('home'), answerer: () => async (p, l) => { prompts.push(p); if (!p.includes('25 days')) { l!.onText('SEARCH: vacation'); return 'SEARCH: vacation entitlement'; } const n = /\[(\d+)\] b\.md/.exec(p)![1]; return `25 days [${n}].`; } });
  await chat.ask(undefined, 'How much holiday do I get?').done;
  assert.match(chat.view(undefined)[0]!.answer!, /^25 days \[\d+\]\.$/);
  assert.equal(prompts.length, 2);
  const never = new ChatService({ root, home: tmp('home'), answerer: () => async (p) => { prompts.push(p); return p.includes('SEARCH: <') ? 'SEARCH: nothing here' : 'It is not in your documents.'; } });
  prompts.length = 0;
  await never.ask(undefined, 'What is the moon made of?').done;
  assert.equal(prompts.length, 3);
  assert.equal(never.view(undefined)[0]!.answer, 'It is not in your documents.');
});

test('conversations are kept apart, a question can be replaced, and each is deleted alone', async () => {
  const seen: string[] = [], home = tmp('home'), chat = new ChatService({ root: repo({ 'a.md': '# A\n\nText.\n' }), home, answerer: () => async (p) => { seen.push(p); return `Answer ${seen.length}`; } });
  const a = chat.ask(undefined, 'First question about alpha'); await a.done;
  const b = chat.ask(undefined, 'Second question about beta', undefined, { talk: 'new' }); await b.done;
  assert.notEqual(a.talk, b.talk);
  assert.doesNotMatch(seen[1]!, /alpha/, 'another conversation is not told');
  const c = chat.ask(undefined, 'And the third?'); await c.done;
  assert.equal(c.talk, b.talk, 'the latest goes on');
  assert.match(seen[2]!, /beta/);
  await chat.ask(undefined, 'Second question about gamma', undefined, { talk: b.talk, instead: b.id }).done;
  assert.deepEqual(chat.view(undefined, b.talk).map((e) => e.question), ['Second question about gamma'], 'what followed the replaced question makes way');
  assert.deepEqual(chat.talks(undefined).map((t) => t.count), [1, 1]);
  assert.throws(() => chat.ask(undefined, 'x', undefined, { talk: 'T-none' }), /not here any more/);
  assert.throws(() => chat.ask(undefined, 'x', undefined, { talk: b.talk, instead: 'Q-none' }), /not here any more/);
  chat.clear(undefined, b.talk);
  assert.deepEqual(chat.view(undefined).map((e) => e.question), ['First question about alpha']);
  // The program that was answering is gone: the question does not stay open and block the next one.
  new ChatService({ root: repo({ 'a.md': '# A\n' }), home, answerer: () => () => new Promise(() => undefined) }).ask(undefined, 'Cut off');
  assert.match(new ChatService({ root: repo({ 'a.md': '# A\n' }), home }).view(undefined).at(-1)!.answer!, /stopped before the answer/);
});

test('on a server one person can ask only so many questions in an hour', async () => {
  const clock = { t: Date.now() }, chat = new ChatService({ root: repo({ 'a.md': '# A\n' }), home: tmp('home'), server: true, clock: () => clock.t, answerer: () => async () => 'Yes.' });
  for (let i = 0; i < 60; i++) await chat.ask(undefined, `Question ${i}`).done;
  assert.throws(() => chat.ask(undefined, 'One more'), /60 questions in an hour/);
  clock.t += 3_600_001;
  await chat.ask(undefined, 'Later').done;
});

test('Claude Code\'s words are passed on as they come, and its result is read as before', async () => {
  const delta = (d: object): object => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: d } });
  const lines = `${[delta({ type: 'text_delta', text: 'Hel' }), delta({ type: 'thinking_delta', thinking: 'secret' }), delta({ type: 'text_delta', text: 'lo' }), { type: 'result', subtype: 'success', is_error: false, result: 'Hello', session_id: 's', usage: { input_tokens: 1, output_tokens: 2 } }].map((l) => JSON.stringify(l)).join('\n')}\n`;
  const texts: string[] = [];
  let args: string[] = [];
  const r = await runProvider({ account: { id: 'a', provider: 'claude' } as never, prompt: 'Hi', cwd: '.', extraArgs: ['--tools', ''] } as never, async (_c, a, o) => { args = a; for (let i = 0; i < lines.length; i += 7) o.onOut!(lines.slice(i, i + 7), () => undefined); return { code: 0, stdout: lines, stderr: '' } as never; }, 1_000, { onText: (t) => texts.push(t) });
  assert.deepEqual(texts, ['', 'Hel', 'Hello']);
  assert.equal(r.text, 'Hello');
  assert.ok(args.includes('stream-json') && args.includes('--include-partial-messages') && args.includes('--tools'));
});

test('the pieces of a long file that answer the question are taken, and a named file is taken whole', () => {
  const long = Array.from({ length: 40 }, (_, i) => ({ title: `Chapter ${i}`, text: i === 31 ? `The notice period is 90 days. ${'x '.repeat(500)}` : `Other matters ${'y '.repeat(500)}` }));
  assert.match(pick([{ name: 'Handbook.docx', parts: long }], 'What is the notice period?')[0]!, /Chapter 31\nThe notice period is 90 days/);
  const named = pick([{ name: 'Handbook.docx', parts: long.slice(0, 20) }], 'Summarise the handbook')[0]!;
  assert.ok(named.includes('Chapter 0') && named.includes('Chapter 19'));
});

test('a scheduled report is written from what the person may read, is not one of their talks, and waits for their computer when the server has no agent', async () => {
  const root = repo({ 'a.md': '# Refunds\n\nWithin 14 days.\n' }), home = tmp('home'), prompts: string[] = [];
  const here = new ChatService({ root, home, answerer: () => async (p) => { prompts.push(p); return 'Refunds take 14 days [1].'; } });
  const r = await here.report(undefined, 'Sum up the refunds');
  assert.equal(r.text, 'Refunds take 14 days [1].');
  assert.match(prompts[0]!, /Within 14 days/);
  assert.equal(r.sources.length, 1);
  assert.equal(here.view(undefined).length, 0);
  const away = new ChatService({ root, home, server: true, answerer: () => undefined, reportWaitMs: 30 });
  await assert.rejects(away.report(undefined, 'Sum up the refunds'), /has no AI account for reports, and your own computer was not connected/);
  const left = readdirSync(home, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(join(f.parentPath, f.name), 'utf8')).join('');
  assert.doesNotMatch(left, /Sum up the refunds/, 'what nobody wrote does not stay behind for a computer that comes later');
});
