import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SOCKET_LIMIT, socketPath as build } from '../src/core/paths.ts';

// Sockets are used on Linux and macOS; where this runs on Windows the same rules are compared with one separator.
const socketPath = (...args: Parameters<typeof build>): string => build(...args).replace(/\\/g, '/');

test('a short workspace folder keeps its socket inside it', () => {
  assert.equal(socketPath('/home/a/.local/state/onecrew/workspaces/web-1234567890', {}, 1000), '/home/a/.local/state/onecrew/workspaces/web-1234567890/daemon.sock');
});

test('a deep folder gets a short socket that fits the operating system limit, stable and distinct per folder', () => {
  const deep = `/home/${'x'.repeat(80)}/.local/state/onecrew/workspaces/proj-aa303fdd44`;
  const p = socketPath(deep, {}, 1000);
  assert.ok(Buffer.byteLength(p) <= SOCKET_LIMIT, p);
  assert.match(p, /onecrew-1000[\\/][0-9a-f]{16}\.sock$/);
  assert.equal(socketPath(deep, {}, 1000), p, 'the same folder always gives the same socket');
  assert.notEqual(socketPath(`${deep}x`, {}, 1000), p);
  assert.equal(socketPath(deep, { XDG_RUNTIME_DIR: '/run/user/1000' }, 1000), `/run/user/1000/onecrew/${p.split('/').at(-1)}`);
  assert.ok(Buffer.byteLength(socketPath(deep, { XDG_RUNTIME_DIR: `/r/${'y'.repeat(120)}` }, 1000)) <= SOCKET_LIMIT, 'a long runtime folder is skipped');
});
