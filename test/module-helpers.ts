/** Helpers for the module tests: a git repository to work in, and `onecrew <module> ...` run as a person runs it. */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const CLI = resolve('src/core/cli.ts');

export function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'onecrew-module-repo-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@example.com');
  g('config', 'user.name', 'T');
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  g('add', '-A');
  g('commit', '-qm', 'init');
  return dir;
}

export interface Ran { code: number; text: string }

/** One machine: its own data folder, and a way to run onecrew on it. Each command is a process of its own. */
export function machine(extra: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'onecrew-module-home-'));
  const runWith = (o: { cwd: string; input?: string; env?: Record<string, string> }, ...args: string[]): Promise<Ran> =>
    new Promise((done) => {
      // Set by the runner of these tests; a test run that onecrew starts must not think it is part of this one.
      const { NODE_TEST_CONTEXT: _, ...env } = process.env;
      const child = spawn(process.execPath, [CLI, ...args], { cwd: o.cwd, env: { ...env, ONECREW_HOME: home, ...extra, ...o.env }, stdio: ['pipe', 'pipe', 'pipe'] });
      let text = '';
      child.stdout.on('data', (d) => (text += String(d)));
      child.stderr.on('data', (d) => (text += String(d)));
      child.stdin.on('error', () => undefined);
      child.stdin.end(o.input ?? '');
      child.on('close', (code, signal) => done({ code: code ?? 1, text: text || `[${args.join(' ')} printed nothing: code ${code}, signal ${signal}]` }));
    });
  return { home, runWith, run: (cwd: string, ...args: string[]) => runWith({ cwd }, ...args) };
}
