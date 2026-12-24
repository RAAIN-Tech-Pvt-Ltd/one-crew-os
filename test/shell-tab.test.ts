// The shell tab against a real pseudo terminal. `node` stands in for the person's shell, on every operating system.
import './own-home.ts';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { loadShellDeps, ShellPane } from '../src/core/shell/pty.ts';
import { runDash } from '../src/ui/dash.ts';
import { captureStdout, waitFor } from './helpers.ts';

process.env.ONECREW_AGENTS = 'none';
process.env.ComSpec = process.execPath;
process.env.SHELL = process.execPath;

const deps = await loadShellDeps();
const skip = typeof deps === 'string' ? `the optional shell packages cannot load here: ${deps}` : false;
const dir = mkdtempSync(join(tmpdir(), 'onecrew-shell-'));
const text = (pane: ShellPane) => pane.view().lines.join('\n');
// On Windows the forced exit of a test file can land while the pseudo terminal is still closing.
after(() => new Promise((done) => setTimeout(done, 1000)));

test('node in a shell pane takes input, shows output, hears a resize and ends cleanly', { skip }, async () => {
  const pane = new ShellPane(deps as Exclude<typeof deps, string>, dir, 100, 20, () => undefined);
  try {
    await waitFor(async () => text(pane).includes('>'), 'the prompt of node');
    pane.write('6*7\r');
    await waitFor(async () => /^42$/m.test(text(pane)), 'the answer');
    pane.resize(77, 20);
    // The program learns of a resize a moment after it is made, and under load later than the first question. Ask again until it answers with the new width.
    await waitFor(async () => { if (text(pane).includes('cols=77')) return true; pane.write('"cols=" + process.stdout.columns\r'); return false; }, 'the new width reaches the program');
    pane.write('.exit\r');
    await waitFor(async () => pane.ended, 'the program ended');
  } finally { pane.close(); }
});

test('in the deck, leaving a shell tab and coming back keeps it, and its end restores the deck', { skip }, async () => {
  const status = { root: dir, git: null, repos: [], projects: [], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };
  const written: string[] = [];
  const release = captureStdout(written);
  const screen = () => written.join('');

  const type = (line: string) => { for (const ch of line) process.stdin.emit('keypress', ch, { name: ch, sequence: ch }); process.stdin.emit('keypress', '\r', { name: 'return', sequence: '\r' }); };
  const pause = () => new Promise((r) => setTimeout(r, 400));
  try {
    const done = runDash({ call: async () => status, onEvent: () => () => undefined } as never, { run: async () => undefined });
    try {
      await pause();
      type('shell');
      await waitFor(async () => /Welcome to Node/.test(screen()), 'the shell tab opened');
      type('"kept-" + "state"');
      await waitFor(async () => screen().includes('kept-state'), 'its answer');
      process.stdin.emit('keypress', '\u001d', { sequence: '\u001d', name: undefined, ctrl: true });
      await pause();
      written.length = 0;
      type('shell');
      await waitFor(async () => screen().includes('kept-state'), 'the same screen on coming back');
      written.length = 0;
      type('.exit');
      await waitFor(async () => /Nothing needs you|Try next/.test(screen()), 'back on Home');
      written.length = 0;
      type('tab work');
      await pause();
      assert.match(screen(), /Work/, 'the deck reads keys again');
    } finally {
      for (let i = 0; i < 2; i++) { process.stdin.emit('keypress', undefined, { name: 'escape' }); await pause(); }
      await done;
    }
  } finally { release(); process.stdin.pause(); }
});
