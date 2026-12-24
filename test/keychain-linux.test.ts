// The Linux secret store for real (issue 220): a message bus and a gnome-keyring of this test's own, in a home of its own,
// so the person's keyring is never touched. It runs where those programs are installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const has = (cmd: string): boolean => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;
const missing = process.platform !== 'linux' ? 'Linux only' : ['dbus-run-session', 'gnome-keyring-daemon', 'secret-tool'].filter((c) => !has(c)).map((c) => `${c} is not installed`).join(', ') || false;

const STEPS = `
import { KeychainSecrets } from ${JSON.stringify(new URL('../src/core/storage/keychain.ts', import.meta.url).href)};
import { execFileSync } from 'node:child_process';
const s = new KeychainSecrets(), long = Array.from({ length: 700 }, (_, i) => 'é"\\\\ ' + i).join('|');
const out = [];
out.push(s.get('t') ?? 'nothing');
s.set('t', 'one'); s.set('t', 'two words'); out.push(s.get('t'));
s.set('long', long); out.push(s.get('long') === long);
s.set('long', 'short'); out.push(s.get('long'), s.get('long.part1') ?? 'nothing');
out.push(execFileSync('secret-tool', ['search', '--all', 'service', 'onecrew'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).includes('label = OneCrew OS: t'));
s.delete('t'); out.push(s.get('t') ?? 'nothing');
console.log(JSON.stringify(out));
`;

test('a real Secret Service keeps, replaces, splits and deletes a secret', { skip: missing }, () => {
  const home = mkdtempSync(join(tmpdir(), 'oc-keyring-'));
  try {
    const out = execFileSync('dbus-run-session', ['--', 'sh', '-c', 'printf test | gnome-keyring-daemon --unlock --components=secrets >/dev/null && "$0" --input-type=module -e "$1"', process.execPath, STEPS],
      { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: home, XDG_DATA_HOME: join(home, 'data'), XDG_RUNTIME_DIR: home, XDG_CACHE_HOME: join(home, 'cache') } });
    assert.deepEqual(JSON.parse(out.trim().split('\n').at(-1)!), ['nothing', 'two words', true, 'short', 'nothing', true, 'nothing']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
