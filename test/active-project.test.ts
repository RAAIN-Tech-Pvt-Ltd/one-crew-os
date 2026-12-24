import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyScope, newScope, promptFor, use } from '../src/ui/scope.ts';

const status = {
  root: '/w',
  projects: [{ name: 'web', dir: '/w/apps/web' }, { name: 'api', dir: '/elsewhere/api' }],
  entries: [],
} as never;

test('after use web, logs and stop act on web without a name', () => {
  const scope = newScope();
  assert.match(use(scope, 'web', status), /acting on web/);
  assert.equal(applyScope('logs', scope, status), 'logs web');
  assert.equal(applyScope('logs 50', scope, status), 'logs web 50');
  assert.equal(applyScope('stop', scope, status), 'stop web');
  assert.equal(applyScope('restart', scope, status), 'restart web');
});

test('an explicit project name overrides the active one', () => {
  const scope = newScope();
  use(scope, 'web', status);
  assert.equal(applyScope('stop api', scope, status), 'stop api');
  assert.equal(applyScope('logs api 20', scope, status), 'logs api 20');
  assert.equal(applyScope('stop all', scope, status), 'stop all');
});

test('use .. and use - leave and return, and an unknown project is refused with the known ones', () => {
  const scope = newScope();
  use(scope, 'web', status);
  use(scope, '..', status);
  assert.equal(applyScope('stop', scope, status), 'stop', 'back on the whole workspace');
  use(scope, '-', status);
  assert.equal(scope.active, 'web');
  assert.throws(() => use(scope, 'nope', status), /unknown project 'nope'.*web, api/);
});

test('the prompt names the project and its path', () => {
  const scope = newScope();
  assert.equal(promptFor(scope, status), 'onecrew> ');
  use(scope, 'web', status);
  assert.equal(promptFor(scope, status), 'onecrew:web (apps/web)> ');
  use(scope, 'api', status);
  assert.equal(promptFor(scope, status), 'onecrew:api (/elsewhere/api)> ', 'a project outside the root shows its full path');
});
