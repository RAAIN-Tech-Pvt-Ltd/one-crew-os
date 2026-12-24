// The product has two first-party interfaces. An excluded surface coming back into a shipped path or the release steps fails here.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { discoverScripts } from '../src/core/scripts.ts';

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-scope-'));
  for (const [rel, text] of Object.entries(files)) { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), text); }
  return dir;
}

const root = new URL('../', import.meta.url);
const at = (p: string): string => fileURLToPath(new URL(p, root));

test('no excluded interface exists as a directory in the repository', () => {
  for (const p of ['sdk', 'sdks', 'extensions', 'extensions/vscode', 'vscode-extension', 'desktop', 'mobile', 'apps/mobile', 'apps/desktop', 'packaging/pypi', 'packaging/nuget']) {
    assert.ok(!existsSync(at(p)), `${p} is an excluded interface and must not exist (see .docs/adr/0002-two-first-party-interfaces.md)`);
  }
});

test('the package ships no editor extension contribution', () => {
  const pkg = JSON.parse(readFileSync(at('package.json'), 'utf8')) as Record<string, unknown>;
  for (const k of ['contributes', 'activationEvents', 'engines.vscode']) assert.equal(pkg[k], undefined, `package.json has ${k}`);
  assert.equal((pkg['engines'] as Record<string, unknown> | undefined)?.['vscode'], undefined);
});

test('reading other people’s editor and mobile projects still works', () => {
  const tasks = discoverScripts(project({ '.vscode/tasks.json': JSON.stringify({ version: '2.0.0', tasks: [{ label: 'lint all', type: 'shell', command: 'make lint' }] }) }), { plat: 'posix' }).map((s) => s.command);
  assert.ok(tasks.some((c) => c.includes('make lint')), `tasks.json discovery: ${JSON.stringify(tasks)}`);
  const flutter = discoverScripts(project({ 'pubspec.yaml': 'name: app' }), { plat: 'posix' }).map((s) => s.command);
  assert.ok(flutter.some((c) => c.includes('flutter test')), `a Flutter project is discovered: ${JSON.stringify(flutter)}`);
});
