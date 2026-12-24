// The developer's day on the deck (issues 4 and 27): tests are a sub-tab of Quality, opened by click, by Alt+Right and
// by typing their command; ports, scripts, logs, search and anything else stay commands, listed in `help keys`.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureStdout } from './helpers.ts';
import { execute, KEYS } from '../src/ui/commands.ts';
import { GIT_SECTIONS, QUALITY_SECTIONS, ROLE_SECTIONS, WORK_SECTIONS } from '../src/ui/reportview.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-deck-menu-'));
process.env.ONECREW_AGENTS = 'none';
const { runDash } = await import('../src/ui/dash.ts');

const project = (name: string) => ({ name, dirName: name, dir: `/w/${name}`, kind: 'scripts', reload: false, gitChanged: 0 });
const status = (entries: unknown[] = []) => ({ root: '/w', git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], projects: [project('web'), project('api'), project('docs')], entries, defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } });

async function deck(drive: (h: { type: (line: string) => Promise<string>; alt: (name: 'left' | 'right') => Promise<string>; click: (word: string, row: RegExp) => Promise<string> }) => Promise<void>): Promise<void> {
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 300));
  const screen = () => written.join('').replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '\n');
  try {
    const done = runDash({ root: '/w', call: async (m: string) => (m === 'status' ? status() : []), onEvent: () => () => undefined } as never, { run: async (line, out) => { out(`answer to ${line}`); } });
    await wait();
    const type = async (line: string) => { written.length = 0; for (const c of line) process.stdin.emit('keypress', c, { name: c }); process.stdin.emit('keypress', '\r', { name: 'return' }); await wait(); return screen(); };
    const alt = async (name: 'left' | 'right') => { written.length = 0; process.stdin.emit('keypress', undefined, { name, meta: true }); await wait(); return screen(); };
    /** Clicks the word on the screen row the pattern finds, as the mouse would. */
    const click = async (word: string, row: RegExp) => {
      const raw = written.join('');
      const line = [...raw.matchAll(/\u001b\[(\d+);1H(.*?)(?=\u001b\[\d+;1H|$)/gs)].find((m) => row.test(m[2]!.replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '')))!;
      assert.ok(line, `no row matches ${row}`);
      const x = line[2]!.replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '').indexOf(word) + 2;
      written.length = 0;
      process.stdin.emit('data', Buffer.from(`\u001b[<0;${x};${line[1]}M\u001b[<0;${x};${line[1]}m`));
      await wait();
      return screen();
    };
    try { await drive({ type, alt, click }); } finally {
      process.stdin.emit('keypress', undefined, { name: 'escape' });
      process.stdin.emit('keypress', undefined, { name: 'escape' });
      await done;
    }
  } finally { release(); process.stdin.pause(); }
}

test('Tests opens under Quality by its typed command, by Alt+Right and by a click on its sub-tab', async () => {
  await deck(async ({ type, alt, click }) => {
    const quality = await type('tab quality');
    assert.match(quality, /\[ Quality \][\s\S]*Overview[\s\S]*Tests[\s\S]*Test runs[\s\S]*Checks/, 'Tests and Test runs sit after Overview');
    // Typed: the command fills its sub-tab.
    assert.match(await type('tests history'), /answer to tests history/);
    // Shortcut: the screen keeps the part last open. From Test runs, Alt+Left steps to Tests, then Overview; Alt+Right
    // steps forward again.
    assert.match(await alt('left'), /answer to tests list/);
    assert.match(await alt('left'), /\[ Overview \]/);
    assert.match(await alt('right'), /answer to tests list/);
    assert.match(await alt('right'), /answer to tests history/);
    await alt('left');
    await alt('left');
    // Click: on the row of sub-tabs, Tests opens.
    await type('tab inbox');
    const back = await type('tab quality');
    assert.match(back, /Test runs/);
    assert.match(await click('Tests', /Overview.*Tests.*Test runs/), /answer to tests list|The test suites found/);
  });
});

test('help keys lists every area, every sub-tab with its command, and the commands that have no tab', () => {
  for (const s of [...WORK_SECTIONS, ...QUALITY_SECTIONS, ...ROLE_SECTIONS]) assert.ok(KEYS.includes(s.short), `${s.short} is missing from help keys`);
  for (const s of GIT_SECTIONS) assert.ok(KEYS.includes(s.short), `${s.short} is missing from help keys`);
  for (const area of ['tab inbox', 'tab roles', 'tab quality', 'tab projects', 'tab agents', 'tab work', 'tab git', 'tab settings', 'Alt+1 to Alt+4', 'Alt+Left, Alt+Right']) assert.ok(KEYS.includes(area), area);
  const commandsOnly = KEYS.slice(KEYS.indexOf('Commands only'));
  for (const command of ['scripts', 'tasks', 'run', 'logs', 'ports', 'find', '!<command>']) assert.ok(commandsOnly.includes(command), `${command} is not listed as a command`);
  assert.doesNotMatch(KEYS, /^\s+(Ports|Docker|Environment|Logs|Search)\s{2,}tab /m, 'the items kept as commands have no tab');
});

test('ports lists the local ports and addresses each project named, and which named none', async () => {
  const said: string[] = [];
  const running = [{ name: 'web', state: 'running', pid: 10 }];
  const client = {
    call: async (method: string, args: { name?: string; project?: string }) => {
      if (method === 'status') return status(running);
      if (method === 'logs') return args.name === 'web' ? ['ready on http://localhost:5173/'] : args.name === 'api' ? ['Error: listen EADDRINUSE: address already in use :::8080'] : [];
      if (method === 'links') return args.project === 'web' ? [{ label: 'site', url: 'http://localhost:5173/' }] : [];
      return [];
    },
  };
  await execute('ports', { client: client as never, out: (t: string) => { said.push(t); }, interactive: false, json: false, ask: null, quit: () => undefined });
  const text = said.join('\n').replace(/\u001b\[[\d;]*m/g, '');
  assert.match(text, /web\s+running\s+5173\s+http:\/\/localhost:5173\//);
  assert.match(text, /api\s+stopped\s+8080 \(8080 was in use\)/);
  assert.match(text, /no port named yet: docs/);
  assert.match(text, /free <port>/);
  said.length = 0;
  await execute('ports web --json', { client: client as never, out: (t: string) => { said.push(t); }, interactive: false, json: true, ask: null, quit: () => undefined });
  assert.deepEqual(JSON.parse(said.join('')), [{ project: 'web', state: 'running', ports: [5173], refused: null, addresses: ['http://localhost:5173/'] }]);
  await assert.rejects(execute('ports nope', { client: client as never, out: () => undefined, interactive: false, json: false, ask: null, quit: () => undefined }), /unknown project 'nope'/);
});
