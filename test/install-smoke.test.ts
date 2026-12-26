// The install smoke test (scripts/test/install-smoke.mjs) against a fake artifact: each step is reported, and a
// command that fails, or a version that is not the release, is named. The real artifact runs it by hand or in CI.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { platform, smoke } from '../scripts/test/install-smoke.mjs';
import { INSTALL, installLine, packageCount } from '../src/core/product-packages.ts';
import { loadShellDeps, release as closeTerminal } from '../src/core/shell/pty.ts';

const posix = process.platform === 'linux' || process.platform === 'darwin';

/** A release folder holding one fake artifact whose launcher knows setup, help and doctor; doctor exits `doctorCode`. */
function release(version: string, prints = version, doctorCode = 0): { from: string; cleanup: () => void } {
  const work = mkdtempSync(join(tmpdir(), 'crew-smoke-'));
  const from = join(work, 'release');
  const top = `onecrewos-cli-${version}-${platform()}`;
  const stage = join(work, 'stage', top);
  mkdirSync(join(stage, 'bin'), { recursive: true });
  mkdirSync(from);
  writeFileSync(join(stage, 'bin', 'onecrew'), `#!/bin/sh
case "$1" in
  --version) echo "${prints}" ;;
  setup) echo "Saved." ;;
  doctor) exit ${doctorCode} ;;
  *) echo "ok $*" ;;
esac
`, { mode: 0o755 });
  execFileSync('tar', ['-czf', join(from, `${top}.tar.gz`), '-C', join(work, 'stage'), top]);
  const sum = execFileSync('sha256sum', [join(from, `${top}.tar.gz`)], { encoding: 'utf8' }).split(' ')[0];
  writeFileSync(join(from, 'SHA256SUMS'), `${sum}  ${top}.tar.gz\n`);
  return { from, cleanup: () => rmSync(work, { recursive: true, force: true }) };
}

test('install smoke installs with no Node on PATH, sets up a project, runs each command and uninstalls', { skip: !posix }, () => {
  const r = release('0.1.0');
  try {
    const rows = smoke({ from: r.from, version: '0.1.0', commands: [['help'], ['doctor']] });
    assert.deepEqual(rows.map((x) => [x.name, x.ok]), [
      ['node is not on PATH', true], ['install the artifact', true], ['onecrew --version', true], ['onecrew setup --yes', true],
      ['onecrew help', true], ['onecrew doctor', true], ['uninstall', true], ['the command is gone after uninstall', true],
    ]);
  } finally { r.cleanup(); }
});

test('install smoke names a command that fails and a version that is not the release', { skip: !posix }, () => {
  const r = release('0.1.0', '0.0.9', 3);
  try {
    const rows = smoke({ from: r.from, version: '0.1.0', commands: [['help'], ['doctor']] });
    const failed = rows.filter((x) => !x.ok);
    assert.deepEqual(failed.map((x) => [x.name, x.problem]), [['onecrew --version', 'did not print /^0\\.1\\.0$/m'], ['onecrew doctor', 'exited 3']]);
    assert.ok(rows.find((x) => x.name === 'uninstall')!.ok, 'a failing command does not stop the uninstall');
  } finally { r.cleanup(); }
});

test('install smoke stops after a failed install, and leaves no folder behind', { skip: !posix }, () => {
  const r = release('0.1.0');
  try {
    writeFileSync(join(r.from, 'SHA256SUMS'), `${'0'.repeat(64)}  onecrewos-cli-0.1.0-${platform()}.tar.gz\n`);
    const smokes = () => readdirSync(tmpdir()).filter((n) => n.startsWith('onecrew-smoke-')).length;
    const before = smokes();
    const rows = smoke({ from: r.from, version: '0.1.0' });
    assert.deepEqual(rows.map((x) => [x.name, x.ok]), [['node is not on PATH', true], ['install the artifact', false]]);
    assert.equal(smokes(), before, 'the temporary folder was removed');
  } finally { r.cleanup(); }
});

test('a copy with no package installed sets up a project and starts status, the deck and the web app', { timeout: 120_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'crew-bare-'));
  const root = join(import.meta.dirname, '..');
  const product = join(work, 'product');
  for (const part of ['bin', 'src', 'package.json', 'package-lock.json', 'brand.json', 'brand-icon.png']) cpSync(join(root, part), join(product, part), { recursive: true, filter: (p) => !p.includes('node_modules') });
  // The release carries the web app built; a stand-in page is enough to see that it is served from the clone.
  mkdirSync(join(product, 'web-app'));
  writeFileSync(join(product, 'web-app', 'index.html'), '<!doctype html><html lang="en"><body>the web app</body></html>');
  assert.equal(existsSync(join(product, 'node_modules')), false);

  const project = join(work, 'project');
  mkdirSync(project);
  execFileSync('git', ['init', '-q'], { cwd: project });
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'shop', scripts: { dev: 'node -e "setInterval(()=>{},1000)"' } }));
  const env = { ...process.env, ONECREW_HOME: join(work, 'home'), NODE_PATH: '' };
  const cli = join(product, 'bin', 'onecrew.js');
  const run = (...args: string[]) => { const r = spawnSync(process.execPath, [cli, ...args], { cwd: project, env, encoding: 'utf8', timeout: 60_000 }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };
  try {
    const set = run('setup', '--yes');
    assert.equal(set.code, 0, set.out);
    const status = run('status', '--json');
    assert.equal(status.code, 0, status.out);
    assert.match(status.out, /shop|project/);
    const web = run('ui', 'start');
    const url = /https?:\/\/127\.0\.0\.1:\d+\S*/.exec(web.out)?.[0];
    assert.ok(url, web.out);
    const signedIn = await fetch(url, { redirect: 'manual' });
    const page = await fetch(new URL('/app/', url), { headers: { cookie: (signedIn.headers.get('set-cookie') ?? '').split(';')[0]! } });
    assert.match(await page.text(), /the web app/);

    // The deck needs a terminal. This repository's own copy of the terminal package gives it one, where installed.
    const deps = await loadShellDeps();
    if (typeof deps !== 'string') {
      const seen = await new Promise<string>((done) => {
        const pty = deps.spawn(process.execPath, [cli, 'deck'], { name: 'xterm-256color', cols: 120, rows: 40, cwd: project, env });
        let text = '';
        const end = () => { clearTimeout(limit); closeTerminal(pty, false); done(text); };
        const limit = setTimeout(end, 20_000);
        pty.onData((d) => { text += d; if (text.includes('Projects')) end(); });
        pty.onExit(() => { clearTimeout(limit); done(text); });
      });
      assert.match(seen, /Projects/);
      assert.doesNotMatch(seen, /ERR_MODULE_NOT_FOUND/);
    }
  } finally {
    run('ui', 'stop');
    run('down');
    run('daemon', 'stop');
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('an install says how many packages it adds and why, and counts no development package', () => {
  const product = mkdtempSync(join(tmpdir(), 'crew-count-'));
  assert.equal(packageCount(product), 0);
  writeFileSync(join(product, 'package-lock.json'), JSON.stringify({ packages: { '': {}, 'node_modules/a': { optional: true }, 'node_modules/b': { dev: true } } }));
  assert.equal(packageCount(product), 1);
  assert.match(installLine(product), /^installing 1 package, for the shell tab/);
  assert.match(INSTALL, /--omit=dev/);
});
