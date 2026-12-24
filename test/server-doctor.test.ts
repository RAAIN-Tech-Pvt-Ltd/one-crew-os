import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { workspacePaths } from '../src/core/paths.ts';
import { githubLogin, personReport, secretFiles, serverAccounts, serverDoctorCommand } from '../src/core/server-doctor.ts';

// Two people on one server (#267): Ann has signed in to gh and Claude Code and has a workspace; Ben has signed in to
// Codex only, has no gh login, and his data root is open to others. Each home is a folder in a scratch directory, and
// who owns what is stood in for, so the test does not need two real accounts.
const TOKEN = ['gho', 'NeverReadIntoTheReport0000000000000'].join('_');

function fixture(): { base: string; ann: { name: string; uid: number; home: string }; ben: { name: string; uid: number; home: string }; stat: (p: string) => { uid: number; mode: number } | null } {
  const base = mkdtempSync(join(tmpdir(), 'onecrew-doctor-'));
  const ann = { name: 'ann', uid: 1001, home: join(base, 'ann') };
  const ben = { name: 'ben', uid: 1002, home: join(base, 'ben') };
  for (const p of [ann, ben]) mkdirSync(join(p.home, '.local', 'state', 'onecrew'), { recursive: true });
  mkdirSync(join(ann.home, '.config', 'gh'), { recursive: true });
  writeFileSync(join(ann.home, '.config', 'gh', 'hosts.yml'), `github.com:\n    users:\n        ann-gh:\n            oauth_token: ${TOKEN}\n    git_protocol: https\n    oauth_token: ${TOKEN}\n    user: ann-gh\n`);
  mkdirSync(join(ann.home, '.claude'), { recursive: true });
  writeFileSync(join(ann.home, '.claude', '.credentials.json'), '{}');
  mkdirSync(join(ben.home, '.codex'), { recursive: true });
  writeFileSync(join(ben.home, '.codex', 'auth.json'), '{}');
  mkdirSync(join(base, 'ann-repo'));
  // Written as Ann's onecrew would write it: the real registry refuses a home this test's account owns for someone else.
  writeFileSync(join(ann.home, '.local', 'state', 'onecrew', 'workspaces.json'), JSON.stringify({ workspaces: [{ root: join(base, 'ann-repo'), companions: [], owner: ann.uid }] }));
  const stat = (p: string): { uid: number; mode: number } | null =>
    p.startsWith(ann.home) ? { uid: ann.uid, mode: 0o40700 } : p.startsWith(ben.home) ? { uid: ben.uid, mode: 0o40755 } : null;
  return { base, ann, ben, stat };
}

test('doctor names each person\'s GitHub login, signed-in agents and data root', () => {
  const f = fixture();
  try {
    const out: string[] = [];
    const code = serverDoctorCommand([], { out: (t) => out.push(t) }, { accounts: [f.ann, f.ben], stat: f.stat });
    const text = out.join('\n');
    assert.equal(code, 1, 'something needs fixing');
    assert.match(text, /^ann \(user id 1001\)/m);
    assert.match(text, /ann[\s\S]*data root {3}.*ann[\\/]\.local[\\/]state[\\/]onecrew: private/);
    assert.match(text, /GitHub {6}signed in as ann-gh/);
    assert.match(text, /agents {6}claude signed in/);
    assert.match(text, /workspaces {2}1/);
    assert.match(text, /^ben \(user id 1002\)/m);
    assert.match(text, /ben[\\/]\.local[\\/]state[\\/]onecrew: open to others/);
    assert.match(text, /agents {6}codex signed in/);
    assert.match(text, /ben is not signed in to GitHub with gh/);
    assert.match(text, /ben's data root .* can be read by other accounts: chmod 700/);
    assert.doesNotMatch(text, /ann is not signed in|ann's data root/, 'Ann has nothing to fix');
    assert.ok(!text.includes(TOKEN), 'the token beside the login is never read into the report');
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test('a data root that belongs to another account is named as the problem it is', () => {
  const f = fixture();
  try {
    const shared = join(f.ann.home, '.local', 'state', 'onecrew');
    const r = personReport({ ...f.ben, env: { ONECREW_HOME: shared } }, { stat: f.stat });
    assert.equal(r.dataRootState, 'owned by another account');
    assert.match(r.problems.join('\n'), /belongs to another account: unset ONECREW_HOME/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test('the port range shows when the server sets one, and a token in the environment is called out', () => {
  const f = fixture();
  try {
    const r = personReport({ ...f.ben, env: { ONECREW_PORT_RANGE: 'auto', GH_TOKEN: TOKEN } }, { stat: f.stat });
    assert.match(r.ports ?? '', /^\d+-\d+$/);
    assert.equal(r.githubVia, 'token in the environment');
    assert.match(r.problems.join('\n'), /comes from GH_TOKEN, not their own gh sign-in/);
    assert.ok(!JSON.stringify(r).includes(TOKEN));
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test('the GitHub login is read from gh\'s user line only, and --all finds accounts with a onecrew data home', () => {
  const f = fixture();
  try {
    assert.equal(githubLogin(f.ann.home), 'ann-gh');
    assert.equal(githubLogin(f.ben.home), null);
    const passwd = join(f.base, 'passwd');
    writeFileSync(passwd, [
      `root:x:0:0:root:/root:/bin/bash`,
      `ann:x:1001:1001::${f.ann.home}:/bin/bash`,
      `ben:x:1002:1002::${f.ben.home}:/bin/bash`,
      `svc:x:1003:1003::${join(f.base, 'svc')}:/usr/sbin/nologin`,
      `cara:x:1004:1004::${join(f.base, 'cara')}:/bin/bash`,
    ].join('\n'));
    // /etc/passwd separates fields with ':', which a Windows path holds; the file exists on Unix only.
    if (process.platform !== 'win32') assert.deepEqual(serverAccounts(passwd).map((a) => a.name), ['ann', 'ben'], 'system accounts, service accounts and people without onecrew are left out');
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test('an unknown option is a usage error', () => {
  const out: string[] = [];
  assert.equal(serverDoctorCommand(['--everyone'], { out: (t) => out.push(t) }), 2);
  assert.match(out.join('\n'), /unknown option --everyone/);
});

test('each secret file onecrew writes is checked for being private, without reading it', () => {
  const f = fixture();
  try {
    const root = join(f.ann.home, '.local', 'state', 'onecrew');
    const SECRET = ['device', 'secret', 'never', 'read'].join('-');
    for (const [dir, file] of [['license', 'license.json'], ['hub', 'push-keys.json'], ['hub/remote', 'office.session'], ['workspaces/abc', 'daemon.json']] as const) {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, file), SECRET);
    }
    writeFileSync(join(root, 'hub', 'remote', 'notes.txt'), SECRET);
    assert.deepEqual(secretFiles(root).map((x) => x.what), ['licence device secret', 'hub sign-in session', 'hub phone push keys', 'daemon token']);

    const pushKeys = join(root, 'hub', 'push-keys.json');
    const stat = (p: string): { uid: number; mode: number } | null => (p === pushKeys ? { uid: f.ann.uid, mode: 0o100644 } : f.stat(p));
    const r = personReport(f.ann, { stat, shared: null });
    assert.deepEqual(r.secrets.filter((x) => !x.private).map((x) => x.file), [pushKeys]);
    assert.deepEqual(r.problems, [`ann's hub phone push keys ${pushKeys} can be read by other accounts: chmod 600 ${pushKeys}`]);

    const out: string[] = [];
    serverDoctorCommand([], { out: (t) => out.push(t) }, { accounts: [f.ann], stat, shared: null });
    const text = out.join('\n');
    assert.match(text, /secrets {5}4 files, 1 readable by others/);
    assert.ok(!text.includes(SECRET), 'the doctor never reads what a secret file holds');

    const owner = (p: string): { uid: number; mode: number } | null => (p === pushKeys ? { uid: f.ben.uid, mode: 0o100600 } : f.stat(p));
    assert.equal(personReport(f.ann, { stat: owner, shared: null }).secrets.find((x) => x.file === pushKeys)?.private, false, 'a file another account owns is not private to Ann');
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test('a person with no secret files is told so', () => {
  const f = fixture();
  try {
    const out: string[] = [];
    serverDoctorCommand([], { out: (t) => out.push(t) }, { accounts: [f.ann], stat: f.stat, shared: null });
    assert.match(out.join('\n'), /secrets {5}none written by onecrew/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test('on a shared server, doctor names who can read the business repository and calls out one every account can read', () => {
  const f = fixture();
  try {
    const repo = join(f.base, 'ann-repo');
    const biz = join(f.base, 'business');
    mkdirSync(biz);
    // Ann's workspace names the business repository beside it, as setup records it.
    const dataRoot = join(f.ann.home, '.local', 'state', 'onecrew');
    const paths = workspacePaths(repo, dataRoot);
    mkdirSync(paths.dir, { recursive: true });
    writeFileSync(paths.config, JSON.stringify({ companions: { business: biz } }));
    const people = [{ ...f.ann, gid: 1001 }, { ...f.ben, gid: 1002 }, { name: 'carol', uid: 1003, home: join(f.base, 'carol'), gid: 1003 }];
    const groups = [{ name: 'onecrew-business', gid: 2000, members: ['carol'] }, { name: 'ann', gid: 1001, members: [] }];
    const statWith = (mode: number) => (p: string): { uid: number; mode: number; gid?: number } | null => (p === biz ? { uid: f.ann.uid, mode, gid: 2000 } : f.stat(p));

    const closed = personReport(f.ann, { stat: statWith(0o42770), shared: null, people, groups });
    assert.deepEqual(closed.business, [{ folder: biz, group: 'onecrew-business', readers: ['ann', 'carol'], everyone: false }]);
    assert.deepEqual(closed.problems, []);
    const out: string[] = [];
    serverDoctorCommand([], { out: (t) => out.push(t) }, { accounts: [f.ann], stat: statWith(0o42770), shared: null, people, groups });
    assert.match(out.join('\n'), /business {4}.*business: readable by ann, carol \(group onecrew-business\)/);

    const noGroup = personReport(f.ann, { stat: statWith(0o40700), shared: null, people, groups });
    assert.deepEqual(noGroup.business[0]?.readers, ['ann'], 'a group that may not read adds no readers');

    const open = personReport(f.ann, { stat: statWith(0o40755), shared: null, people, groups });
    assert.equal(open.business[0]?.everyone, true);
    assert.match(open.problems.join('\n'), /business repository .*business can be read by every account: .*chgrp -R onecrew-business .*chmod -R o-rwx/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});
