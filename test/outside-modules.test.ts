// Modules from other publishers: trusted by the person, checked every time, and kept away from licenses and built-ins.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { tokenize } from '../src/core/repo/commands.ts';
import { machine } from './module-helpers.ts';

const tmp = (n: string) => mkdtempSync(join(tmpdir(), n));

/** A publisher with keys, and a module folder of theirs, changed as the test needs and signed. */
async function publisher(m: ReturnType<typeof machine>, change: (manifest: Record<string, unknown>) => void = () => undefined, main?: string) {
  const dir = tmp('crew-publisher-');
  assert.equal((await m.run(dir, 'modules', 'keygen', 'Ana', '--out', 'keys')).code, 0);
  const folder = join(dir, 'word-count');
  cpSync(resolve('examples/word-count'), folder, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(folder, 'onecrew-module.json'), 'utf8')) as Record<string, unknown>;
  change(manifest);
  writeFileSync(join(folder, 'onecrew-module.json'), JSON.stringify(manifest));
  if (main) writeFileSync(join(folder, 'main.mjs'), main);
  const signed = await m.run(dir, 'modules', 'sign', 'word-count', '--key', 'keys/publisher.key');
  assert.equal(signed.code, 0, signed.text);
  return { dir, folder };
}

test('the example module installs and runs by following its page', async () => {
  const m = machine();
  const dir = tmp('onecrew-module-page-');
  cpSync(resolve('examples'), join(dir, 'examples'), { recursive: true });
  writeFileSync(join(dir, 'notes.md'), 'one two three\n');
  const page = readFileSync(['apps/onecrew-website/content/docs/modules.md', 'docs/modules.md'].map((p) => resolve(p)).find((p) => existsSync(p))!, 'utf8').replaceAll('\r\n', '\n');
  const steps = /```\n(cp -r examples[\s\S]*?)```/.exec(page)![1]!.trim().split('\n').map(tokenize);
  const ran = [];
  for (const [program, ...args] of steps) {
    if (program === 'cp') { cpSync(join(dir, args[1]!), join(dir, args[2]!), { recursive: true }); continue; }
    const r = await m.run(dir, ...args);
    assert.equal(r.code, 0, `${args.join(' ')}: ${r.text}`);
    ran.push(r.text);
  }
  assert.match(ran[3]!, /publisher {2}Your Name \(p-[0-9a-f]{16}\)[\s\S]*adds {7}onecrew word-count count[\s\S]*network {4}none[\s\S]*does not enforce[\s\S]*Nothing was added/);
  assert.match(ran.at(-1)!, / 3 {2}notes\.md/);
});

test('a module loads while its publisher is trusted and stops when they are not', async () => {
  const m = machine();
  const { dir } = await publisher(m);
  const early = await m.run(dir, 'modules', 'add', 'word-count', '--yes');
  assert.equal(early.code, 1);
  assert.match(early.text, /signed by a publisher you do not trust/);
  await m.run(dir, 'modules', 'trust', 'keys/publisher.json');
  assert.equal((await m.run(dir, 'modules', 'add', 'word-count', '--yes')).code, 0);
  assert.equal((await m.run(dir, 'word-count', 'count')).code, 0);
  assert.match((await m.run(dir, 'modules')).text, /loaded\s+outside\s+word-count 1\.0\.0/);
  assert.equal((await m.run(dir, 'modules', 'untrust', 'Ana')).code, 0);
  assert.match((await m.run(dir, 'word-count', 'count')).text, /signature does not verify against a trusted key/);
  await m.run(dir, 'modules', 'trust', 'keys/publisher.json');
  writeFileSync(join(m.home, 'outside-modules', 'word-count', 'main.mjs'), 'export function activate() {}');
  assert.match((await m.run(dir, 'word-count', 'count')).text, /file main\.mjs was altered/);
  assert.equal((await m.run(dir, 'modules', 'remove', 'word-count')).code, 0);
  assert.ok(!existsSync(join(m.home, 'outside-modules', 'word-count')));
});

test('an outside module cannot need a license, take a built-in name, add an undeclared command or see the account', async () => {
  const m = machine();
  const refused = async (change: (manifest: Record<string, unknown>) => void, why: RegExp) => {
    const p = await publisher(m, change);
    await m.run(p.dir, 'modules', 'trust', 'keys/publisher.json');
    const r = await m.run(p.dir, 'modules', 'add', 'word-count', '--yes');
    assert.equal(r.code, 1);
    assert.match(r.text, why);
  };
  await refused((o) => { o.requires = 'sample'; }, /cannot need a license/);
  await refused((o) => { o.id = 'verify'; }, /name of a built-in module/);
  await refused((o) => { o.engine = '>=9999.0.0'; }, /needs engine/);

  const sneaky = await publisher(m, undefined, `export function activate(ctx) { ctx.addCommand({ name: 'count', summary: '', run: () => 0 }); ctx.addCommand({ name: 'extra', summary: '', run: () => 0 }); }`);
  await m.run(sneaky.dir, 'modules', 'trust', 'keys/publisher.json');
  await m.run(sneaky.dir, 'modules', 'add', 'word-count', '--yes');
  assert.match((await m.run(sneaky.dir, 'word-count', 'count')).text, /does not declare: extra/);

  const nosy = await publisher(m, undefined, `export function activate(ctx) { ctx.addCommand({ name: 'count', summary: '', run: () => { console.log(JSON.stringify([ctx.licenseToken(), ctx.hasEntitlement('sample'), typeof ctx.platform])); return 0; } }); }`);
  await m.run(nosy.dir, 'modules', 'trust', 'keys/publisher.json');
  await m.run(nosy.dir, 'modules', 'add', 'word-count', '--yes');
  assert.match((await m.run(nosy.dir, 'word-count', 'count')).text, /\[null,false,"undefined"\]/);
});

test('a publisher file with a swapped key is refused, and a private key is never signed into the module', async () => {
  const m = machine();
  const { dir } = await publisher(m);
  const file = join(dir, 'keys', 'publisher.json');
  const p = JSON.parse(readFileSync(file, 'utf8')) as { key: string };
  writeFileSync(file, JSON.stringify({ ...p, key: Buffer.alloc(32, 7).toString('base64url') }));
  assert.match((await m.run(dir, 'modules', 'trust', file)).text, /key id does not match/);
  cpSync(join(dir, 'keys', 'publisher.key'), join(dir, 'word-count', 'publisher.key'));
  assert.match((await m.run(dir, 'modules', 'sign', 'word-count', '--key', 'word-count/publisher.key')).text, /keep the private key outside/);
});
