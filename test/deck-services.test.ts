import './own-home.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runDash } from '../src/ui/dash.ts';
import { captureStdout } from './helpers.ts';

process.env.ONECREW_AGENTS = 'none';

const COMPOSE = 'services:\n  api:\n    ports:\n      - "8787:80"\n  worker:\n    image: x\n  gateway:\n    ports:\n      - "8080:80"\n';
const tail = ['api     | listening on 8787', 'worker  | job one started', 'gateway | proxy ready', 'api     | GET /x 200', 'worker  | job one done'];
const entry = (name: string, lines: string[]) => ({ name, kind: 'service', project: name, state: 'running', pid: 1, childPid: 2, startedAt: 1, exitCode: null, owned: true, verified: true, muted: false, answers: [], tail: lines });
const base = (dir: string, entries: unknown[], names: string[]) => ({ root: '/w', git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], projects: names.map((n) => ({ name: n, dirName: n, dir: join(dir, n), kind: 'dev-run', reload: false, gitChanged: 0 })), entries, defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } });

const bar = (s: string) => new RegExp(`[+] ${s}\\s+running`);

const written_: string[] = [];

async function drive(status: unknown, steps: (open: (cmd: string) => Promise<string>) => Promise<void>) {
  const client = { call: async (m: string) => (m === 'status' ? status : m === 'logs' ? tail : []), onEvent: () => () => undefined };
  const written = written_;
  const release = captureStdout(written);
  const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
  const type = async (text: string) => { written.length = 0; for (const c of text) process.stdin.emit('keypress', c, { name: c }); process.stdin.emit('keypress', '\r', { name: 'return' }); await wait(); return written.join(''); };
  try {
    const done = runDash(client as never, { run: async () => undefined });
    await wait();
    await steps(type);
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); }
}

test('three services are listed down the left with one bar that stays while switching, and each tab holds only its own lines', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'deck-svc-'));
  try {
    require_(dir, 'backend', COMPOSE);
    await drive(base(dir, [entry('backend', tail)], ['backend']), async (type) => {
      const first = await type('tab backend');
      assert.match(first, /▌ All services/);
      for (const s of ['api', 'worker', 'gateway']) assert.match(first, new RegExp(`  ${s} +│`), `${s} is in the list`);
      for (const s of ['api', 'worker', 'gateway']) assert.match(first, bar(s), `${s} is in the bar`);
      assert.match(first, /listening on 8787/);
      assert.match(first, /proxy ready/);
      const worker = await type('service worker');
      assert.match(worker, /▌ worker +│/);
      for (const s of ['api', 'worker', 'gateway']) assert.match(worker, bar(s), `${s} stays in the bar`);
      assert.match(worker, /job one started/);
      assert.doesNotMatch(worker, /listening on 8787|proxy ready|GET \/x/, 'other services do not appear');
      const none = await type('service nope');
      assert.match(none, /backend has no service 'nope'; it runs: api, worker, gateway/);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a project with no services shows its one stream as before', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'deck-svc-'));
  try {
    require_(dir, 'plain', '');
    await drive(base(dir, [entry('plain', ['hello from plain'])], ['plain']), async (type) => {
      const screen = await type('tab plain');
      assert.match(screen, /hello from plain/);
      assert.doesNotMatch(screen, /All services/);
      assert.match(await type('service api'), /plain declares no services/);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a click on a service in the list opens it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'deck-svc-'));
  try {
    require_(dir, 'backend', COMPOSE);
    await drive(base(dir, [entry('backend', tail)], ['backend']), async (type) => {
      const screen = await type('tab backend');
      const rows = [...screen.matchAll(/\[(\d+);1H((?:[^]|\[[\d;]*m)*)/g)];
      const at = rows.find((m) => /  worker +│/.test(m[2]!.replace(/\u001b\[[\d;]*m/g, '')))!;
      const col = 4;
      written_.length = 0;
      process.stdin.emit('data', Buffer.from(`[<0;${col};${at[1]}M[<0;${col};${at[1]}m`));
      await new Promise((r) => setTimeout(r, 200));
      const after = written_.join('');
      assert.match(after, /▌ worker +│/);
      assert.doesNotMatch(after, /proxy ready/);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function require_(root: string, name: string, compose: string): void {
  const d = join(root, name);
  mkdirSync(d, { recursive: true });
  if (compose) writeFileSync(join(d, 'compose.yml'), compose);
}
