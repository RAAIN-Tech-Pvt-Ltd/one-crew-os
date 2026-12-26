import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-unset-home-'));
const { findWorkspaceRoot, isSetUp, registerWorkspace } = await import('../src/core/workspace.ts');

const repo = (name: string) => { const d = mkdtempSync(join(tmpdir(), `crew-${name}-`)); mkdirSync(join(d, '.git')); return d; };

test('a repository that was never set up is not set up; a registered one or one with .onecrew is', () => {
  const a = repo('a');
  assert.equal(isSetUp(a), false);
  mkdirSync(join(a, '.onecrew'));
  assert.equal(isSetUp(a), true);
  const b = repo('b');
  assert.equal(isSetUp(b), false);
  registerWorkspace(b, []);
  assert.equal(isSetUp(b), true);
});

test('two folders each resolve to their own workspace, never the one opened before', () => {
  const a = repo('a2'); const b = repo('b2');
  registerWorkspace(a, []);
  assert.equal(findWorkspaceRoot(a), a);
  assert.equal(findWorkspaceRoot(b), b);
  assert.equal(isSetUp(b), false);
});

test('a sibling repository registered as its own workspace is not shown as the workspace that lists it as a companion', () => {
  const a = repo('owner'); const b = repo('website');
  registerWorkspace(a, [b]);
  assert.equal(findWorkspaceRoot(b), a, 'a companion that was never set up belongs to its workspace');
  registerWorkspace(b, []);
  assert.equal(findWorkspaceRoot(b), b);
  assert.equal(findWorkspaceRoot(join(a)), a);
});

test('a companion repository with its own .onecrew setup is its own workspace', () => {
  const a = repo('owner2'); const b = repo('site2');
  registerWorkspace(a, [b]);
  mkdirSync(join(b, '.onecrew'));
  mkdirSync(join(b, 'src'));
  assert.equal(findWorkspaceRoot(join(b, 'src')), b);
});

test('starting in a repository that was never set up and has nothing to run says so and stops', () => {
  const a = repo('bare');
  const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'bin', 'onecrew.js'), 'console'], { cwd: a, encoding: 'utf8', input: '', env: { ...process.env, ONECREW_WORKSPACE: '' } });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /is not set up for OneCrew OS yet/);
  assert.match(r.stderr, /nothing to run here/);
});
