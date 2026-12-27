// The workspace screen can be killed, interrupted, or lose its service; the terminal and the person are never left stuck.
import './own-home.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { loadShellDeps } from '../src/core/shell/pty.ts';
import { runDash } from '../src/ui/dash.ts';
import { endedBy, opensScreen, TIDIED } from '../src/ui/guard.ts';
import { runConsole } from '../src/ui/repl.ts';
import { captureStdout } from './helpers.ts';

const GUARD = pathToFileURL(join(import.meta.dirname, '..', 'src', 'ui', 'guard.ts')).href;
const MOUSE = pathToFileURL(join(import.meta.dirname, '..', 'src', 'ui', 'winmouse.ts')).href;
const status = { root: tmpdir(), git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], projects: [], entries: [] };

test('only what takes over the terminal is guarded, and only an end from outside is reported', () => {
  assert.deepEqual([[], ['deck'], ['-C', 'x'], ['-C', 'x', 'deck'], ['console']].map(opensScreen), [true, true, true, true, true]);
  assert.deepEqual([['status'], ['-C', 'x', 'status'], ['--version']].map(opensScreen), [false, false, false]);
  assert.equal(endedBy(true, 0, null), undefined);
  assert.equal(endedBy(true, TIDIED, null), undefined, 'a fault it reported itself');
  assert.equal(endedBy(false, 1, null), undefined, 'the screen was not open');
  assert.equal(endedBy(true, 1, null), 'exit code 1');
  assert.equal(endedBy(true, 0xc000013a, null), '0xc000013a');
  assert.equal(endedBy(true, null, 'SIGKILL'), 'SIGKILL');
});

test('the launcher of a checkout and the one in every package start the screen under the guard', () => {
  for (const f of ['bin/onecrew.js', 'packaging/npm/onecrew.js']) assert.match(readFileSync(join(import.meta.dirname, '..', f), 'utf8'), /opensScreen\?\.\(process\.argv\.slice\(2\)\)\) process\.exitCode = await runGuarded\(/, f);
});

test('a screen that is killed leaves a terminal that no longer reports the mouse, and says why it closed', async (t) => {
  const deps = await loadShellDeps();
  if (typeof deps === 'string') return t.skip(deps);
  const dir = mkdtempSync(join(tmpdir(), 'crew-guard-')), screen = join(dir, 'screen.mjs'), top = join(dir, 'top.mjs');
  writeFileSync(screen, `import { tellGuard } from '${GUARD}'; import { enableWindowsMouse } from '${MOUSE}'; await tellGuard({ screen: true }); process.stdin.setRawMode(true); process.stdin.resume(); if (process.platform === 'win32') await enableWindowsMouse(); process.stdout.write('\\u001b[?1049h\\u001b[?1002h\\u001b[?1006h'); setTimeout(() => process.kill(process.pid, 'SIGKILL'), 800); setInterval(() => {}, 1000);`);
  writeFileSync(top, `import { runGuarded } from '${GUARD}'; process.exitCode = await runGuarded(${JSON.stringify(screen)}, []);`);
  const pty = deps.spawn(process.execPath, [top], { name: 'xterm-256color', cols: 100, rows: 20, cwd: dir, env: { ...process.env, ONECREW_HOME: dir } as Record<string, string> });
  const term = new deps.Terminal({ cols: 100, rows: 20, allowProposedApi: true }) as unknown as { write(d: string): void; modes: { mouseTrackingMode: string }; buffer: { active: { type: string } } };
  let out = '', reported = false;
  pty.onData((d: string) => { out += d; term.write(d); setTimeout(() => { reported ||= term.modes.mouseTrackingMode !== 'none'; }, 20); });
  await new Promise<void>((done) => pty.onExit(() => done()));
  pty.kill(); // On Windows its reader keeps this process alive until then.
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(reported, 'the screen had mouse reporting on');
  assert.deepEqual([term.modes.mouseTrackingMode, term.buffer.active.type], ['none', 'normal'], 'the shell has its terminal back');
  assert.match(out.replace(/\u001b\[[\d;?]*[a-zA-Z]/g, ''), /closed by something outside it/);
  assert.match(readFileSync(join(dir, 'crash.log'), 'utf8'), /ended from outside/);
});

test('Ctrl+C sent to every program of the window leaves the guard waiting for the screen', async (t) => {
  const deps = await loadShellDeps();
  if (typeof deps === 'string') return t.skip(deps);
  const dir = mkdtempSync(join(tmpdir(), 'crew-guard-')), screen = join(dir, 'screen.mjs'), top = join(dir, 'top.mjs');
  writeFileSync(screen, `process.on('SIGINT', () => { console.log('INTERRUPTED'); setTimeout(() => process.exit(0), 300); }); setTimeout(() => process.exit(3), 15000); console.log('READY');`);
  writeFileSync(top, `import { runGuarded } from '${GUARD}'; console.log('LEFT WITH ' + await runGuarded(${JSON.stringify(screen)}, []));`);
  const pty = deps.spawn(process.execPath, [top], { name: 'xterm-256color', cols: 100, rows: 20, cwd: dir, env: { ...process.env, ONECREW_HOME: dir } as Record<string, string> });
  let out = '', sent = false;
  pty.onData((d: string) => { out += d; if (!sent && out.includes('READY')) { sent = true; pty.write('\u0003'); } });
  await new Promise<void>((done) => pty.onExit(() => done()));
  pty.kill(); // On Windows its reader keeps this process alive until then.
  assert.match(out, /INTERRUPTED[^]*LEFT WITH 0/);
});

test('an interrupt from another program of the window does not end the screen', async () => {
  const before = process.listenerCount('SIGINT'), release = captureStdout([]);
  try {
    let over = false;
    const done = runDash({ root: status.root, call: async () => status, onEvent: () => () => undefined } as never, { run: async () => undefined, agents: [] } as never).then((r) => { over = true; return r; });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(process.listenerCount('SIGINT'), before + 1);
    process.emit('SIGINT');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(over, false);
    for (let i = 0; i < 4 && !over; i++) { process.stdin.emit('keypress', undefined, { name: 'escape' }); await new Promise((r) => setTimeout(r, 150)); }
    await done;
    assert.equal(process.listenerCount('SIGINT'), before, 'nothing is left listening');
  } finally { release(); process.stdin.pause(); }
});

test('when the background service goes away the workspace starts again instead of failing', async () => {
  const release = captureStdout([]);
  let gone = false, closed: () => void = () => undefined;
  const client = {
    root: status.root,
    call: async (m: string) => { if (gone) throw new Error('not connected to the onecrew daemon'); return m === 'initialAutoStart' ? { start: false, names: [] } : status; },
    onEvent: () => () => undefined, onClose: (f: () => void) => { closed = f; return () => undefined; },
  };
  try {
    const done = runConsole(client as never, { autoDash: true, openDeck: true });
    await new Promise((r) => setTimeout(r, 600));
    gone = true; closed();
    assert.equal(await done, 'relaunch');
  } finally { release(); process.stdin.pause(); }
});
