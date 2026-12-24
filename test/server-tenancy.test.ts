import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, DaemonError } from '../src/core/daemon/client.ts';
import { workspacePaths } from '../src/core/paths.ts';
import { TenancyError, currentPerson, foreignOwner, ownWorkspace, ownerFile } from '../src/core/tenancy.ts';
import { registerWorkspace, registeredWorkspaceFor, workspacesOf } from '../src/core/workspace.ts';

// Two people on one server (#267). Ann is the account running the test; Ben is a second account, simulated with the
// next user id, so the files Ann creates belong to someone else as far as Ben is concerned.
const me = currentPerson();
const unix = me !== null;
const ann = me ?? { uid: 0, name: 'ann' };
const ben = { uid: ann.uid + 1, name: 'ben' };

function scratch(): { base: string; home: string; annRepo: string; benRepo: string } {
  const base = mkdtempSync(join(tmpdir(), 'onecrew-tenancy-'));
  const home = join(base, 'shared-home');
  const annRepo = join(base, 'ann-repo');
  const benRepo = join(base, 'ben-repo');
  mkdirSync(annRepo); mkdirSync(benRepo); mkdirSync(home);
  return { base, home, annRepo, benRepo };
}

test('two people cannot list or open each other\'s workspace through a shared data home', { skip: !unix }, () => {
  const s = scratch();
  try {
    registerWorkspace(s.annRepo, [], s.home, ann);
    assert.deepEqual(workspacesOf(s.home, ann), [s.annRepo]);
    assert.equal(registeredWorkspaceFor(join(s.annRepo, 'src'), s.home, ann), s.annRepo);

    // Ben sees none of Ann's workspaces and cannot find hers from inside her folder.
    assert.deepEqual(workspacesOf(s.home, ben), []);
    assert.equal(registeredWorkspaceFor(join(s.annRepo, 'src'), s.home, ben), null);
    // Nor can he register his own in a data home that belongs to Ann.
    assert.throws(() => registerWorkspace(s.benRepo, [], s.home, ben), TenancyError);
    assert.deepEqual(workspacesOf(s.home, ann), [s.annRepo]);

    // Ann's workspace folder is private and records her as its owner; Ben is refused it.
    const dir = workspacePaths(s.annRepo, s.home).dir;
    ownWorkspace(dir, ann);
    assert.equal(statSync(dir).mode & 0o077, 0);
    assert.ok(existsSync(ownerFile(dir)));
    assert.equal(foreignOwner(dir, ann), null);
    assert.match(foreignOwner(dir, ben) ?? '', /another account/);
    assert.throws(() => ownWorkspace(dir, ben), /each person keeps their own onecrew data/);
  } finally {
    rmSync(s.base, { recursive: true, force: true });
  }
});

test('a workspace folder set up by another person is refused even when the files are the caller\'s', { skip: !unix }, () => {
  const s = scratch();
  try {
    const dir = workspacePaths(s.annRepo, s.home).dir;
    mkdirSync(dir, { recursive: true });
    writeFileSync(ownerFile(dir), JSON.stringify({ uid: ben.uid, name: 'ben', since: '2026-12-18T00:00:00Z' }));
    assert.match(foreignOwner(dir, ann) ?? '', /set up by ben/);
    assert.throws(() => ownWorkspace(dir, ann), TenancyError);
  } finally {
    rmSync(s.base, { recursive: true, force: true });
  }
});

test('the command line never reads another person\'s daemon token', { skip: !unix }, async () => {
  const s = scratch();
  const before = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = s.home;
  try {
    const paths = workspacePaths(s.annRepo);
    mkdirSync(paths.dir, { recursive: true });
    writeFileSync(ownerFile(paths.dir), JSON.stringify({ uid: ben.uid, name: 'ben', since: '2026-12-18T00:00:00Z' }));
    writeFileSync(paths.daemonInfo, JSON.stringify({ token: 'bens-token', pid: 1 }));
    await assert.rejects(Client.open(s.annRepo, { autostart: false }), (e: Error) => e instanceof DaemonError && /set up by ben/.test(e.message));
  } finally {
    if (before === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = before;
    rmSync(s.base, { recursive: true, force: true });
  }
});

test('a registry entry that names no owner is shown to nobody until its person registers it', { skip: !unix }, () => {
  const s = scratch();
  try {
    writeFileSync(join(s.home, 'workspaces.json'), JSON.stringify({ workspaces: [{ root: s.annRepo, companions: [] }] }));
    assert.deepEqual(workspacesOf(s.home, ann), []);
    registerWorkspace(s.annRepo, [], s.home, ann);
    assert.deepEqual(workspacesOf(s.home, ann), [s.annRepo]);
    assert.deepEqual(workspacesOf(s.home, ben), []);
  } finally {
    rmSync(s.base, { recursive: true, force: true });
  }
});
