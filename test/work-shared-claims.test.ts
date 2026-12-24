/** Claims taken on origin (#267): two clones of one repository, as two computers have, never start the same item. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sessionBrief, storeFor, writeHandoff } from '../src/core/work/brief.ts';
import { addItem, dropItem, freeSharedClaims, releaseItem, shareClaims, startItem } from '../src/core/work/ops.ts';
import { sharedClaims } from '../src/core/work/shared-claims.ts';

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** A server and a laptop, each with its own clone, and a work map with two items that shares its claims. */
function twoClients() {
  const base = mkdtempSync(join(tmpdir(), 'crew-claims-'));
  const origin = join(base, 'origin.git'), server = join(base, 'server'), laptop = join(base, 'laptop');
  execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', origin]);
  execFileSync('git', ['clone', '--quiet', origin, server], { stdio: 'ignore' });
  const a = storeFor(server, null), b = storeFor(laptop, null);
  addItem(a, { session: 'setup', agent: 'human' }, { title: 'first' });
  addItem(a, { session: 'setup', agent: 'human' }, { title: 'second' });
  shareClaims(a, { session: 'setup', agent: 'human' }, true);
  git(server, 'add', '-A'); git(server, 'commit', '--quiet', '-m', 'work map'); git(server, 'push', '--quiet', 'origin', 'HEAD:main');
  execFileSync('git', ['clone', '--quiet', origin, laptop], { stdio: 'ignore' });
  return { base, origin, server, laptop, a, b, ann: { session: 'ann-session', agent: 'claude-code' }, ben: { session: 'ben-session', agent: 'codex' }, end: () => rmSync(base, { recursive: true, force: true }) };
}

test('a task claimed on the server cannot be started on a second device until it is released', () => {
  const t = twoClients();
  try {
    startItem(t.a, t.ann, 'W-1');
    // Nothing was committed or pulled: the laptop's own work map still says the item is free.
    assert.equal(t.b.load().items['W-1']?.claim, undefined);
    assert.throws(() => startItem(t.b, t.ben, 'W-1'), /W-1 is held on another computer by claude-code session ann-sess/);
    assert.equal(t.b.load().items['W-1']?.status, 'todo', 'a refused start changes nothing');
    releaseItem(t.a, t.ann, 'W-1');
    assert.equal(startItem(t.b, t.ben, 'W-1').claim?.session, 'ben-session');
    assert.throws(() => startItem(t.a, t.ann, 'W-1'), /held on another computer by codex/);
  } finally { t.end(); }
});

test('two computers that run the same job name are still two holders', () => {
  const t = twoClients();
  try {
    const job = { session: 'agent:claude-w-1', agent: 'claude' };
    startItem(t.a, job, 'W-1');
    startItem(t.a, job, 'W-1'); // the same clone carries on
    assert.throws(() => startItem(t.b, job, 'W-1'), /held on another computer/);
    // The second computer releasing its own idea of the item does not free the first one's claim.
    assert.equal(sharedClaims(t.laptop)[0]?.here, false);
    assert.deepEqual(freeSharedClaims(t.b, 's'), []);
    assert.throws(() => startItem(t.b, job, 'W-1'), /held on another computer/);
  } finally { t.end(); }
});

test('what is next skips an item held elsewhere, and taking one over is by name', () => {
  const t = twoClients();
  try {
    startItem(t.a, t.ann, undefined);
    assert.equal(startItem(t.b, t.ben, undefined).id, 'W-2');
    startItem(t.b, t.ben, 'W-1', { take: true });
    assert.equal(sharedClaims(t.server).find((c) => c.id === 'W-1')?.session, 'ben-session');
    // The first holder lost it: finishing with it there must not free the new holder's claim.
    releaseItem(t.a, t.ann, 'W-1');
    assert.equal(sharedClaims(t.server).find((c) => c.id === 'W-1')?.session, 'ben-session');
  } finally { t.end(); }
});

test('dropping an item and handing off with a release free the claim', () => {
  const t = twoClients();
  try {
    startItem(t.a, t.ann, 'W-1');
    dropItem(t.a, t.ann, 'W-1', 'not needed');
    startItem(t.a, t.ann, 'W-2');
    sessionBrief(t.server, null, { session: t.ann.session });
    writeHandoff(t.server, t.a, t.ann.session, { summary: 'stopping', release: true });
    assert.deepEqual(sharedClaims(t.server), []);
  } finally { t.end(); }
});

test('with origin away nothing is started by guess, and a release is finished later', () => {
  const t = twoClients();
  try {
    startItem(t.a, t.ann, 'W-1');
    renameSync(t.origin, `${t.origin}.away`);
    assert.throws(() => startItem(t.b, t.ben, 'W-2'), /did not answer, so another computer may hold this item/);
    assert.equal(startItem(t.b, t.ben, 'W-2', { take: true }).shared, undefined, 'taken by name, and not called shared');
    releaseItem(t.a, t.ann, 'W-1');
    assert.deepEqual(freeSharedClaims(t.a, 's'), ['W-1']);
    renameSync(`${t.origin}.away`, t.origin);
    assert.deepEqual(freeSharedClaims(t.a, 's'), []);
    assert.deepEqual(sharedClaims(t.server), []);
  } finally { t.end(); }
});

test('a claim is no branch, runs no hook and is off until somebody shares claims', () => {
  const t = twoClients();
  try {
    writeFileSync(join(t.server, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    startItem(t.a, t.ann, 'W-1');
    assert.equal(git(t.server, 'ls-remote', '--heads', 'origin').trim().split('\n').length, 1);
    assert.match(git(t.server, 'ls-remote', 'origin', 'refs/onecrew/*'), /refs\/onecrew\/claims\/W-1/);
    shareClaims(t.a, t.ann, false);
    assert.equal(git(t.server, 'ls-remote', 'origin', 'refs/onecrew/*'), '');
    startItem(t.a, t.ann, 'W-2');
    assert.equal(git(t.server, 'ls-remote', 'origin', 'refs/onecrew/*'), '');
  } finally { t.end(); }
});
