import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { discoverScripts, describeFile, isService, parseJsonc, pickStartScript } from '../src/core/scripts.ts';

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-scripts-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

test('package.json scripts run with the package manager its lockfile names, and pre/post hooks are hidden', () => {
  const dir = project({
    'package.json': JSON.stringify({ scripts: { dev: 'vite', build: 'tsc', prebuild: 'x', 'test:unit': 'vitest' } }),
    'pnpm-lock.yaml': '',
  });
  const s = discoverScripts(dir, { plat: 'win32', hasBash: false });
  assert.deepEqual(s.map((x) => x.name), ['dev', 'build', 'test:unit']);
  assert.equal(s[0]?.command, 'pnpm run dev');
  assert.equal(s[0]?.service, true);
  assert.equal(s[1]?.service, false);
});

test('VS Code tasks.json is read with comments, trailing commas, variables and per-OS overrides', () => {
  const dir = project({
    '.vscode/tasks.json': `{
      // build things
      "version": "2.0.0",
      "tasks": [
        { "label": "build api", "type": "shell", "command": "dotnet", "args": ["build", "\${workspaceFolder}/api"], },
        { "label": "serve", "type": "shell", "command": "npm start", "isBackground": true },
        { "label": "bundle", "type": "npm", "script": "bundle" },
        { "label": "needs input", "type": "shell", "command": "echo \${input:thing}" },
        { "label": "per os", "type": "shell", "command": "echo linux", "windows": { "command": "echo windows" }, "linux": { "command": "echo linux" }, "osx": { "command": "echo mac" } },
      ]
    }`,
  });
  const s = discoverScripts(dir, { plat: 'win32', hasBash: false });
  const byName = Object.fromEntries(s.map((x) => [x.name, x]));
  assert.match(byName['build api']?.command ?? '', /^dotnet build .*api$/);
  assert.equal(byName['serve']?.service, true);
  assert.equal(byName['bundle']?.command, 'npm run bundle');
  assert.equal(byName['needs input'], undefined, 'a task with an unresolved variable is not offered');
  assert.equal(byName['per os']?.command, 'echo windows', 'the requested platform picks the override, not the host');
});

test('parseJsonc keeps comment markers that are inside strings', () => {
  assert.deepEqual(parseJsonc('{"url": "http://x/*not a comment*/", /* c */ "a": 1, // tail\n}'), { url: 'http://x/*not a comment*/', a: 1 });
});

test('Makefile targets and justfile recipes are listed with their comments', () => {
  const dir = project({
    Makefile: '.PHONY: all\n## Build everything\nall: build\nbuild: ## compile it\n\tgo build\n%.o: %.c\n\tcc\nVAR := 1\n',
    justfile: 'set shell := ["bash", "-c"]\n# run the tests\ntest:\n  cargo test\nbuild target="debug":\n  cargo build\n',
  });
  const s = discoverScripts(dir, { plat: 'posix' });
  const make = s.filter((x) => x.source === 'make').map((x) => [x.name, x.detail]);
  assert.deepEqual(make, [['all', 'Build everything'], ['build', 'compile it']]);
  const just = s.filter((x) => x.source === 'just').map((x) => [x.name, x.command]);
  // `build` already exists as a make target, so the second source keeps its own name with a source prefix.
  assert.deepEqual(just, [['test', 'just test'], ['just:build', 'just build']]);
});

test('local script files run through the right interpreter for the platform, native types winning over .sh', () => {
  const dir = project({
    'scripts/release.ps1': '<#\n.SYNOPSIS\n    Prepares a release.\n#>\n',
    'scripts/release.sh': '#!/usr/bin/env bash\n# Prepares a release (POSIX).\n',
    'scripts/seed.mjs': '/**\n * Seeds the database.\n */\n',
    'scripts/_private.sh': '',
    'scripts/lib/helper.sh': '',
    'bin/tool.py': '# a tool\n',
  });
  const win = discoverScripts(dir, { plat: 'win32', hasBash: true });
  const byName = Object.fromEntries(win.map((x) => [x.name, x]));
  assert.match(byName['release']?.command ?? '', /^powershell\.exe .* -File "scripts\/release\.ps1"$/);
  assert.equal(byName['release']?.detail, 'Prepares a release.');
  assert.match(byName['seed']?.command ?? '', /^node "scripts\/seed\.mjs"$/);
  assert.equal(byName['seed']?.detail, 'Seeds the database.');
  assert.ok(byName['bin/tool'], 'scripts outside scripts/ are prefixed with their folder');
  assert.equal(byName['_private'], undefined);
  const posix = discoverScripts(dir, { plat: 'posix' });
  assert.match(posix.find((x) => x.name === 'release')?.command ?? '', /^bash "scripts\/release\.sh"$/);
  assert.ok(!posix.some((x) => x.from.endsWith('.ps1')));
});

test('a .sh script is not offered on Windows without bash', () => {
  const dir = project({ 'scripts/only.sh': '# x\n' });
  assert.equal(discoverScripts(dir, { plat: 'win32', hasBash: false }).length, 0);
  assert.equal(discoverScripts(dir, { plat: 'win32', hasBash: true }).length, 1);
});

test('standard commands are labeled as such and never shadow the project\'s own scripts', () => {
  const dir = project({ 'Cargo.toml': '[package]\n', 'package.json': JSON.stringify({ scripts: { 'cargo-test': 'echo mine' } }) });
  const s = discoverScripts(dir, { plat: 'posix' });
  assert.equal(s.find((x) => x.name === 'cargo-test')?.source, 'npm');
  assert.ok(s.some((x) => x.name === 'standard:cargo-test'));
  assert.ok(s.filter((x) => x.source === 'standard').every((x) => x.from === 'Cargo.toml'));
});

test('start prefers dev, then start, and ignores standard commands', () => {
  const dir = project({ 'package.json': JSON.stringify({ scripts: { start: 'node .', dev: 'vite', build: 'tsc' } }), 'Cargo.toml': '' });
  assert.equal(pickStartScript(discoverScripts(dir, { plat: 'posix' }))?.name, 'dev');
  const only = project({ 'Cargo.toml': '' });
  assert.equal(pickStartScript(discoverScripts(only, { plat: 'posix' })), null);
});

test('service detection looks at the name and the body', () => {
  assert.equal(isService('dev', ''), true);
  assert.equal(isService('serve:docs', ''), true);
  assert.equal(isService('build', 'vite build'), false);
  assert.equal(isService('docs', 'vite'), true);
  assert.equal(isService('test', 'vitest run'), false);
});

test('describeFile reads batch and shell leading comments', () => {
  const dir = project({ 'a.cmd': '@echo off\r\nrem Frees the dev ports\r\n', 'b.sh': '#!/bin/sh\n# Backs up the database\nset -e\n' });
  assert.equal(describeFile(join(dir, 'b.sh')), 'Backs up the database');
  assert.equal(describeFile(join(dir, 'a.cmd')), '');
});

// A project starts by its nature: a program or a service, never a library. Each case is the same folder shape a
// person would have, and the expected start is the command onecrew would run in that folder.
function startOf(dir: string): string | undefined {
  return pickStartScript(discoverScripts(dir, { plat: 'posix' }))?.name;
}

test('a Cargo binary starts with cargo run; a library crate does not start', () => {
  assert.equal(startOf(project({ 'Cargo.toml': '[package]\n', 'src/main.rs': 'fn main() {}' })), 'cargo-run');
  assert.equal(startOf(project({ 'Cargo.toml': '[package]\n', 'src/lib.rs': '' })), undefined);
});

test('a Go main package starts with go run; a library package does not start', () => {
  assert.equal(startOf(project({ 'go.mod': 'module x\n', 'main.go': 'package main\n\nfunc main() {}\n' })), 'go-run');
  assert.equal(startOf(project({ 'go.mod': 'module x\n', 'lib.go': 'package x\n' })), undefined);
});

test('a Flutter app with platform folders starts with flutter run; a Flutter package does not', () => {
  assert.equal(startOf(project({ 'pubspec.yaml': 'name: app\n', 'android/app/build.gradle': '' })), 'flutter-run');
  assert.equal(startOf(project({ 'pubspec.yaml': 'name: pkg\n', 'lib/pkg.dart': '' })), undefined);
});

test('a .NET executable or web project starts with dotnet run; a class library does not', () => {
  assert.equal(startOf(project({ 'App.csproj': '<Project><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup></Project>' })), 'dotnet-run');
  assert.equal(startOf(project({ 'Web.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>' })), 'dotnet-run');
  assert.equal(startOf(project({ 'Lib.csproj': '<Project Sdk="Microsoft.NET.Sdk"></Project>' })), undefined);
});

test('a folder with a Docker Compose file starts with docker compose up', () => {
  assert.equal(startOf(project({ 'compose.yaml': 'services: {}\n' })), 'compose-up');
  assert.equal(startOf(project({ 'docker-compose.yml': 'services: {}\n' })), 'compose-up');
});

test('a declared dev script beats a standard command, and a Compose file', () => {
  const dir = project({ 'package.json': JSON.stringify({ scripts: { dev: 'vite' } }), 'compose.yaml': 'services: {}\n' });
  assert.equal(startOf(dir), 'dev');
});
