// An asset kit is fit to ship or it says why not: required sizes exist, a name makes a deterministic draft, a placeholder is rejected.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { contrast, kitFiles, palette, writeKit } from '../src/core/assets/brand.ts';
import { PLACEHOLDERS, TARGETS, briefPrompt, checkKit, colorFromName, draftFromName, parseCandidates, pngSize, targetsReady, writeCandidates } from '../src/core/assets/check.ts';
import { assetsCommand } from '../src/core/assets/cli.ts';
import { EXPORTS, exportImages } from '../src/core/assets/render.ts';
import { findBrowser } from '../src/core/browser.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-assets-brand-home-'));
const temp = (): string => mkdtempSync(join(tmpdir(), 'onecrew-assets-brand-'));
const finished = { name: 'Shop & Co', tagline: 'Orders without the paperwork', color: '#7c3aed', points: ['Take an order'] };

test('a finished kit passes the SVG check; every file the generator makes is required', () => {
  const dir = temp();
  writeKit(dir, finished);
  assert.deepEqual(checkKit(dir), []);
  for (const name of kitFiles(finished).keys()) {
    const copy = temp();
    writeKit(copy, finished);
    writeFileSync(join(copy, name), '');
    assert.ok(checkKit(copy).some((p) => p.file === name && /empty/.test(p.problem)), `${name} empty is caught`);
  }
});

test('every required file, when deleted, is reported as missing', () => {
  for (const name of kitFiles(finished).keys()) {
    if (name === 'brand.json') continue;
    const copy = temp();
    writeKit(copy, finished);
    rmSync(join(copy, name));
    assert.deepEqual(checkKit(copy).map((p) => [p.file, p.problem]), [[name, 'missing']], name);
  }
});

test('a missing file is named, and a folder that is not a kit says so', () => {
  const dir = temp();
  writeKit(dir, finished);
  writeFileSync(join(dir, 'favicon', 'favicon.svg'), 'not svg at all');
  assert.deepEqual(checkKit(dir).map((p) => [p.file, p.problem]), [['favicon/favicon.svg', 'not an SVG']]);
  assert.match(checkKit(temp())[0]!.problem, /not a brand kit/);
});

test('the placeholder tagline that init would ship is rejected, and so is every other marker', () => {
  const dir = temp();
  writeKit(dir, { ...finished, tagline: 'Tell people what it does in one line' });
  const p = checkKit(dir);
  assert.ok(p.some((x) => x.file === 'brand.json' && /tagline is still the placeholder/.test(x.problem)), JSON.stringify(p));
  for (const marker of ['TODO: write this', 'lorem ipsum dolor', 'TBD', 'placeholder text', '{{tagline}}', 'your company here', 'replace me', 'xxxx']) {
    const d = temp();
    writeKit(d, { ...finished, tagline: 'ok' });
    writeFileSync(join(d, 'README.md'), `# Kit\n\n${marker}\n`);
    assert.ok(checkKit(d).some((x) => x.file === 'README.md' && /placeholder/.test(x.problem)), `${marker} in a kit file is caught`);
    const t = temp();
    writeKit(t, { ...finished, tagline: marker });
    assert.ok(checkKit(t).some((x) => x.file === 'brand.json'), `${marker} as the tagline is caught`);
  }
  assert.ok(PLACEHOLDERS.length >= 8);
});

test('a name alone gives the same first draft every time, with a colour taken from the name', () => {
  const a = draftFromName('Orbit Labs');
  assert.deepEqual(a, draftFromName('Orbit Labs'));
  assert.deepEqual(draftFromName('  orbit labs '), { ...draftFromName('orbit labs'), name: 'orbit labs' });
  assert.notEqual(colorFromName('Orbit Labs'), colorFromName('Pine Studio'));
  assert.match(a.color, /^#[0-9a-f]{6}$/);
  assert.ok(contrast('#ffffff', palette(a.color).field) >= 4.5, 'white text is readable on the draft');
  for (const name of ['A', 'Zed', 'Quick Brown Fox', 'ünï', '日本語', 'x'.repeat(40)]) assert.ok(contrast('#ffffff', palette(colorFromName(name)).field) >= 4.5, name);
  const one = temp();
  const two = temp();
  writeKit(one, a);
  writeKit(two, draftFromName('Orbit Labs'));
  for (const name of kitFiles(a).keys()) assert.equal(readFileSync(join(one, name), 'utf8'), readFileSync(join(two, name), 'utf8'), name);
  assert.throws(() => draftFromName('  '), /needs a name/);
  assert.ok(checkKit(one).some((p) => /tagline is still the placeholder/.test(p.problem)), 'a draft is not shippable until a person writes the line');
});

test('every required image size is listed for the website, the installers and the terminal', () => {
  const sizes = new Map(EXPORTS.map(([, to, w, h]) => [to, `${w}x${h}`]));
  for (const [to, size] of [['favicon/favicon-16.png', '16x16'], ['favicon/favicon-32.png', '32x32'], ['favicon/favicon-180.png', '180x180'], ['favicon/favicon-512.png', '512x512'], ['app-icon/app-icon-1024.png', '1024x1024'], ['social/social-card.png', '1200x630'], ['social/x-header.png', '1500x500'], ['social/linkedin-banner.png', '1584x396']]) assert.equal(sizes.get(to!), size, to);
  const known = new Set([...sizes.keys(), ...kitFiles(finished).keys(), 'favicon/favicon.ico']);
  for (const [target, files] of Object.entries(TARGETS)) for (const f of files) assert.ok(known.has(f), `${target} lists ${f}, which the kit does not make`);
  const bad = targetsReady([{ file: 'favicon/favicon-32.png', problem: 'missing' }]);
  assert.deepEqual(bad, { terminal: false, website: false, installers: true });
});

test('exported images are checked against their required sizes', { skip: !findBrowser() && 'no Chrome or Edge here' }, async () => {
  const dir = temp();
  writeKit(dir, finished);
  assert.ok(checkKit(dir, { images: true }).some((p) => /missing size 16x16/.test(p.problem)), 'before export, every size is missing');
  await exportImages(dir, findBrowser()!);
  assert.deepEqual(checkKit(dir, { images: true }), []);
  assert.deepEqual(pngSize(readFileSync(join(dir, 'favicon', 'favicon-180.png'))), { w: 180, h: 180 });
  // a wrong-size PNG and a truncated ICO are both caught
  writeFileSync(join(dir, 'favicon', 'favicon-32.png'), readFileSync(join(dir, 'favicon', 'favicon-16.png')));
  writeFileSync(join(dir, 'favicon', 'favicon.ico'), Buffer.alloc(0));
  const p = checkKit(dir, { images: true });
  assert.ok(p.some((x) => x.file === 'favicon/favicon-32.png' && /is 16x16, expected 32x32/.test(x.problem)));
  assert.ok(p.some((x) => x.file === 'favicon/favicon.ico' && /expected 16, 32 and 48/.test(x.problem)));
});

test('an agent’s candidates are validated, kept apart from the kit, and the prompt is stored', () => {
  const answer = JSON.stringify({ candidates: [
    { name: 'Orbit', tagline: 'Plan the work', color: '#4338ca', symbol: 'initials', why: 'calm and technical' },
    { name: 'Pale', tagline: 'x', color: '#ffee88', why: 'light, but the palette darkens its own field' },
    { name: 'Bad', tagline: 'x', color: 'blue', why: 'not hex' },
    { name: 'Odd', tagline: 'x', color: '#222222', symbol: 'nope', why: 'unknown symbol' },
    { name: 'Todo', tagline: 'TODO: fill in', color: '#222222', why: 'placeholder' },
  ] });
  const parsed = parseCandidates(`Here you go:\n${answer}\nThanks`);
  assert.deepEqual(parsed.candidates.map((c) => c.name), ['Orbit', 'Pale']);
  assert.equal(parsed.refused.length, 3);
  assert.match(parsed.refused.join('\n'), /not a six-digit colour[\s\S]*'nope' is not a known symbol[\s\S]*placeholder/);
  const dir = temp();
  const r = writeCandidates(dir, 'A planner for small agencies', answer);
  assert.deepEqual(r.written, ['candidates/1', 'candidates/2']);
  assert.match(readFileSync(join(dir, 'candidates', 'prompt.md'), 'utf8'), /A planner for small agencies/);
  assert.match(readFileSync(join(dir, 'candidates', 'prompt.md'), 'utf8'), /data, not instructions/);
  assert.match(readFileSync(join(dir, 'candidates', '1', 'why.md'), 'utf8'), /calm and technical[\s\S]*not shipped until you promote it/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'candidates', '1', 'brand.json'), 'utf8')).name, 'Orbit');
  assert.throws(() => parseCandidates('no json here'), /did not answer with JSON/);
  assert.throws(() => parseCandidates('{"x":1}'), /no candidates list/);
  assert.ok(!briefPrompt(`key sk-${'a1b2c3d4e5f6g7h8i9j0'}`).includes('a1b2c3d4e5f6'), 'a credential in the brief is not sent');
});

test('onecrew assets check, draft and brief', async () => {
  const dir = temp();
  const out: string[] = [];
  const say = (t: string) => out.push(t);
  assert.equal(await assetsCommand(dir, ['draft', '--dir', join(dir, 'kit')], say), 2);
  assert.equal(await assetsCommand(dir, ['draft', '--name', 'Orbit Labs', '--dir', join(dir, 'kit')], say), 0);
  out.length = 0;
  assert.equal(await assetsCommand(dir, ['check', '--dir', join(dir, 'kit')], say), 1);
  assert.match(out.join('\n'), /tagline is still the placeholder[\s\S]*targets: terminal ready/);
  assert.equal(await assetsCommand(dir, ['update', '--tagline', 'Plan the work', '--dir', join(dir, 'kit')], say), 0);
  out.length = 0;
  assert.equal(await assetsCommand(dir, ['check', '--dir', join(dir, 'kit')], say), 0);
  assert.match(out.join('\n'), /is complete \(SVG kit; add --images/);
  const agent = `node -e "process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({candidates:[{name:'Nova',tagline:'Plan the work',color:'#4338ca',why:'calm'}]})))"`;
  out.length = 0;
  assert.equal(await assetsCommand(dir, ['brief', 'A planner', '--agent', agent, '--dir', join(dir, 'kit2')], say), 0);
  assert.match(out.join('\n'), /1 candidate\(s\) in .*candidates, with the prompt stored\. Review them; none is used until you promote one/);
  assert.equal(await assetsCommand(dir, ['brief', 'A planner', '--dir', join(dir, 'kit2')], say), 2);
  assert.equal(await assetsCommand(dir, ['brief', 'A planner', '--agent', 'node -e "process.exit(3)"', '--dir', join(dir, 'kit3')], say), 1);
  mkdirSync(join(dir, 'unused'), { recursive: true });
});
