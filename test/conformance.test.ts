import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { discoverScripts } from '../src/core/scripts.ts';
import { renderTemplates } from '../src/core/standards/templates.ts';
import { PACKS, defaultOptions } from '../src/core/standards/options.ts';

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-conf-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}

test('the core names no specific company, product or project', () => {
  const root = join(import.meta.dirname, '..', 'src');
  const banned = /\b(raain|one-crew|acme)\b/i;
  const hits: string[] = [];
  for (const f of walk(root).filter((p) => p.endsWith('.ts'))) {
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (banned.test(line)) hits.push(`${relative(root, f)}:${i + 1}: ${line.trim().slice(0, 90)}`);
    });
  }
  assert.deepEqual(hits, [], 'product-specific names belong in configuration and documentation, not in the engine');
});

test('generated standards contain no product-specific content for any pack', () => {
  const o = { ...defaultOptions('some-project'), packs: PACKS.map((p) => p.id), forbidAgentSignatures: true, docsImpact: true };
  const all = renderTemplates(o, [{ name: 'api', dir: 'api' }]);
  assert.ok(all.length > 30, 'the full kit renders');
  const bad = all.filter((t) => /raain|guard-backend|bundle|guard\b/i.test(t.content) && !/guard\b.*(rail|against)/i.test(t.content)).map((t) => t.path);
  assert.deepEqual(bad.filter((p) => !p.includes('session-start')), []);
});

test('discovery understands many ecosystems without any change to the project', () => {
  const cases: [string, Record<string, string>, string][] = [
    ['deno', { 'deno.json': '{ // c\n "tasks": { "dev": "deno run --watch main.ts", "test": "deno test" } }' }, 'deno task dev'],
    ['go-task', { 'Taskfile.yml': 'version: "3"\ntasks:\n  build:\n    desc: Build it\n    cmds: [go build]\n  lint:\n    cmds: [x]\n' }, 'task build'],
    ['gradle wrapper', { gradlew: '#!/bin/sh\n', 'build.gradle': '' }, 'build'],
    ['maven', { 'pom.xml': '<project/>' }, 'package'],
    ['ruby', { Gemfile: "source 'x'", '.rspec': '' }, 'rspec'],
    ['php laravel', { artisan: '<?php', 'composer.json': '{"scripts":{"test":"phpunit"}}' }, 'composer run test'],
    ['elixir', { 'mix.exs': 'defmodule X do end' }, 'mix test'],
    ['swift', { 'Package.swift': '// swift' }, 'swift test'],
    ['python', { 'pyproject.toml': '[tool.pytest.ini_options]\n', 'uv.lock': '' }, 'uv run pytest'],
    ['rust', { 'Cargo.toml': '[package]' }, 'cargo test'],
    ['go', { 'go.mod': 'module x' }, 'go test ./...'],
    ['dotnet', { 'App.csproj': '<Project/>' }, 'dotnet test'],
    ['flutter', { 'pubspec.yaml': 'name: x' }, 'flutter test'],
    ['node pnpm', { 'package.json': '{"scripts":{"test":"vitest"}}', 'pnpm-lock.yaml': '' }, 'pnpm run test'],
    ['makefile', { Makefile: 'test:\n\techo hi\n' }, 'make test'],
  ];
  for (const [name, files, expect] of cases) {
    const found = discoverScripts(project(files), { plat: 'posix' }).map((s) => s.command);
    assert.ok(found.some((c) => c.includes(expect)), `${name}: expected a command containing '${expect}', got ${JSON.stringify(found)}`);
  }
});

test('the same project is understood the same way on every operating system model', () => {
  const dir = project({ 'package.json': '{"scripts":{"build":"tsc","dev":"vite"}}', 'scripts/seed.mjs': '// Seeds data\n' });
  const win = discoverScripts(dir, { plat: 'win32', hasBash: false }).map((s) => s.name).sort();
  const posix = discoverScripts(dir, { plat: 'posix' }).map((s) => s.name).sort();
  assert.deepEqual(win, posix, 'names do not depend on the operating system');
});

test('the open engine holds no paid code, plan names or hidden paid switches', () => {
  const root = join(import.meta.dirname, '..', 'src');
  const hits: string[] = [];
  for (const f of walk(root).filter((p) => p.endsWith('.ts'))) {
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (/from\s+['"][./]*\.\.\/platform\//.test(line) || /\bsolopreneurs?\b|\bis(Paid|Pro|Premium)\b/i.test(line)) hits.push(`${relative(root, f)}:${i + 1}: ${line.trim().slice(0, 90)}`);
    });
  }
  assert.deepEqual(hits, [], 'paid behaviour lives in signed modules and on the platform; the engine only checks entitlements a module declares');
});
