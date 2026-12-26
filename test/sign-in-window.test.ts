// A program's own sign-in is read for the page: the address, the code, and how it ended. What each prints is copied from
// the real programs (gh 2.108, Claude Code and Codex 0.180), with the codes changed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { githubLogin } from '../src/core/host/members.ts';
import { readSignIn, SignIns } from '../src/core/host/sign-in.ts';

const GH = '\u001b]11;?\u001b\\\u001b[6n\r\n\u001b[0;33m!\u001b[0m First copy your one-time code: \u001b[0;1;39mAB12-CD34\u001b[0m\r\n\u001b[0;1;39mOpen this URL\u001b[0m to continue in your web browser: https://github.com/login/device\r\n';
const CLAUDE = 'Opening browser to sign in…\r\nIf the browser didn\'t open, visit:\r\n\u001b]8;;https://claude.ai/oauth/authorize?code=true&state=abc\u0007https://claude.ai/oauth/authorize?code=true&state=abc\u001b]8;;\u0007\r\nPaste code here if prompted > ';
const CODEX = 'Welcome to Codex\r\n1. Open this link in your browser and sign in to your account\r\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\r\n2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\r\n   \u001b[94mAB12-CD345\u001b[0m\r\n';

/** A pseudo terminal that prints what it is told and keeps what is typed. */
function fake() {
  const typed: string[] = [];
  let print: (d: string) => void = () => {}, end: (e?: { exitCode?: number }) => void = () => {}, killed = 0;
  const pty = { onData: (f: typeof print) => { print = f; }, onExit: (f: typeof end) => { end = f; }, write: (d: string) => { typed.push(d); }, resize: () => {}, kill: () => { killed++; } };
  return { typed, print: (d: string) => print(d), end: (exitCode: number) => end({ exitCode }), killed: () => killed, load: async () => ({ spawn: () => pty, Terminal: class {} }) as never };
}
const launch = { command: 'x', args: [], env: {}, cwd: '.' };

test('the address and the code are read from what each program prints, and only its own site is offered', () => {
  assert.deepEqual(readSignIn(GH), { url: 'https://github.com/login/device', code: 'AB12-CD34' });
  assert.deepEqual(readSignIn(CLAUDE), { url: 'https://claude.ai/oauth/authorize?code=true&state=abc', asksCode: true });
  assert.deepEqual(readSignIn(CODEX), { url: 'https://auth.openai.com/codex/device', code: 'AB12-CD345' });
  assert.deepEqual(readSignIn('visit https://github.com.evil.test/login or http://github.com/login'), {});
});

test('a sign-in goes from starting to waiting to done, and says when it ends', async () => {
  const t = fake();
  let ended = 0;
  const s = new SignIns({ load: t.load, ended: () => { ended++; } });
  assert.equal((await s.start('a', launch)).state, 'starting');
  t.print(GH.slice(0, 60));
  assert.equal(s.view('a')!.state, 'starting', 'half an answer is not shown');
  t.print(GH.slice(60));
  assert.deepEqual(s.view('a'), { state: 'waiting', url: 'https://github.com/login/device', code: 'AB12-CD34' });
  assert.throws(() => s.answer('a', 'AB12-CD34'), /not waiting for a code/);
  t.end(0);
  assert.deepEqual([s.view('a'), ended], [{ state: 'done' }, 1]);
});

test('a code that comes back is typed once, as one line, and a refusal says why', async () => {
  const t = fake();
  const s = new SignIns({ load: t.load });
  await s.start('a', launch);
  t.print(CLAUDE);
  for (const bad of ['', 'x', 'two words', 'code\rrm -rf /', '\u0003abcd']) assert.throws(() => s.answer('a', bad), /not the code/, JSON.stringify(bad));
  assert.equal(s.answer('a', ' abc123#state ').state, 'checking');
  assert.deepEqual(t.typed, ['abc123#state\r']);
  t.print('\r\nLogin failed: Invalid code\r\n');
  t.end(1);
  assert.deepEqual(s.view('a'), { state: 'failed', problem: 'Login failed: Invalid code' });
});

test('starting again ends the earlier one, and a session that is over takes its sign-ins with it', async () => {
  const t = fake();
  const s = new SignIns({ load: t.load });
  await s.start('one:my-github', launch);
  await s.start('one:my-github', launch);
  assert.equal(t.killed(), 1);
  await s.start('two:my-github', launch);
  s.keep((k) => k.startsWith('two:'));
  assert.equal(s.view('one:my-github'), undefined);
  assert.ok(s.view('two:my-github'));
  s.stop();
  assert.equal(s.view('two:my-github'), undefined);
});

test('GitHub is signed in with no question left to answer in a terminal', () => {
  // With prompts it waits for Enter, and once approved asks to be git's helper: neither can be answered on a page.
  assert.match(githubLogin(), /^gh auth setup-git --hostname github\.com --force && GH_PROMPT_DISABLED=1 gh auth login .*--web$/);
  assert.match(githubLogin('admin:org'), /--scopes admin:org$/);
});
