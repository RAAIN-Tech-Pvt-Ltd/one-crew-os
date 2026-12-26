// Missing shell packages are installed once, saying so; a failure says why and gives nothing.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { ensureShellDeps, loadShellDeps, release, type ShellDeps } from '../src/core/shell/pty.ts';

test('missing shell packages are installed, and the reason is said when they still cannot load', async () => {
  const said: string[] = [];
  let installs = 0;
  const deps = {} as ShellDeps;
  assert.equal(await ensureShellDeps((l) => said.push(l), async () => (installs ? deps : 'missing'), async () => { installs++; }), deps);
  assert.match(said[0]!, /Installing them now/);
  assert.equal(await ensureShellDeps((l) => said.push(l), async () => 'no binary', async () => undefined), null);
  assert.ok(said.some((l) => l.includes('no binary')));
});

test('closing a terminal ends a program that has printed nothing', async (t) => {
  const deps = await loadShellDeps();
  if (typeof deps === 'string') return t.skip(deps);
  // In a process of its own: on Windows node-pty keeps the process of a silent program's terminal open.
  const url = (p: string) => JSON.stringify(new URL(p, import.meta.url).href);
  const script = `
    import { isAlive } from ${url('../src/core/runs/tree.ts')};
    import { loadShellDeps, release } from ${url('../src/core/shell/pty.ts')};
    const pty = (await loadShellDeps()).spawn(process.execPath, ['-e', 'process.stdin.resume()'], { cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
    const done = (said) => { const alive = isAlive(pty.pid); if (alive) process.kill(pty.pid); console.log(JSON.stringify({ said, alive })); process.exit(0); };
    pty.onExit(() => done(true));
    setTimeout(() => { release(pty, false); setTimeout(() => done(false), 8000); }, 500);`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { timeout: 30_000, windowsHide: true });
  assert.deepEqual(JSON.parse(stdout), { said: true, alive: false });
});

test('nothing is ended by number once a program has gone: the number may be another program\'s by then', { timeout: 30_000 }, async (t) => {
  const deps = await loadShellDeps();
  if (typeof deps === 'string') return t.skip(deps);
  const ended: string[] = [], real = process.kill.bind(process);
  try {
    for (const how of ['closed', 'ended by itself']) {
      const pty = deps.spawn(process.execPath, ['-e', `console.log('up');${how === 'closed' ? 'process.stdin.resume()' : ''}`], { cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
      const up = new Promise<void>((ok) => pty.onData((d) => { if (d.includes('up')) ok(); })), gone = new Promise<void>((ok) => pty.onExit(() => ok()));
      await up;
      if (how === 'closed') release(pty, false);
      await gone;
      // The program has gone. A kill from here on is recorded and not carried out.
      process.kill = ((pid: number, signal?: string | number) => { if (signal === 0) return real(pid, 0); ended.push(how); return true; }) as typeof process.kill;
      if (how !== 'closed') release(pty, true);
      await new Promise((r) => setTimeout(r, 6000));
      process.kill = real;
    }
  } finally { process.kill = real; }
  assert.deepEqual(ended, []);
});
