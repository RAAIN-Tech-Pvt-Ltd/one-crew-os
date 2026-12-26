// What a newcomer types next, in the order the product itself suggests it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assetsCommand } from '../src/core/assets/cli.ts';

const BIN = resolve('bin/onecrew.js');
function place(): { dir: string; run: (...args: string[]) => { code: number | null; text: string }; done: () => void } {
  const at = mkdtempSync(join(tmpdir(), 'onecrew-first-')), dir = join(at, 'shop');
  mkdirSync(dir);
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const env: NodeJS.ProcessEnv = { ...process.env, ONECREW_HOME: join(at, 'home') };
  delete env.ONECREW_PLATFORM_URL;
  const run = (...args: string[]) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd: dir, env, encoding: 'utf8', windowsHide: true }); return { code: r.status, text: r.stdout + r.stderr }; };
  return { dir, run, done: () => { run('daemon', 'stop'); rmSync(at, { recursive: true, force: true, maxRetries: 5 }); } };
}

test('a brand kit named after the brand is found by the next command, and two kits are asked about', async () => {
  const p = place(), said: string[] = [], assets = (...a: string[]) => { said.length = 0; return assetsCommand(p.dir, a, (t) => said.push(t)); };
  try {
    await assets('init', '--name', 'Blue Kite');
    assert.equal(await assets('update', '--tagline', 'Flies'), 0, said.join('\n'));
    assert.match(said.join('\n'), /blue-kite/);
    await assets('init', '--name', 'Red Kite');
    assert.equal(await assets('update', '--tagline', 'Flies'), 2);
    assert.match(said.join('\n'), /2 kits here: blue-kite, red-kite/);
  } finally { p.done(); }
});

test('a business folder in the repository is used, and without one the way to make it is said', () => {
  const p = place();
  try {
    const none = p.run('biz', 'new', 'product', 'kite');
    assert.equal(none.code, 1);
    assert.match(none.text, /onecrew init --business business --create/);
    assert.match(p.run('founder', 'readiness', 'kite').text, /onecrew init --business business --create/);
    mkdirSync(join(p.dir, 'business'));
    assert.equal(p.run('biz', 'new', 'product', 'kite').code, 0);
    assert.match(p.run('founder', 'readiness', 'kite').text, /Readiness: \d+\/100/);
  } finally { p.done(); }
});

test('a business folder somewhere else, once named, serves the founder tools too', () => {
  const p = place();
  try {
    assert.equal(p.run('init', '--business', '../papers', '--create', '--yes').code, 0);
    assert.equal(p.run('biz', 'new', 'product', 'kite').code, 0);
    assert.match(p.run('founder', 'readiness', 'kite').text, /Readiness: \d+\/100/);
  } finally { p.done(); }
});

test('what needs a onecrew account says accounts are not open and what to do instead; a lone repository is a project', () => {
  const p = place();
  try {
    writeFileSync(join(p.dir, 'r.html'), '<p>x</p>');
    writeFileSync(join(p.dir, 'package.json'), '{"scripts":{"dev":"node x.js"}}');
    assert.match(p.run('reports', 'share', 'r.html').text, /not open yet.*reports pdf/);
    assert.match(p.run('sync', 'push').text, /not open yet.*sync cloud on --folder/);
    assert.match(p.run('projects').text, /onecrew start repo/);
  } finally { p.done(); }
});
