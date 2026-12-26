// The developer's day on the deck (issues 4 and 27): tests are a part of Code, opened by click, by Alt+Right and
// by typing their command; ports, scripts, logs, search and anything else stay commands, listed in `help keys`.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureStdout } from './helpers.ts';
import { PLACES } from '../src/core/places.ts';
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

test('Tests opens under Code by its typed command, by Alt+Right and by a click on its part', async () => {
  await deck(async ({ type, alt, click }) => {
    const checks = await type('tab quality');
    assert.match(checks, /\[Code\][\s\S]*Changes[\s\S]*Pull requests[\s\S]*Tests[\s\S]*\[ Checks \][\s\S]*Releases/);
    // Typed: the command fills its part.
    assert.match(await type('tests history'), /answer to tests history/);
    // Alt+Left and Alt+Right step through the parts of the place.
    assert.match(await alt('left'), /\[ Pull requests \]/);
    assert.match(await alt('right'), /answer to tests list/);
    assert.match(await alt('right'), /\[ Checks \]/);
    // A place opens on the part it was left on; a click opens another.
    await type('tab inbox');
    assert.match(await type('tab code'), /\[ Checks \]/);
    assert.match(await click('Tests', /Pull requests.*Tests.*Checks/), /answer to tests list|The test suites found/);
  });
});

test('help keys lists every place, every part and what it shows, and the commands that have no tab', () => {
  for (const s of [...WORK_SECTIONS, ...QUALITY_SECTIONS, ...ROLE_SECTIONS]) assert.ok(KEYS.includes(s.short), `${s.short} is missing from help keys`);
  for (const s of GIT_SECTIONS) assert.ok(KEYS.includes(s.short), `${s.short} is missing from help keys`);
  for (const p of PLACES) { assert.ok(KEYS.includes(`tab ${p.id}`), p.id); for (const x of p.parts) assert.ok(KEYS.includes(x.title), x.title); }
  for (const key of ['Alt+1 to Alt+7', 'Alt+Left, Alt+Right', 'Ctrl+K']) assert.ok(KEYS.includes(key), key);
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
