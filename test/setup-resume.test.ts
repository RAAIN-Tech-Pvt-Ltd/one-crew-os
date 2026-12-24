// Setup's AI assistant step finds sign-ins already made, gives a sign-in screen the whole terminal and survives it
// failing, and keeps the answers of an unfinished run so the next one can go on or start over.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Cancelled, runSetup, type SetupIO } from '../src/core/setup.ts';
import { fileProgress, memoryProgress, progressFile } from '../src/core/setup-progress.ts';
import { claudeHasAuth, claudeStatus, signInChecker, type Capture } from '../src/core/agents/sign-in.ts';
import { accountSignInFound, signedIn } from '../src/core/agentpane/signed-in.ts';
import { ACCOUNT_AGENTS } from '../src/core/agents/providers.ts';
import { MODES_OFF, handTerminal, type Keyboard } from '../src/ui/attach.ts';

const temp = (name: string) => mkdtempSync(join(tmpdir(), `onecrew-${name}-`));

function repo(): string {
  const root = temp('resume');
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node -e "0"' } }));
  return root;
}

/** Runs setup with its own data folder, so nothing of this computer is read or written. */
async function withHome<T>(body: () => Promise<T>): Promise<T> {
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = temp('resume-home');
  try { return await body(); } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
}

/** An answer script by question key; a missing answer is Enter. Records every key asked. */
function scripted(script: Record<string, string[]>, extra: Partial<SetupIO> = {}): SetupIO & { said: string[]; asked: string[]; questions: string[] } {
  const said: string[] = [];
  const asked: string[] = [];
  const questions: string[] = [];
  return {
    said, asked, questions,
    say: (t) => said.push(t),
    ask: async (q, key) => { asked.push(key); questions.push(q); return script[key]?.shift() ?? ''; },
    ollama: async () => null,
    ensure: async (tool) => `/stand-in/${tool.command}`,
    // Claude Code is installed, the others are not: what is on this computer does not change the test.
    detect: async () => ACCOUNT_AGENTS.map((p) => ({ id: p.id, name: p.name, command: p.command, path: p.id === 'claude' ? '/stand-in/claude' : null, version: p.id === 'claude' ? '9.9.9' : null, keysSet: [], instructions: '' })),
    ...extra,
  };
}

test('an assistant already signed in is said so, and no sign-in screen opens for it', async () => {
  const root = repo();
  const opened: string[][] = [];
  const io = scripted({ 'agent-provider': ['1'], confirm: ['n'] }, {
    signedIn: (id) => id === 'claude',
    spawnInteractive: async (cmd, args) => { opened.push([cmd, ...args]); return 0; },
  });
  await withHome(() => runSetup(io, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } }));
  const text = io.said.join('\n');
  assert.equal(opened.length, 0, 'the sign-in screen is not opened for a signed-in assistant');
  assert.ok(!io.asked.includes('signin:claude'), 'nobody is asked to sign in again');
  assert.match(text, /Already signed in on this computer: Claude Code/);
  assert.match(io.questions.join('\n'), /1\) Claude Code - installed 9\.9\.9, signed in/, 'the list of assistants says which are signed in');
  assert.match(text, /subscription\. I sign in with my account \(already signed in here\)/);
  assert.match(text, /Claude Code\s+already signed in - ready to work/);
  assert.ok(io.questions.some((q) => /Type a number from 1 to 3 \(Enter = 1\)/.test(q)), 'a subscription is the suggested answer');
});

test('a sign-in screen that closes or fails does not end setup, and only a found sign-in counts', async () => {
  const root = repo();
  const handed: number[] = [];
  const io = scripted({ 'agent-provider': ['1'], 'agent:claude': ['1'], 'signin:claude': ['y'], confirm: ['n'] }, {
    signedIn: () => false,
    // Exits 0 without signing in, as Claude Code does when it is closed straight away.
    spawnInteractive: async () => 0,
    handOver: async (body) => { handed.push(1); return body(); },
  });
  const result = await withHome(() => runSetup(io, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } }));
  assert.equal(result, null, 'declined at the review, as the script says');
  const text = io.said.join('\n');
  assert.equal(handed.length, 1, 'the sign-in screen gets the terminal through the hand-over');
  assert.match(text, /No Claude Code sign-in was found\. Setup carries on/);
  assert.match(text, /Claude Code\s+not signed in yet; run: onecrew account login claude/);
  assert.match(text, /Step 11 of 11: Check and save/, 'setup went on to the end');

  const throwing = scripted({ 'agent-provider': ['1'], 'agent:claude': ['1'], 'signin:claude': ['y'], confirm: ['n'] }, {
    signedIn: () => false,
    spawnInteractive: async () => { throw new Error('the window was closed'); },
  });
  await withHome(() => runSetup(throwing, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } }));
  assert.match(throwing.said.join('\n'), /its screen ended with code 127[\s\S]*Step 11 of 11/);
});

test('answers are kept after each one, and the next run offers to continue or start over', async () => {
  const root = repo();
  const progress = memoryProgress();
  // The first run is left at the assistants step, as a closed window or Ctrl+C would.
  const first = scripted({ check: ['npm run verify'], 'agent-provider': ['1'], 'agent:claude': ['quit'] }, { signedIn: () => false, progress });
  await assert.rejects(withHome(() => runSetup(first, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } })), Cancelled);
  assert.ok(progress.saved, 'the answers given before leaving are kept');
  assert.equal(progress.saved.answers['check#0'], 'npm run verify');
  assert.equal(progress.saved.step, 7);
  assert.match(first.said.join('\n'), /If you stop, your answers are kept/);

  // Continue: earlier questions are not asked again, and the run goes on from the first unanswered one.
  const second = scripted({ resume: ['1'], 'agent:claude': ['3'], confirm: ['y'] }, { signedIn: () => false, progress });
  const result = await withHome(() => runSetup(second, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } }));
  assert.ok(result, 'setup saved');
  assert.equal(second.asked[0], 'resume');
  assert.ok(!second.asked.includes('check') && !second.asked.includes('agent-provider'), `answered questions are passed through: ${second.asked.join(', ')}`);
  assert.equal(second.asked[1], 'agent:claude', 'the first question asked is the one left unanswered');
  assert.match(second.said.join('\n'), /got to step 7[\s\S]*Continue where I left off[\s\S]*Start over/);
  assert.equal(result.config.checkCommand, 'npm run verify', 'a kept answer is the one saved');
  assert.equal(progress.saved, null, 'a finished setup removes the kept answers');
});

test('start over removes the kept answers and asks everything again; the final yes and sign-ins are never kept', async () => {
  const root = repo();
  const progress = memoryProgress();
  const first = scripted({ check: ['npm run verify'], 'agent-provider': ['1'], 'agent:claude': ['1'], 'signin:claude': ['n'], confirm: ['n'] }, { signedIn: () => false, progress });
  assert.equal(await withHome(() => runSetup(first, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } })), null);
  assert.ok(progress.saved);
  assert.ok(!Object.keys(progress.saved.answers).some((k) => k.startsWith('confirm#') || k.startsWith('signin:')), Object.keys(progress.saved.answers).join(', '));
  assert.match(first.said.join('\n'), /Your answers are kept, so you can go on from here or start over/);

  const second = scripted({ resume: ['2'], confirm: ['n'] }, { signedIn: () => false, progress });
  await withHome(() => runSetup(second, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } }));
  assert.ok(second.asked.includes('root') && second.asked.includes('check'), 'everything is asked again');
  assert.match(second.said.join('\n'), /Starting over/);

  // --yes neither offers nor keeps anything.
  const kept = memoryProgress({ version: 1, cwd: root, answers: { 'check#0': 'x' }, step: 6, savedAt: new Date().toISOString() });
  const unattended = scripted({}, { progress: kept, signedIn: () => false });
  await withHome(() => runSetup(unattended, { cwd: root, yes: true }));
  assert.ok(!unattended.asked.includes('resume'));
  assert.equal(kept.saved?.answers['check#0'], 'x');
});

test('the progress file belongs to one folder, only its owner can read it, and a damaged one counts as none', () => {
  const home = temp('progress-home');
  const a = fileProgress(home, '/work/a');
  a.save({ 'root#0': '/work/a' }, 2);
  assert.deepEqual(a.load()?.answers, { 'root#0': '/work/a' });
  assert.equal(fileProgress(home, '/work/b').load(), null, 'another folder has its own');
  if (process.platform !== 'win32') assert.equal(statSync(progressFile(home, '/work/a')).mode & 0o777, 0o600);
  writeFileSync(progressFile(home, '/work/a'), '{ not json');
  assert.equal(a.load(), null);
  a.clear();
  a.clear();
});

const fakeRun = (answers: Record<string, { code: number; stdout: string }>, seen: { args: string[]; env: NodeJS.ProcessEnv }[]): Capture =>
  async (_file, args, env) => { seen.push({ args, env }); return answers[args.join(' ')] ?? { code: 1, stdout: '' }; };

test('Claude Code is asked whether it is signed in only when its help lists the auth command', async () => {
  const seen: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const withAuth = fakeRun({
    '--help': { code: 0, stdout: 'Usage: claude\n\nCommands:\n  agents  Manage\n  auth                                  Manage authentication\n  doctor  Check\n' },
    'auth status --json': { code: 0, stdout: '{"loggedIn": true, "authMethod": "claude.ai"}' },
  }, seen);
  assert.equal(await claudeHasAuth('/bin/claude', { run: withAuth }), true);
  assert.equal(await claudeStatus('/bin/claude', { run: withAuth, env: { ANTHROPIC_API_KEY: 'k', PATH: '/bin' } }), true);
  assert.equal(seen.at(-1)!.env.ANTHROPIC_API_KEY, undefined, 'a key does not count as an account sign-in');
  const checker = signInChecker({ run: withAuth, home: temp('no-files'), env: {} });
  assert.equal(await checker.signedIn('claude', '/bin/claude'), true, 'Claude Code says it is signed in, with no file to look at');
  assert.deepEqual((await checker.command('claude', '/bin/claude')).args, ['auth', 'login']);

  // An older Claude Code takes `auth status` as a prompt, so it is never run there: its file decides.
  const oldSeen: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const old = fakeRun({ '--help': { code: 0, stdout: 'Usage: claude\n\nCommands:\n  config  Manage configuration\n  mcp     Configure servers\n' } }, oldSeen);
  const home = temp('claude-home');
  const older = signInChecker({ run: old, home, env: {}, platform: 'linux' });
  assert.equal(await older.signedIn('claude', '/bin/claude'), false);
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', '.credentials.json'), '{}');
  assert.equal(await older.signedIn('claude', '/bin/claude'), true);
  assert.ok(!oldSeen.some((s) => s.args[0] === 'auth'), 'auth status is never run on an older Claude Code');
  assert.equal(oldSeen.filter((s) => s.args[0] === '--help').length, 1, 'the help is read once per run');
  assert.deepEqual((await older.command('claude', '/bin/claude')).args, [], 'it opens Claude Code itself, where /login signs in');
  assert.deepEqual((await older.command('codex', '/bin/codex')).args, ['login']);

  // An answer that cannot be read falls back to the file too.
  const garbled = signInChecker({ run: fakeRun({ '--help': { code: 0, stdout: 'Commands:\n  auth  Manage authentication\n' }, 'auth status --json': { code: 0, stdout: 'Welcome!' } }, []), home, env: {}, platform: 'linux' });
  assert.equal(await garbled.signedIn('claude', '/bin/claude'), true);
});

test('a sign-in kept in a folder named by the program\'s own variable is found', () => {
  const home = temp('plain-home');
  const dir = temp('claude-config');
  assert.equal(accountSignInFound('claude', { home, env: { CLAUDE_CONFIG_DIR: dir }, platform: 'linux' }), false);
  writeFileSync(join(dir, '.credentials.json'), '{}');
  assert.equal(accountSignInFound('claude', { home, env: { CLAUDE_CONFIG_DIR: dir }, platform: 'linux' }), true);
  const codex = temp('codex-home');
  writeFileSync(join(codex, 'auth.json'), '{}');
  assert.equal(accountSignInFound('codex', { home, env: { CODEX_HOME: codex } }), true);
  assert.equal(accountSignInFound('codex', { home, env: { OPENAI_API_KEY: 'k' } }), false, 'a key is not an account sign-in');
  assert.equal(signedIn('codex', { home, env: { OPENAI_API_KEY: 'k' } }), true, 'but an agent with a key is still set up');
});

function keyboard(): Keyboard & { log: string[]; listeners: Set<(c: unknown) => void> } {
  const listeners = new Set<(c: unknown) => void>();
  const log: string[] = [];
  return {
    isTTY: true, log, listeners,
    setRawMode: (on) => log.push(on ? 'raw' : 'cooked'),
    pause: () => log.push('pause'),
    resume: () => { log.push('resume'); for (const l of listeners) l('\u001b[?1;2c'); },
    on: (_e, l) => { listeners.add(l); },
    off: (_e, l) => { listeners.delete(l); },
  };
}

test('a program handed the terminal gets every key, Ctrl+C does not end setup, and leftovers are dropped', async () => {
  const input = keyboard();
  const written: string[] = [];
  const signals = new EventEmitter();
  let during = 0;
  const value = await handTerminal(async () => {
    during = signals.listenerCount('SIGINT');
    // A Ctrl+C meant for the program reaches this one too; with a listener, Node does not end the process.
    signals.emit('SIGINT');
    assert.deepEqual(input.log, ['cooked', 'pause'], 'this process stops reading before the program starts');
    return 7;
  }, { input, output: { isTTY: true, write: (t) => written.push(t) }, signals, platform: 'linux', settleMs: 1 });
  assert.equal(value, 7);
  assert.equal(during, 1);
  assert.equal(signals.listenerCount('SIGINT'), 0, 'Ctrl+C works as before once the program ends');
  assert.deepEqual(written, [MODES_OFF], 'modes the program left on are switched off');
  assert.deepEqual(input.log, ['cooked', 'pause', 'raw', 'resume', 'pause', 'cooked'], 'leftover replies are read and dropped');
  assert.equal(input.listeners.size, 0);

  const win = new EventEmitter();
  await assert.rejects(handTerminal(async () => { assert.equal(win.listenerCount('SIGBREAK'), 1); throw new Error('failed to start'); }, { input: keyboard(), output: { write: () => undefined }, signals: win, platform: 'win32', settleMs: 1 }), /failed to start/);
  assert.equal(win.listenerCount('SIGINT') + win.listenerCount('SIGBREAK'), 0, 'a failure still gives the terminal back');
});

test('setup finds the test command of each project and records it, in the short setup and in the whole one', async () => {
  for (const o of [{ yes: false, scope: 'repository' as const }, { yes: true, preset: { standards: 'standard' as const } }]) {
    const root = temp('two-projects');
    execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
    mkdirSync(join(root, 'web'));
    mkdirSync(join(root, 'api'));
    writeFileSync(join(root, 'web', 'package.json'), JSON.stringify({ name: 'web', scripts: { dev: 'node .', test: 'vitest run', 'test:e2e': 'playwright test' } }));
    writeFileSync(join(root, 'api', 'pyproject.toml'), '[project]\nname = "api"\n[tool.pytest.ini_options]\n');
    const io = scripted({}, { signedIn: () => false });
    assert.ok(await withHome(() => runSetup(io, { cwd: root, ...o })));
    const { steps } = JSON.parse(readFileSync(join(root, '.onecrew', 'standards.json'), 'utf8')) as { steps: { full: { id: string; command: string; dir?: string }[] } };
    assert.deepEqual(steps.full.map((s) => [s.id, s.dir]).sort(), [['test-api', 'api'], ['test-web', 'web']]);
    assert.equal(steps.full.find((s) => s.dir === 'web')!.command, 'npm run test');
    assert.match(steps.full.find((s) => s.dir === 'api')!.command, /pytest/);
  }
});
