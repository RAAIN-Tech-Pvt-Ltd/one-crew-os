// `--json` is an answer for a script: a command either prints JSON, or says it has none and does nothing.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const CLI = fileURLToPath(new URL('../bin/onecrew.js', import.meta.url));

test('every command that offers --json answers with JSON, and one without it refuses before it does anything', async () => {
  const work = mkdtempSync(join(tmpdir(), 'json-')), root = join(work, 'shop'), env = { ...process.env, ONECREW_HOME: join(work, 'home'), NO_COLOR: '1' };
  mkdirSync(root); writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'shop' }));
  execFileSync('git', ['init', '-qb', 'main'], { cwd: root });
  const run = (line: string): Promise<{ code: number | null; out: string; err: string }> => new Promise((done) => {
    const p = spawn(process.execPath, [CLI, ...line.split(' ')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; }); p.on('close', (code) => done({ code, out, err }));
  });
  try {
    const yes = ['architect inspect', 'feedback status', 'inbox', 'role', 'role list', 'role runs', 'role spend', 'runs list', 'structure', 'social list', 'watch', 'risk git push', 'reliability cases', 'qa cases', 'config list'];
    const no = ['company people', 'docs feature list', 'storage', 'setup --yes'];
    const queue = [...yes, ...no], got = new Map<string, Awaited<ReturnType<typeof run>>>();
    await Promise.all([1, 2, 3].map(async () => { for (let c = queue.shift(); c !== undefined; c = queue.shift()) got.set(c, await run(`${c} --json`)); }));
    for (const c of yes) assert.doesNotThrow(() => JSON.parse(got.get(c)!.out), `${c}: ${got.get(c)!.out.slice(0, 200)}${got.get(c)!.err.slice(0, 200)}`);
    for (const c of no) { assert.equal(got.get(c)!.code, 2, c); assert.equal(got.get(c)!.out, '', c); assert.match(got.get(c)!.err, /has no --json\. Nothing was done/, c); }
  } finally { await run('down'); rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});
