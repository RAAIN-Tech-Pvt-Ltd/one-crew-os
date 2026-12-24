// What a person runs is told apart from what other projects use, per ecosystem; unclear stays unclear.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { projectRole } from '../src/core/project-kind.ts';

const of = (files: Record<string, string | object>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-kind-'));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return projectRole(dir).role;
};

test('node packages', () => {
  assert.equal(of({ 'package.json': { private: true, scripts: { dev: 'vite' } } }), 'app');
  assert.equal(of({ 'package.json': { bin: { x: 'x.js' }, exports: './i.js' } }), 'app');
  assert.equal(of({ 'package.json': { exports: './i.js', scripts: { build: 'tsc' } } }), 'library');
  assert.equal(of({ 'package.json': { exports: './i.js', scripts: { dev: 'storybook' } } }), 'unsure');
  assert.equal(of({ 'package.json': { private: true, scripts: { test: 'node --test' } } }), 'unsure');
});

test('other ecosystems', () => {
  assert.equal(of({ 'Cargo.toml': '[package]', 'src/lib.rs': '' }), 'library');
  assert.equal(of({ 'Cargo.toml': '[package]', 'src/lib.rs': '', 'src/main.rs': '' }), 'unsure');
  assert.equal(of({ 'pyproject.toml': '[project]' }), 'library');
  assert.equal(of({ 'pyproject.toml': '[project]\n[project.scripts]\n' }), 'app');
  assert.equal(of({ 'go.mod': 'module x', 'util.go': '' }), 'library');
  assert.equal(of({ 'go.mod': 'module x', 'cmd/x/main.go': '' }), 'app');
  assert.equal(of({ 'a.csproj': '<Project Sdk="Microsoft.NET.Sdk"/>' }), 'library');
  assert.equal(of({ 'a.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"/>' }), 'app');
  assert.equal(of({ 'pubspec.yaml': 'name: x', 'lib/main.dart': '' }), 'app');
});

test('java and kotlin builds', () => {
  assert.equal(of({ 'pom.xml': '<project><artifactId>x</artifactId></project>' }), 'library');
  assert.equal(of({ 'pom.xml': '<project><packaging>war</packaging></project>' }), 'app');
  assert.equal(of({ 'pom.xml': '<project><build><plugins><plugin><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build></project>' }), 'app');
  assert.equal(of({ 'pom.xml': '<project><packaging>pom</packaging><modules><module>a</module></modules></project>' }), 'unsure');
  assert.equal(of({ 'build.gradle.kts': 'plugins {\n  `java-library`\n}\n' }), 'library');
  assert.equal(of({ 'build.gradle.kts': 'plugins {\n  application\n}\napplication { mainClass.set("a.Main") }\n' }), 'app');
  assert.equal(of({ 'build.gradle': "plugins {\n  id 'org.springframework.boot' version '3.4.0'\n  id 'java'\n}\n" }), 'app');
  assert.equal(of({ 'build.gradle': "apply plugin: 'com.android.library'\n" }), 'library');
  assert.equal(of({ 'build.gradle.kts': 'plugins {\n  application\n  `maven-publish`\n}\n' }), 'unsure');
  assert.equal(of({ 'build.gradle': "plugins { id 'java' }\n" }), 'unsure');
});

test('php packages', () => {
  assert.equal(of({ 'composer.json': { type: 'library' } }), 'library');
  assert.equal(of({ 'composer.json': { type: 'symfony-bundle' } }), 'library');
  assert.equal(of({ 'composer.json': { type: 'project' } }), 'app');
  assert.equal(of({ 'composer.json': {}, artisan: '' }), 'app', 'a Laravel app often states no type');
  assert.equal(of({ 'composer.json': { type: 'library' }, 'public/index.php': '' }), 'app');
  assert.equal(of({ 'composer.json': { bin: ['bin/x'] } }), 'app');
  assert.equal(of({ 'composer.json': {} }), 'unsure');
});

test('ruby gems and apps', () => {
  assert.equal(of({ 'x.gemspec': 'spec.executables = spec.files.grep(%r{\\Aexe/})', Gemfile: '', 'bin/console': '' }), 'library', "bundler's template alone is no command");
  assert.equal(of({ 'x.gemspec': '', Gemfile: '', 'exe/x': '' }), 'app');
  assert.equal(of({ Gemfile: '', 'config.ru': '' }), 'app');
  assert.equal(of({ Gemfile: '', 'config/application.rb': '' }), 'app');
  assert.equal(of({ Gemfile: '' }), 'unsure');
});

test('swift packages and Xcode projects', () => {
  assert.equal(of({ 'Package.swift': 'products: [.library(name: "X", targets: ["X"])]' }), 'library');
  assert.equal(of({ 'Package.swift': 'targets: [.executableTarget(name: "x")]' }), 'app');
  assert.equal(of({ 'Package.swift': 'products: [.library(name: "X", targets: ["X"]), .executable(name: "x", targets: ["x"])]' }), 'unsure');
  assert.equal(of({ 'A.xcodeproj/project.pbxproj': 'productType = "com.apple.product-type.application";' }), 'app');
  assert.equal(of({ 'A.xcodeproj/project.pbxproj': 'productType = "com.apple.product-type.framework";' }), 'library');
});

test('c and c++ builds', () => {
  assert.equal(of({ 'CMakeLists.txt': 'add_library(core src/core.cpp)\nadd_executable(core_tests test/main.cpp)\n' }), 'library', 'a test program does not make it an app');
  assert.equal(of({ 'CMakeLists.txt': 'add_executable(server main.cpp)\n' }), 'app');
  assert.equal(of({ 'CMakeLists.txt': 'add_library(core core.cpp)\nadd_executable(tool main.cpp)\n' }), 'unsure');
  assert.equal(of({ 'meson.build': "project('x', 'cpp')\nshared_library('x', 'x.cpp')\n" }), 'library');
  assert.equal(of({ 'meson.build': "project('x', 'c')\nexecutable('x', 'main.c')\n" }), 'app');
  assert.equal(of({ 'CMakeLists.txt': 'add_subdirectory(src)\n' }), 'unsure');
});
