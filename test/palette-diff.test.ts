// Tab on a project opens its toolchain's commands to choose from; a diff opens in a viewer inside the tab.
import './own-home.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runDash } from '../src/ui/dash.ts';
import { captureStdout } from './helpers.ts';

process.env.ONECREW_AGENTS = 'none';

const dir = mkdtempSync(join(tmpdir(), 'onecrew-palette-'));
writeFileSync(join(dir, 'package.json'), '{}');
writeFileSync(join(dir, 'package-lock.json'), '{}');
const status = { root: dir, git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], projects: [{ name: 'web', dirName: 'web', dir, kind: 'scripts', reload: false, gitChanged: 0 }], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };

test('Tab opens the palette, Enter puts the choice in the input without running it, and a short diff opens in the viewer', async () => {
  const ran: string[] = [];
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 200));
  const press = async (name: string, str?: string) => { process.stdin.emit('keypress', str, { name }); await wait(); };
  const type = async (line: string) => { for (const ch of line) process.stdin.emit('keypress', ch, { name: ch }); await press('return', '\r'); };
  try {
    const done = runDash({ call: async () => status, onEvent: () => () => undefined } as never, { run: async (line, out) => { ran.push(line); if (line.startsWith('git diff')) out('@@ -1 +1 @@\n-old\n+new'); return undefined; } });
    await wait();
    try {
      await type('tab web');
      ran.length = 0;
      written.length = 0;
      await press('tab', '\t');
      assert.match(written.join(''), /Commands for this project[\s\S]*> npm ci/);
      written.length = 0;
      await press('return', '\r');
      assert.match(written.join(''), /!npm ci/);
      assert.deepEqual(ran, [], 'nothing ran');
      for (let i = 0; i < 7; i++) await press('backspace');
      written.length = 0;
      await type('git diff a.txt');
      assert.match(written.join(''), /Esc closes this answer/);
      assert.match(written.join(''), /\+new/);
    } finally {
      for (let i = 0; i < 3; i++) await press('escape');
      await done;
    }
  } finally { release(); process.stdin.pause(); }
});
