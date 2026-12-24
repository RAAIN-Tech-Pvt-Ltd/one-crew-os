import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { describeCurrent, recommend, saveAdvice, scaffold } from '../src/core/structure/advisor.ts';
import type { Answers } from '../src/core/structure/advisor.ts';
import { adviseCommand } from '../src/core/structure/cli.ts';

const make = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'crew-advise-'));
  for (const [p, b] of Object.entries(files)) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), b); }
  return root;
};
const ans = (o: Partial<Answers>): Answers => ({ team: 'solo', domain: 'simple', deploy: 'together', features: 'few', existing: false, ...o });

test('different answers give different, defensible patterns, each with reasons and rejected alternatives', () => {
  const solo = recommend(ans({}));
  const rich = recommend(ans({ team: 'small', domain: 'rich' }));
  const soloRich = recommend(ans({ domain: 'rich' }));
  const split = recommend(ans({ team: 'large', deploy: 'independent' }));
  assert.deepEqual([solo.pattern, rich.pattern, soloRich.pattern, split.pattern], ['monolith', 'ddd', 'clean-hexagonal', 'microservices']);
  for (const a of [solo, rich, soloRich, split]) { assert.ok(a.why && a.test && a.tradeoff); assert.ok(a.rejected.length >= 2); }
  assert.equal(recommend(ans({ features: 'many' })).pattern, 'screaming');
  assert.equal(recommend(ans({ team: 'small' })).pattern, 'modular-monolith');
});

test('an existing codebase is described from its real structure before any recommendation, and is not contradicted', () => {
  const layered = make({
    'src/domain/order.ts': 'export const o = 1;', 'src/application/place.ts': "import { o } from '../domain/order.ts';\nexport const p = o;",
    'src/infrastructure/db.ts': "import { p } from '../application/place.ts';\nexport const d = p;",
    'src/index.ts': "import { d } from './infrastructure/db.ts';\nexport default d;", 'src/util.ts': 'export const u = 1;',
  });
  const found = describeCurrent(layered);
  assert.equal(found.pattern, 'ddd');
  assert.match(found.evidence.join(' '), /domain, application, infrastructure/);
  assert.equal(found.files, 5);
  const advice = recommend(ans({ existing: true }), found);
  assert.equal(advice.pattern, 'ddd', 'answers alone say monolith, but running code is layered: keep it');
  assert.match(advice.contradiction ?? '', /would be a migration/);
  const mixed = make({ 'src/a/x.ts': 'export {}', 'src/b/y.ts': 'export {}', 'src/c/z.ts': 'export {}' });
  assert.equal(describeCurrent(mixed).pattern, 'unclear');
  assert.equal(recommend(ans({ team: 'small', existing: true }), describeCurrent(mixed)).pattern, 'modular-monolith');
});

test('the recommendation is saved as the next decision record, and nothing else is changed', () => {
  const root = make({ '.docs/adr/0000-template.md': 't', '.docs/adr/0003-x.md': 'x' });
  const advice = recommend(ans({ team: 'small' }));
  const file = saveAdvice(root, advice, ans({ team: 'small' }), '2026-12-11');
  assert.match(file, /0004-application-architecture-modular-monolith\.md$/);
  const text = readFileSync(file, 'utf8');
  assert.match(text, /Modular monolith/);
  assert.match(text, /## Alternatives rejected/);
});

test('a new project is scaffolded in the pattern\'s own structure, and an existing file is never touched', () => {
  const root = make({ 'CLAUDE.md': 'mine' });
  const r = scaffold(root, 'clean-hexagonal');
  for (const d of ['domain', 'application', 'ports', 'adapters']) assert.ok(existsSync(join(root, 'src', d, 'README.md')), d);
  assert.match(readFileSync(join(root, 'src', 'domain', 'README.md'), 'utf8'), /Imports nothing/);
  assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), 'mine');
  assert.ok(r.skipped.includes('CLAUDE.md'));
  const ddd = make({}); scaffold(ddd, 'ddd');
  assert.ok(existsSync(join(ddd, 'src', 'domain', 'example', 'README.md')) && existsSync(join(ddd, 'src', 'infrastructure', 'README.md')));
  const mm = make({}); scaffold(mm, 'modular-monolith');
  assert.match(readFileSync(join(mm, 'src', 'modules', 'example', 'README.md'), 'utf8'), /only the entry/);
});

test('the command asks what it needs, never migrates, and scaffolds only for a new project after --yes', async () => {
  const root = make({});
  const said: string[] = [];
  assert.equal(await adviseCommand(['--new'], root, (t) => said.push(t)), 2);
  assert.match(said.join('\n'), /team/);
  const flags = ['--new', '--team', 'solo', '--domain', 'simple', '--deploy', 'together', '--features', 'few'];
  assert.equal(await adviseCommand([...flags, '--scaffold'], root, (t) => said.push(t)), 1);
  assert.equal(readdirSync(root).length, 0, 'without --yes nothing is created');
  assert.equal(await adviseCommand([...flags, '--scaffold', '--yes', '--save'], root, (t) => said.push(t)), 0);
  assert.ok(existsSync(join(root, 'src', 'README.md')));
  assert.ok(readdirSync(join(root, '.docs', 'adr')).some((f) => /monolith/.test(f)));
});
