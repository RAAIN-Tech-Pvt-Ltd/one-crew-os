// An answer that is open is moved by the arrows and Page keys even with text typed in the input; Esc closes it.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureStdout } from './helpers.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-answer-arrows-'));
process.env.ONECREW_AGENTS = 'none';
const { runDash } = await import('../src/ui/dash.ts');

const status = { root: '/w', git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], projects: [], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };

test('the arrows move an open answer whatever is typed below it', async () => {
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 300));
  const key = async (name: string) => { written.length = 0; process.stdin.emit('keypress', undefined, { name }); await wait(); };
  const type = async (line: string, enter = true) => { written.length = 0; for (const c of line) process.stdin.emit('keypress', c, { name: c }); if (enter) process.stdin.emit('keypress', '\r', { name: 'return' }); await wait(); };
  const screen = () => written.join('').replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '\n');
  try {
    const done = runDash({ root: '/w', call: async (m: string) => (m === 'status' ? status : []), onEvent: () => () => undefined } as never, { run: async (line: string, out: (t: string) => void) => { out(line === 'detail' ? Array.from({ length: 80 }, (_, i) => `row ${i}`).join('\n') : 'ok'); return undefined; } } as never);
    await wait();
    await type('tab work');
    await type('detail');
    assert.match(screen(), /lines 1-\d+ of 80/);
    await type('x', false);
    await key('down');
    assert.match(screen(), /lines 2-\d+ of 80/, 'down moved the answer although "x" is typed');
    await key('up');
    assert.match(screen(), /lines 1-\d+ of 80/);
    await key('pagedown');
    assert.doesNotMatch(screen(), /lines 1-\d+ of 80/, 'a page down moved it');
    await key('escape');
    assert.doesNotMatch(screen(), /lines \d+-\d+ of 80/, 'Esc closed the answer');
    await key('escape');
    await key('escape');
    await done;
  } finally { release(); process.stdin.pause(); }
});
