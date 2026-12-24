// A starter identity from a name: complete, deterministic, never overwriting your edits, and rendered by a real browser.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { contrast, initials, kitFiles, palette, SYMBOLS, writeKit } from '../src/core/assets/brand.ts';
import { assetsCommand, kitFolder } from '../src/core/assets/cli.ts';
import { exportImages, ico, renderVideo } from '../src/core/assets/render.ts';
import { findBrowser } from '../src/core/browser.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-assets-home-'));
const input = { name: 'Shop & Co', tagline: 'Orders without the paperwork', color: '#7c3aed', points: ['Take an order', 'Send the invoice'] };
const temp = () => mkdtempSync(join(tmpdir(), 'onecrew-assets-'));

test('the kit is complete, the same every time, self-contained and readable', () => {
  const files = kitFiles(input);
  for (const f of ['logo/logo.svg', 'logo/logo-on-dark.svg', 'lockup/lockup-horizontal.svg', 'favicon/favicon.svg', 'app-icon/app-icon.svg', 'social/social-card.svg', 'colors/colors.css', 'README.md', 'index.html']) assert.ok(files.has(f), f);
  assert.deepEqual([...kitFiles(input)], [...files]);
  for (const [name, body] of files) {
    if (!name.endsWith('.svg')) continue;
    assert.ok(!/<text|font-family|href="http|<image|<script/.test(body), `${name} depends on nothing outside itself`);
    assert.ok(!body.includes('NaN'), name);
  }
  assert.match(files.get('social/social-card.svg')!, /Shop &amp; Co/);
  assert.equal(initials('Shop & Co'), 'SC');
  for (const color of ['#7c3aed', '#000000', '#ffffff', '#facc15', '#0e7490']) {
    const p = palette(color);
    assert.ok(contrast(p.accent, p.field) >= 4.5, `${color}: the accent is readable`);
  }
  assert.throws(() => palette('red'), /six hex digits/);
});

test('a file you edited is kept, and a repository that checks its own brand-kit gets ours beside it', async () => {
  const visuals = temp();
  const dir = kitFolder(visuals, 'Shop & Co');
  assert.equal(dir, join(visuals, 'brand-kit', 'shop-co'));
  writeKit(dir, input);
  writeFileSync(join(dir, 'logo', 'logo.svg'), '<svg/>');
  const again = writeKit(dir, { ...input, color: '#0e7490' });
  assert.deepEqual(again.kept.filter((f) => f === 'logo/logo.svg'), ['logo/logo.svg']);
  assert.equal(readFileSync(join(dir, 'logo', 'logo.svg'), 'utf8'), '<svg/>');
  assert.ok(again.written.includes('social/social-card.svg'));

  const guarded = temp();
  writeFileSync(join(guarded, 'package.json'), '{"scripts":{"brand:check":"x"}}');
  assert.equal(kitFolder(guarded, 'Shop'), join(guarded, 'products', 'shop'));

  const said: string[] = [];
  const project = temp();
  assert.equal(await assetsCommand(project, ['init', '--name', 'Acme Tools', '--visuals', 'media'], (t) => said.push(t)), 0);
  assert.ok(existsSync(join(project, 'media', 'brand-kit', 'acme-tools', 'logo', 'logo.svg')));
  assert.equal(await assetsCommand(project, ['video', '--name', 'Acme Tools', '--visuals', 'media'], (t) => said.push(t)), findBrowser() ? 2 : 1);
});

test('an ico holds its images', () => {
  const b = ico([{ size: 16, data: Buffer.from('aa') }, { size: 32, data: Buffer.from('bbb') }]);
  assert.deepEqual([b.readUInt16LE(2), b.readUInt16LE(4), b.readUInt8(6), b.readUInt32LE(6 + 8), b.length], [1, 2, 16, 2, 6 + 32 + 5]);
});

test('an installed browser renders real PNG files and a real video', { skip: !findBrowser() && 'no Chrome or Edge here' }, async () => {
  const dir = temp();
  writeKit(dir, input);
  const written = await exportImages(dir, findBrowser()!);
  const png = readFileSync(join(dir, 'social', 'social-card.png'));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  assert.ok(written.includes('favicon/favicon.ico'));
  mkdirSync(join(dir, 'video'));
  const video = await renderVideo({ ...input, points: ['One point'] }, join(dir, 'video', 'v'), findBrowser()!, { width: 320, height: 180, secondsPerScene: 1 });
  assert.ok(statSync(video.file).size > 3000, `${video.file} has content`);
});

test('every symbol draws a different, self-contained mark, and the choice is kept', async () => {
  const seen = new Set<string>();
  for (const symbol of Object.keys(SYMBOLS) as (keyof typeof SYMBOLS)[]) {
    const logo = kitFiles({ ...input, symbol }).get('logo/logo.svg')!;
    assert.ok(!/NaN|<text|undefined/.test(logo), symbol);
    seen.add(logo);
    assert.ok(!kitFiles({ ...input, symbol }).get('logo/logo-black.svg')!.includes('#fbbf24'), `${symbol}: one colour stays one colour`);
  }
  assert.equal(seen.size, Object.keys(SYMBOLS).length);
  assert.throws(() => kitFiles({ ...input, symbol: 'rocket' as never }), /symbols:/);

  const project = temp();
  const run = (...a: string[]) => assetsCommand(project, [...a, '--name', 'Acme', '--visuals', 'media'], () => undefined);
  const kit = join(project, 'media', 'brand-kit', 'acme');
  assert.equal(await run('concepts'), 0);
  assert.ok(Object.keys(SYMBOLS).every((id) => readFileSync(join(kit, 'concepts.html'), 'utf8').includes(`<h2>${id}</h2>`)));
  await run('init');
  await run('update', '--symbol', 'lanes');
  await run('update', '--color', '#7c3aed');
  assert.equal(JSON.parse(readFileSync(join(kit, 'brand.json'), 'utf8')).symbol, 'lanes');
  assert.match(readFileSync(join(kit, 'logo', 'logo.svg'), 'utf8'), /M17 34 L33 50/);
});
