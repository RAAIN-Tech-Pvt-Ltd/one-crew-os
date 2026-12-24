import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { classifyRepository, recommendPlace } from '../src/core/structure/classify.ts';
import { correct, offerStructure, structureCommand, structureFile } from '../src/core/structure/cli.ts';

const make = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'crew-structure-'));
  for (const [path, body] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), body); }
  return root;
};
const kinds = (root: string) => Object.fromEntries(classifyRepository(root).map((v) => [v.path, v.kind]));
const pkg = (o: object = {}) => JSON.stringify({ name: 'x', ...o });

const turbo = () => make({
  'package.json': pkg({ scripts: { test: 'node --test test/' } }),
  'src/index.ts': "import { x } from 'shared';\n",
  'apps/web/package.json': pkg({ scripts: { build: 'next build', start: 'next start' } }), 'apps/web/Dockerfile': 'FROM node\n', 'apps/web/index.ts': 'export {}',
  'packages/shared/package.json': pkg({ main: 'index.js' }), 'packages/shared/index.js': 'module.exports = {}',
  'test/a.test.ts': 'test()', 'test/b.test.ts': 'test()',
  'infra/docker-compose.yml': 'services: {}\n', 'infra/nginx.conf': 'server {}\n',
});

test('a Turborepo-style layout: apps ship, packages are shared, tests and infra are told apart', () => {
  const k = kinds(turbo());
  assert.equal(k['apps/web'], 'app');
  assert.equal(k['packages/shared'], 'package');
  assert.equal(k.test, 'tests');
  assert.equal(k.infra, 'infra');
});

test('everything at the root: the code is the root product, and scripts the root package.json runs are tooling', () => {
  const root = make({
    'package.json': pkg({ scripts: { release: 'node scripts/release.mjs' } }),
    'src/main.ts': 'export {}', 'src/util.ts': 'export {}',
    'scripts/release.mjs': 'console.log(1)', 'scripts/check.sh': 'echo',
    'docs/guide.md': '# g', 'docs/faq.md': '# f',
  });
  const k = kinds(root);
  assert.equal(k.src, 'source');
  assert.equal(k.scripts, 'tooling');
  assert.equal(k.docs, 'docs');
});

test('a repository that already uses studio-style naming: a project nothing imports is supporting, with its evidence', () => {
  const root = make({
    'package.json': pkg(), 'src/index.ts': 'export {}',
    'studio/brand/package.json': pkg({ scripts: { build: 'node make.mjs' } }), 'studio/brand/make.mjs': '1',
    'apps/site/package.json': pkg(), 'apps/site/fly.toml': 'app = "x"\n',
  });
  const v = classifyRepository(root);
  const brand = v.find((x) => x.path === 'studio/brand')!;
  assert.equal(brand.kind, 'supporting');
  assert.match(brand.evidence.join(' '), /nothing in the root product's code refers to it/);
  const site = v.find((x) => x.path === 'apps/site')!;
  assert.equal(site.kind, 'app');
  assert.match(site.evidence.join(' '), /fly\.toml/);
});

test('a repository with none of these conventions is described by what is in each folder, not its name', () => {
  const root = make({
    'package.json': pkg(),
    'stuff/Dockerfile': 'FROM node\n', 'stuff/compose.yaml': 'services: {}\n',
    'thing/pyproject.toml': '[project]\n', 'thing/app.py': 'print(1)', 'thing/Procfile': 'web: python app.py\n',
    'misc/notes.md': '# n',
    'empty/.gitkeep': '',
  });
  const k = kinds(root);
  assert.equal(k.stuff, 'infra');
  assert.equal(k.thing, 'app');
  assert.equal(k.misc, 'docs');
  assert.equal(k.empty, 'unknown');
  assert.equal(classifyRepository(root).find((v) => v.path === 'stuff')!.evidence.length > 0, true);
});

test('where a new project goes follows the repository\'s own habit, and nothing is created', () => {
  const root = turbo();
  assert.equal(recommendPlace(classifyRepository(root), 'app', 'admin').path, 'apps/admin');
  assert.match(recommendPlace(classifyRepository(root), 'supporting', 'film').why, /no folder here holds/);
  assert.equal(existsSync(join(root, 'apps', 'admin')), false);
  const said: string[] = [];
  assert.equal(structureCommand(['new', 'app', 'admin'], root, (t) => said.push(t)), 0);
  assert.match(said.join('\n'), /apps\/admin.*Nothing was created/);
});

test('init shows the classification and records it only after a yes; a correction is kept and a wrong one refused', async () => {
  const root = turbo();
  const said: string[] = [];
  assert.equal(await offerStructure(root, (t) => said.push(t), async () => ''), false);
  assert.equal(existsSync(structureFile(root)), false, 'no answer, nothing recorded');
  assert.match(said.join('\n'), /apps\/web\s+app\s+ships or deploys on its own[\s\S]*because/);
  assert.equal(await offerStructure(root, (t) => said.push(t), async () => 'y'), true);
  assert.equal(JSON.parse(readFileSync(structureFile(root), 'utf8')).folders.length > 0, true);
  assert.equal(structureCommand(['record'], root, () => undefined), 1, 'without --yes it only shows');
  assert.throws(() => correct(classifyRepository(root), 'nope=app'), /no folder 'nope'/);
  assert.throws(() => correct(classifyRepository(root), 'infra=banana'), /not a kind/);
  assert.equal(correct(classifyRepository(root), 'infra=tooling').find((v) => v.path === 'infra')!.kind, 'tooling');
});

