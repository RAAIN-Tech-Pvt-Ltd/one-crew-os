// A project that ends as soon as it starts is never reported as started: the exit code, the reason and its own error
// lines are said instead.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorLines, failureReason } from '../src/core/daemon/reason.ts';
import { execute } from '../src/ui/commands.ts';
import { hintsFor } from '../src/ui/hints.ts';

const project = (name: string) => ({ name, dirName: name, dir: `/w/${name}`, kind: 'scripts', reload: false, gitChanged: 0 });

/** A stand-in service whose projects behave as given once started: how they end, or that they stay up. */
function service(ends: Record<string, { exitCode: number | null; tail: string[]; after?: number; up?: boolean }>) {
  const started = new Map<string, number>();
  const now = () => ({
    root: '/w', git: null, repos: [], projects: Object.keys(ends).map(project), defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' },
    entries: [...started].map(([name, at]) => {
      const e = ends[name]!;
      const over = !e.up && Date.now() - at >= (e.after ?? 0);
      return { name, kind: 'service', project: name, state: over ? 'exited' : 'running', pid: 1, startedAt: at, exitCode: over ? e.exitCode : null, answers: [], tail: over || e.up ? e.tail : [], note: over ? failureReason(e.tail) : undefined };
    }),
  });
  const out: string[] = [];
  const client = { root: '/w', call: async (m: string, p: { project?: string }) => { if (m === 'start') started.set(p.project!, Date.now()); return m === 'status' ? now() : {}; } };
  const run = (line: string, o: object = {}) => execute(line, { client: client as never, out: (t: string) => out.push(t.replace(/\u001b\[[\d;]*m/g, '')), interactive: true, json: false, ask: null, quit: () => undefined, settleMs: 400, ...o } as never);
  return { run, text: () => out.join('\n') };
}

test('a project that exits at once is said to have stopped, with its exit code, the reason and its error lines', async () => {
  const s = service({ api: { exitCode: 1, after: 150, tail: ['> api@1.0.0 dev', "Error: Cannot find module 'express'", '    at Module._load (node:internal)', 'Node.js v24.1.0'] } });
  await s.run('start api');
  assert.match(s.text(), /api stopped as soon as it started \(exit code 1\): the package express is not installed/);
  assert.match(s.text(), /Error: Cannot find module 'express'/);
  assert.match(s.text(), /Try: .*npm install/);
  assert.doesNotMatch(s.text(), /started api|at Module/);
  await assert.rejects(s.run('start api', { interactive: false }), /start failed for: api/, 'a script learns it by the exit code');
});

test('several projects are watched together, and one that names its address is not waited for', async () => {
  const s = service({ web: { exitCode: null, up: true, tail: ['  Local: http://localhost:5173/'] }, api: { exitCode: 2, tail: ['fatal: no config'] }, once: { exitCode: 0, tail: ['done'] } });
  const from = Date.now();
  await assert.rejects(s.run('start web api once'), /start failed for: api/);
  assert.ok(Date.now() - from < 350, 'nothing waited for the full time');
  assert.match(s.text(), /started web/);
  assert.match(s.text(), /api stopped as soon as it started \(exit code 2\)/);
  assert.match(s.text(), /once ran and finished/);
});

test('with json, one that ended at once is not ok and says why', async () => {
  const s = service({ api: { exitCode: 1, tail: ['sh: 1: vite: not found'] } });
  await s.run('start api', { json: true, interactive: true });
  assert.deepEqual(JSON.parse(s.text()).map((r: { ok: boolean }) => r.ok), [false]);
  assert.match(s.text(), /the program vite was not found/);
});

test('known causes are named, and nothing is guessed', () => {
  const says: [string, RegExp][] = [
    ['Error: listen EADDRINUSE: address already in use :::4173', /port 4173 is already in use/],
    ["Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'vite' imported from /w/x.js", /the package vite is not installed/],
    ["Error: Cannot find module '/w/api/server.js'", /the file \/w\/api\/server\.js does not exist/],
    ["ModuleNotFoundError: No module named 'flask'", /the Python package flask is not installed/],
    ['sh: 1: vite: not found', /the program vite was not found/],
    ['bash: line 1: pnpm: command not found', /the program pnpm was not found/],
    ["'uvicorn' is not recognized as an internal or external command,", /the program uvicorn was not found/],
    ['Error: spawn docker ENOENT', /the program docker was not found/],
    ['Error: Missing required environment variable DATABASE_URL', /the setting DATABASE_URL is missing/],
    ['Error: JWT_SECRET is not set', /the setting JWT_SECRET is missing/],
    ["KeyError: 'STRIPE_KEY'", /the setting STRIPE_KEY is missing/],
    ['You are using Node.js 18.1.0. Vite requires Node.js version 20.19+ or 22.12+.', /it needs Node\.js 20\.19\+/],
    ["ERROR: Package 'x' requires a different Python: 3.9.1 not in '>=3.11'", /it needs Python >=3\.11/],
  ];
  for (const [line, reason] of says) assert.match(failureReason(['starting', line]) ?? 'none', reason, line);
  for (const line of ['Error: boom', 'the user name is required', 'GET /missing 404 not found', 'Error: value must be set']) assert.equal(failureReason([line]), undefined, line);
});

test('the error lines are the ones that say what is wrong, and the next step fits the reason', () => {
  assert.deepEqual(errorLines(['ready', 'Error: no DATABASE_URL', '    at x (y)', 'bye']), ['Error: no DATABASE_URL']);
  assert.deepEqual(errorLines(['a', 'b', 'c', 'd']), ['b', 'c', 'd'], 'with no error line, the last ones printed');
  const run = (tail: string[]) => hintsFor({ state: 'exited', exitCode: 1, tail, note: failureReason(tail) }, 'api');
  assert.match(run(['Error: JWT_SECRET is not set'])[0]!.why, /\.env/);
  assert.match(run(["Error: Cannot find module '/w/server.js'"])[0]!.command, /^logs api/);
});
