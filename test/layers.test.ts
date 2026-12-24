// A monorepo answers the same from any folder: rules add up, steps run where they belong, the closest style wins,
// and grouped projects are found.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { findStandardsRoot, runChecks } from '../src/core/standards/checks.ts';
import { runHook } from '../src/core/standards/hooks.ts';
import { describeLayers, withLayers } from '../src/core/standards/layers.ts';
import { loadOptions } from '../src/core/standards/options.ts';
import { allowChecks } from '../src/core/trust.ts';
import { currentStyle, setStyle, styleCommand } from '../src/core/style.ts';
import { discoverProjects, findWorkspaceRoot } from '../src/core/workspace.ts';

function monorepo() {
  const dir = mkdtempSync(join(tmpdir(), 'crew-mono-'));
  const write = (file: string, content: unknown): void => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), typeof content === 'string' ? content : JSON.stringify(content));
  };
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  const pkg = (name: string) => ({ name, scripts: { dev: 'node a.js' } });
  write('package.json', pkg('root'));
  write('apps/web/package.json', pkg('web'));
  write('services/billing/api/package.json', pkg('api'));
  write('services/search/api/package.json', pkg('api'));
  write('apps/web/test/fixtures/sample/package.json', pkg('sample'));
  write('.onecrew/standards.json', { version: 1, project: 'mono', protectedPaths: [{ glob: '**/*.gen', why: 'generated', instead: 'regenerate it' }] });
  const mark = `node -e "require('fs').writeFileSync('ran.txt', 'x')"`;
  write('apps/web/.onecrew/standards.json', { protectedPaths: [{ glob: 'secret/**', why: 'a web secret', instead: 'ask' }], forbidAgentSignatures: true, style: 'concise', steps: { fast: [{ id: 'web-lint', command: mark }] } });
  return { dir, write, web: join(dir, 'apps', 'web'), api: join(dir, 'services', 'billing', 'api') };
}

const edit = (cwd: string, file: string) => runHook('protected-paths', JSON.stringify({ tool_name: 'Edit', cwd, tool_input: { file_path: file } }), {}, cwd);

test('the root is the same from every folder, and a project can add rules but not remove them', async () => {
  const { dir, web, api } = monorepo();
  for (const from of [dir, web, api]) assert.equal(findStandardsRoot(from), dir);
  for (const from of [dir, web]) {
    assert.equal((await edit(from, join(web, 'secret', 'k.txt'))).code, 2, 'the project rule, from either place');
    assert.equal((await edit(from, join(web, 'x.gen'))).code, 2, 'the repository rule, from either place');
    assert.equal((await edit(from, join(web, 'ok.txt'))).code, 0);
  }
  assert.equal((await edit(dir, join(api, 'secret', 'k.txt'))).code, 0, 'a project rule stays in its project');
  const own = loadOptions(dir)!;
  assert.equal(withLayers(dir, own).forbidAgentSignatures, true);
  assert.equal(own.protectedPaths.length, 1, 'the repository file is never changed by merging');
  assert.match(describeLayers(dir, web).join('\n'), /\* apps\/web: 1 protected path rule\(s\), 1 step\(s\), no agent signatures, style concise/);
});

test('a project step runs in its folder only when its files change', async () => {
  const { dir, web } = monorepo();
  allowChecks(dir, loadOptions(dir)!);
  const only = { only: ['step:apps/web:web-lint'] };
  const idle = await runChecks(dir, loadOptions(dir)!, { tier: 'fast', files: ['services/billing/api/a.js'], ...only });
  assert.deepEqual(idle.results.map((r) => r.status), ['skip']);
  const run = await runChecks(dir, loadOptions(dir)!, { tier: 'fast', files: ['apps/web/a.js'], ...only });
  assert.deepEqual(run.results.map((r) => r.status), ['pass']);
  assert.equal(readFileSync(join(web, 'ran.txt'), 'utf8'), 'x', 'it ran inside the project');
});

test('the closest style wins, and your own choice for a folder beats what its settings share', () => {
  const { dir, web, api } = monorepo();
  const home = mkdtempSync(join(tmpdir(), 'crew-mono-home-'));
  const at = (from: string) => { const c = currentStyle(from, {}, home); return [c.style.id, c.from]; };
  setStyle('learn', null, home);
  assert.deepEqual(at(dir), ['learn', 'everywhere']);
  assert.deepEqual(at(web), ['concise', 'the project settings']);
  assert.deepEqual(at(join(web, 'src')), ['concise', 'the project settings']);
  setStyle('explain', dir, home);
  assert.deepEqual(at(web), ['concise', 'the project settings'], 'a closer convention beats your repository choice');
  assert.deepEqual(at(api), ['explain', 'this repository']);
  setStyle('balanced', web, home);
  assert.deepEqual(at(web), ['balanced', 'this folder']);

  const said: string[] = [];
  assert.equal(styleCommand(['concise', '--here', '--shared'], api, (t) => said.push(t), false, {}), 0);
  assert.equal((JSON.parse(readFileSync(join(api, '.onecrew', 'standards.json'), 'utf8')) as { style: string }).style, 'concise');
  assert.equal(findStandardsRoot(api), dir, 'a project file does not make the project its own root');
  assert.equal(styleCommand(['concise', '--shared', '--everywhere'], api, (t) => said.push(t), false, {}), 2);
});

test('grouped projects are found from the root, and every folder gives the same workspace', () => {
  const { dir, web, api } = monorepo();
  const found = discoverProjects(dir, {}).map((p) => p.name).sort();
  assert.deepEqual(found, ['api', 'repo', 'search-api', 'web']);
  for (const from of [dir, web, api]) assert.equal(findWorkspaceRoot(from), dir);
});

test('a broken project settings file is an error, not rules that quietly stop', async () => {
  const { dir, write, web } = monorepo();
  write('apps/web/.onecrew/standards.json', '{ not json');
  await assert.rejects(runChecks(dir, loadOptions(dir)!, { tier: 'fast', files: ['a.js'] }), /is not valid JSON, so its rules cannot apply/);
  assert.match((await edit(dir, join(web, 'secret', 'k.txt'))).stderr ?? '', /not valid JSON/);
});
