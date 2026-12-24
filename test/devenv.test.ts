// The port contract, an adapter that passes it, and the three safeguards: unverified until run, trust first, tool check first.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ToolchainAdapter, discover, type DevEnvironmentPort, type Proc, type Res, type Status } from '../src/core/devenv.ts';
import { portConformance, type Harness } from './devenv-conformance.ts';

/** A fake process: it prints when told to and never touches the machine. */
class FakeProc implements Proc {
  pid: number | null = 4000 + Math.floor(Math.random() * 1000);
  written: string[] = [];
  private lineCb: ((l: string) => void)[] = [];
  private exitCb: ((c: number | null) => void)[] = [];
  write(t: string): void { this.written.push(t); }
  kill(): void { /* the adapter marks it exited itself */ }
  onLine(cb: (l: string) => void): void { this.lineCb.push(cb); }
  onExit(cb: (c: number | null) => void): void { this.exitCb.push(cb); }
  say(l: string): void { this.lineCb.forEach((cb) => cb(l)); }
  end(code: number): void { this.exitCb.forEach((cb) => cb(code)); }
}

function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-devenv-'));
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), text); }
  return dir;
}
const NODE = { 'package.json': JSON.stringify({ scripts: { dev: 'vite' } }), 'package-lock.json': '{}' };

function adapter(dir: string, over: { which?: (t: string) => boolean } = {}): { a: ToolchainAdapter; procs: FakeProc[]; spawned: string[] } {
  const procs: FakeProc[] = [];
  const spawned: string[] = [];
  const a = new ToolchainAdapter({ root: dir, which: over.which ?? (() => true), spawn: (command) => { spawned.push(command); const p = new FakeProc(); procs.push(p); return p; } });
  return { a, procs, spawned };
}

// 1. A fake adapter written from scratch passes the conformance suite (the port is implementable by anything).
class MemoryEnv implements DevEnvironmentPort {
  private on = new Set<string>();
  private out: string[] = [];
  private muted = new Set<string>();
  private known(n: string): boolean { return n === 'app'; }
  private bad(): Res<never> { return { ok: false, reason: 'unknown-project', message: 'unknown' }; }
  private st(n: string): Status { return { name: n, running: this.on.has(n), pid: this.on.has(n) ? 1 : null, verified: 'unverified', command: 'x' }; }
  async start(n: string) { if (!this.known(n)) return this.bad(); this.on.add(n); return { ok: true as const, value: this.st(n) }; }
  async stop(n: string) { if (!this.known(n)) return this.bad(); this.on.delete(n); return { ok: true as const, value: this.st(n) }; }
  async restart(n: string) { const s = await this.stop(n); return s.ok ? this.start(n) : s; }
  async rebuild(n: string) { return this.restart(n); }
  async status(n: string) { return this.known(n) ? { ok: true as const, value: this.st(n) } : this.bad(); }
  async logs(n: string, k: number) { return this.known(n) ? { ok: true as const, value: this.out.slice(-k) } : this.bad(); }
  async sendInput(n: string) { if (!this.known(n)) return this.bad(); return this.on.has(n) ? { ok: true as const, value: undefined } : { ok: false as const, reason: 'not-running' as const, message: 'not running' }; }
  async mute(n: string, m: boolean) { if (!this.known(n)) return this.bad(); if (m) this.muted.add(n); else this.muted.delete(n); return { ok: true as const, value: undefined }; }
  async health(n: string) { return this.known(n) ? { ok: true as const, value: { healthy: this.on.has(n), detail: '' } } : this.bad(); }
  async ready(n: string) { return this.known(n) ? { ok: true as const, value: this.on.has(n) && this.out.length > 0 } : this.bad(); }
  say(l: string): void { this.out.push(l); }
}
portConformance('a from-scratch in-memory adapter', () => { const e = new MemoryEnv(); return { port: e, project: 'app', emit: (l) => e.say(l) } satisfies Harness; });

// 2. The toolchain adapter passes the same suite.
portConformance('the toolchain adapter', () => {
  const dir = repo(NODE);
  const { a, procs } = adapter(dir);
  a.trust();
  return { port: a, project: 'node', emit: (l) => procs.at(-1)!.say(l) } satisfies Harness;
});

test('a discovered command is unverified until it has run, and failure is recorded as failed', async () => {
  const dir = repo(NODE);
  try {
    const { a, procs } = adapter(dir);
    a.trust();
    assert.deepEqual(a.projects().map((p) => [p.name, p.command]), [['node', 'npm run dev']]);
    const before = await a.status('node');
    assert.ok(before.ok && before.value.verified === 'unverified', 'found, never run');
    await a.start('node');
    procs[0]!.say('ready');
    await new Promise((r) => setTimeout(r, 10));
    const running = await a.status('node');
    assert.ok(running.ok && running.value.verified === 'verified', 'it ran and printed, so it has worked once');
    assert.equal((JSON.parse(readFileSync(join(dir, '.onecrew', 'dev.json'), 'utf8')) as { verified: { node: { verified: string } } }).verified.node.verified, 'verified');
    // a changed command is unverified again; a crash is a failure
    const file = join(dir, '.onecrew', 'dev.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...cfg, projects: { node: { command: 'npm run dev -- --host' } } }));
    assert.equal(a.verifiedOf(a.projects()[0]!), 'unverified', 'a different command has not been verified');
    await a.stop('node');
    assert.equal(a.trusted(), false, 'and it needs a new yes');
    a.trust();
    await a.start('node');
    procs.at(-1)!.end(1);
    assert.equal(a.verifiedOf(a.projects()[0]!), 'failed');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a missing tool gives the command to get it and runs nothing', async () => {
  const dir = repo({ 'docker-compose.yml': 'services: {}' });
  try {
    const { a, spawned } = adapter(dir, { which: (t) => t !== 'docker' });
    a.trust();
    const r = await a.start('docker');
    assert.ok(!r.ok && r.reason === 'missing-tool');
    assert.match(r.ok ? '' : r.message, /docker is not installed, so 'docker compose up' was not run\. To get it: install Docker Desktop or Docker Engine from https:\/\/docs\.docker\.com\/get-docker/);
    assert.deepEqual(spawned, [], 'nothing was spawned');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an untrusted repository runs nothing until the person trusts it', async () => {
  const dir = repo(NODE);
  try {
    const { a, spawned } = adapter(dir);
    const r = await a.start('node');
    assert.ok(!r.ok && r.reason === 'needs-trust');
    assert.match(r.ok ? '' : r.message, /onecrew trust/);
    assert.deepEqual(spawned, []);
    a.trust();
    assert.ok((await a.start('node')).ok);
    assert.equal(spawned.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ecosystems are recognized, and a project’s own entry replaces a discovered one', () => {
  const dir = repo({ ...NODE, 'pubspec.yaml': 'name: x', 'go.mod': 'module x', '.onecrew/dev.json': JSON.stringify({ projects: { node: { command: 'make web', cwd: 'web' }, api: { command: 'make api' } } }) });
  try {
    const found = discover(dir);
    assert.deepEqual(found.map((p) => [p.name, p.command, p.cwd]).sort(), [['api', 'make api', '.'], ['flutter', 'flutter run', '.'], ['go', 'go run .', '.'], ['node', 'make web', 'web']]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('onecrew dev lists what was found with its state, and a yes is recorded outside the repository', async () => {
  const { devCommand } = await import('../src/core/devenv.ts');
  const dir = repo({ 'docker-compose.yml': 'services: {}' });
  try {
    const out: string[] = [];
    assert.equal(devCommand([], dir, (t) => out.push(t), (t) => t !== 'docker'), 0);
    assert.match(out.join('\n'), /Not allowed yet/);
    assert.match(out.join('\n'), /docker\s+docker compose up\s+unverified\s+tool missing: install Docker/);
    out.length = 0;
    adapter(dir).a.trust();
    assert.equal(existsSync(join(dir, '.onecrew', 'dev.json')), false, 'a clone cannot bring its own yes');
    devCommand([], dir, (t) => out.push(t), () => true);
    assert.match(out.join('\n'), /Allowed: these commands may run/);
    assert.equal(devCommand(['bogus'], dir, () => undefined), 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
