// `onecrew look`: a first result on a repository nobody has set up. It names what is there and what to do next, and it
// changes nothing, starts nothing and reaches no network.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { request as http } from 'node:http';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { look, lookCommand } from '../src/core/look.ts';
import { isService } from '../src/core/scripts.ts';

const cli = join(import.meta.dirname, '..', 'bin', 'onecrew.js');

/** Two projects and no onecrew file. Every script would leave a file behind if it were ever run. */
function repository(): string {
  const root = mkdtempSync(join(tmpdir(), 'look-'));
  const mark = (name: string) => `node -e "require('fs').writeFileSync('../${name}-ran','')"`;
  mkdirSync(join(root, 'web'));
  mkdirSync(join(root, 'api'));
  writeFileSync(join(root, 'web', 'package.json'), JSON.stringify({ name: 'web', scripts: { dev: mark('dev'), test: mark('test'), 'web:build': mark('build') } }));
  writeFileSync(join(root, 'api', 'package.json'), JSON.stringify({ name: 'api', scripts: { start: mark('start') } }));
  writeFileSync(join(root, 'api', 'index.js'), '// eslint-disable-next-line no-console\nconsole.log(process.env.STRIPE_KEY);\n');
  writeFileSync(join(root, 'api', '.env'), 'STRIPE_KEY=x\n');
  writeFileSync(join(root, 'api', '.env.example'), 'PORT=\n');
  writeFileSync(join(root, 'CLAUDE.md'), '# Rules\n');
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: root, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('add', '-Af');
  git('commit', '-qm', 'feat: first');
  return root;
}

const tree = (dir: string): string[] => readdirSync(dir, { withFileTypes: true, recursive: true }).map((e) => join(e.parentPath, e.name)).sort().map((p) => `${p} ${statSync(p).isFile() ? readFileSync(p, 'base64') : ''}`);

/** A PATH holding stand-ins for these programs and nothing else. */
function pathWith(...programs: string[]): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), 'look-bin-'));
  for (const p of programs) writeFileSync(join(dir, process.platform === 'win32' ? `${p}.cmd` : p), '');
  return { PATH: dir };
}

test('it names both projects, how each starts, their tests and what to do next', () => {
  const l = look(repository(), pathWith('claude', 'codex'));
  assert.equal(l.branch, 'main');
  assert.deepEqual(l.projects.map((p) => [p.name, p.start, p.tests.map((t) => t.command)]).sort(), [['api', 'npm run start', []], ['web', 'npm run dev', ['npm run test']]]);
  assert.match(l.standsOut[0]!.what, /environment file is committed: api\/\.env/, 'the most serious first');
  assert.ok(l.standsOut.some((s) => /no tests found in api/.test(s.what)));
  assert.ok(l.standsOut.some((s) => /^1 variable is read and not documented/.test(s.what)), JSON.stringify(l.standsOut));
  assert.deepEqual(l.agents.map((a) => [a.name, a.reads, a.present]).sort(), [['Claude Code', 'CLAUDE.md', true], ['OpenAI Codex', 'AGENTS.md', false]]);
  assert.equal(l.next.length, 3);
  assert.match(l.next[0]!.command, /^onecrew start (api|web)$/);
  assert.equal(l.next[2]!.command, 'onecrew setup');
});

test('Claude Code reads AGENTS.md where there is no CLAUDE.md, and look says so', () => {
  const root = repository();
  renameSync(join(root, 'CLAUDE.md'), join(root, 'AGENTS.md'));
  assert.deepEqual(look(root, pathWith('claude')).agents.map((a) => [a.reads, a.present]), [['AGENTS.md', true]]);
});

test('it leaves the repository as it was, runs none of its scripts and keeps no record of its own', () => {
  const root = repository();
  const home = join(mkdtempSync(join(tmpdir(), 'look-home-')), 'onecrew');
  const before = tree(root);
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'look', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ONECREW_HOME: home, NO_COLOR: '1' } });
  const shown = run();
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /What it runs[\s\S]*web +npm run dev +tests: npm run test[\s\S]*Next[\s\S]*Nothing was written/);
  const json = JSON.parse(run('--json').stdout) as ReturnType<typeof look>;
  assert.equal(json.projects.length, 2);
  assert.deepEqual(tree(root), before);
  assert.equal(existsSync(home), false, 'no data folder is made');

  const page = join(mkdtempSync(join(tmpdir(), 'look-page-')), 'look.html');
  assert.equal(run('--html', page).status, 0);
  const html = readFileSync(page, 'utf8');
  assert.match(html, /npm run dev/);
  assert.doesNotMatch(html, /<script|https?:\/\/|OneCrew OS|RAAIN/, 'it stands alone and carries no branding');
  assert.deepEqual(tree(root), before);
});

test('it works with no network', (t) => {
  const refuse = () => { throw new Error('the network was used'); };
  t.mock.method(globalThis, 'fetch', refuse);
  t.mock.method(Socket.prototype, 'connect', refuse);
  assert.throws(() => http('http://127.0.0.1:9').end(), /the network was used/, 'the stand-in is in place');
  const said: string[] = [];
  assert.equal(lookCommand([], repository(), (x) => said.push(x)), 0);
  assert.match(said.join('\n'), /npm run dev/);
});

test('a folder that is not a repository says so, and a missing one is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'look-plain-'));
  const l = look(dir, {});
  assert.deepEqual(l.projects, []);
  assert.match(l.notes[0]!, /not a git repository/);
  assert.equal(lookCommand(['nowhere'], dir, () => undefined), 2);
  assert.equal(lookCommand(['--html'], dir, () => undefined), 2);
});

test('a script that ends is not taken for one that keeps running', () => {
  assert.equal(isService('web:build', 'vite build'), false);
  assert.equal(isService('site', 'vite build --config vite.config.ts'), false);
  assert.equal(isService('web:serve', 'node serve.js'), true);
  assert.equal(isService('app:build', 'webpack --watch'), true);
});
