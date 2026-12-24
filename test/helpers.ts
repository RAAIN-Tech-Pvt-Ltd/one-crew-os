import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client } from '../src/core/daemon/client.ts';
import { isAlive } from '../src/core/proc.ts';

export const isWindows = process.platform === 'win32';

const RUNNER = String.raw`param([switch]$Inside, [switch]$Rebuild, [string]$Task = '', [string]$Device = '', [string]$Flavor = '')
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
if ($Task) {
    switch ($Task) {
        'list'    { Write-Output 'test fail lint slow choices links'; return }
        'choices' { Write-Output 'Q|device|Pick a device'; Write-Output 'O|Phone A|a'; Write-Output 'O|Phone B|b'; return }
        'links'   { Write-Output 'Web|http://localhost:1234'; return }
        'test'    { Write-Output 'running tests'; exit 0 }
        'fail'    { Write-Output 'failing'; exit 3 }
        'slow'    { Start-Sleep -Seconds 2; Write-Output 'slow done'; exit 5 }
    }
    return
}
Write-Output "started device=$Device flavor=$Flavor rebuild=$Rebuild"
$kid = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep 600' -WindowStyle Hidden -PassThru
Set-Content -Path (Join-Path $here 'child.pid') -Value $kid.Id
while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { Start-Sleep -Seconds 1; continue }
    Write-Output "echo: $line"
}
`;

/** The same fixture for the POSIX twin of the contract (--inside, --task <name>, --<param> <value>). */
const RUNNER_SH = String.raw`#!/usr/bin/env bash
here="$(cd "$(dirname "$0")" && pwd)"
task=''; device=''; flavor=''; rebuild=0
while [ $# -gt 0 ]; do
  case "$1" in
    --inside) ;;
    --rebuild) rebuild=1 ;;
    --task) task="$2"; shift ;;
    --device) device="$2"; shift ;;
    --flavor) flavor="$2"; shift ;;
  esac
  shift
done
if [ -n "$task" ]; then
  case "$task" in
    list) echo 'test fail lint slow choices links' ;;
    choices) echo 'Q|device|Pick a device'; echo 'O|Phone A|a'; echo 'O|Phone B|b' ;;
    links) echo 'Web|http://localhost:1234' ;;
    test) echo 'running tests'; exit 0 ;;
    fail) echo 'failing'; exit 3 ;;
    slow) sleep 2; echo 'slow done'; exit 5 ;;
  esac
  exit 0
fi
echo "started device=$device flavor=$flavor rebuild=$rebuild"
sleep 600 &
echo $! > "$here/child.pid"
while true; do
  if IFS= read -r line; then echo "echo: $line"; else sleep 1; fi
done
`;

/** Options in the platform's own spelling: -Flavor qa on Windows, --flavor qa elsewhere. */
export const opt = (name: string, value: string): string[] => (isWindows ? [`-${name.charAt(0).toUpperCase()}${name.slice(1)}`, value] : [`--${name}`, value]);
export const runnerName = isWindows ? 'dev-run.ps1' : 'dev-run.sh';

export interface Fixture {
  root: string;
  home: string;
  dir: (name: string) => string;
  cleanup: () => Promise<void>;
}

/** A workspace of three projects (acme-api, acme-mobile, acme-web) that follow the dev-run contract. */
export function makeWorkspace(): Fixture {
  const base = mkdtempSync(join(tmpdir(), 'crew-test-'));
  const root = join(base, 'ws');
  const home = join(base, 'home');
  mkdirSync(root, { recursive: true });
  mkdirSync(home, { recursive: true });
  for (const name of ['acme-api', 'acme-mobile', 'acme-web']) {
    mkdirSync(join(root, name), { recursive: true });
    if (isWindows) writeFileSync(join(root, name, 'dev-run.ps1'), RUNNER.replace(/\n/g, '\r\n'));
    else writeFileSync(join(root, name, 'dev-run.sh'), RUNNER_SH, { mode: 0o755 });
  }
  writeFileSync(join(root, 'acme-mobile', 'pubspec.yaml'), 'name: mobile\n');
  mkdirSync(join(root, 'docs'));
  process.env.ONECREW_HOME = home;
  return {
    root,
    home,
    dir: (name) => join(root, name),
    async cleanup() {
      try {
        const c = await Client.open(root, { autostart: false });
        await c.call('shutdown', { stopServices: true });
        await sleep(800);
        // Whatever the daemon could not stop is killed by a fresh daemon's cleanup, so no test process outlives the suite.
        const c2 = await Client.open(root);
        await c2.call('cleanup', { confirm: true }).catch(() => undefined);
        await c2.call('shutdown', { stopServices: true }).catch(() => undefined);
        c2.close();
        c.close();
      } catch { /* no daemon */ }
      await sleep(400);
      // Windows keeps a folder locked until the last process that ran in it has gone, which takes longer on a busy machine.
      rmSync(base, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
    },
  };
}

/**
 * Collects what the product prints. Only text is taken: the test runner reports results over the same stream as bytes,
 * and swallowing those loses tests from the report. Call the returned function to put the stream back.
 */
export function captureStdout(into: string[]): () => void {
  const real = process.stdout.write;
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (typeof chunk !== 'string') return (real as (...a: unknown[]) => boolean).call(process.stdout, chunk, ...rest);
    into.push(chunk);
    return true;
  }) as typeof process.stdout.write;
  return () => { process.stdout.write = real; };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function waitFor<T>(fn: () => Promise<T | false | null | undefined> | T | false | null | undefined, what: string, ms = 20000): Promise<T> {
  const until = Date.now() + ms;
  let last: unknown;
  while (Date.now() < until) {
    try {
      const v = await fn();
      if (v) return v as T;
    } catch (err) {
      last = err;
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (${String(last)})` : ''}`);
}

/** Polls until the process is gone. The default allows for a loaded machine, where a stop can take several seconds. */
export async function waitGone(pid: number, what: string, ms = 20000): Promise<void> {
  await waitFor(() => !isAlive(pid), what, ms);
}

/** A fresh git repository with one commit on main, and a bare `origin` it can push to. Uses a private ONECREW_HOME. */
export function makeRepo(files: Record<string, string> = { 'README.md': '# demo\n' }): { root: string; origin: string; run: (...args: string[]) => string; write: (rel: string, text: string) => void } {
  const base = mkdtempSync(join(tmpdir(), 'crew-repo-'));
  const root = join(base, 'repo');
  const origin = join(base, 'origin.git');
  mkdirSync(root);
  process.env.ONECREW_HOME ??= join(base, 'home');
  const run = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (rel: string, text: string) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 'dev@example.com');
  run('config', 'user.name', 'Dev');
  run('config', 'commit.gpgsign', 'false');
  // The machine's line-ending setting must not change what the tests read back.
  run('config', 'core.autocrlf', 'false');
  run('remote', 'add', 'origin', origin);
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  run('add', '-A');
  run('commit', '-q', '-m', 'chore: init');
  run('push', '-q', '-u', 'origin', 'main');
  return { root, origin, run, write };
}
