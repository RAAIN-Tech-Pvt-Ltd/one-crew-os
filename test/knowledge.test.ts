import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build, chunk, indexFile, query, search, status, withhold, wordsOf } from '../src/core/knowledge/index.ts';
import { indexCommand, searchCommand } from '../src/core/knowledge/cli.ts';

function repo(): { root: string; home: string; write: (p: string, t: string) => void; commit: (m: string) => void } {
  const base = mkdtempSync(join(tmpdir(), 'onecrew-knowledge-'));
  const root = join(base, 'repo');
  const home = join(base, 'home');
  mkdirSync(root, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', ['-C', root, ...a], { stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  g('init', '-q');
  const write = (p: string, t: string) => { mkdirSync(join(root, p, '..'), { recursive: true }); writeFileSync(join(root, p), t); };
  const commit = (m: string) => { g('add', '-A'); g('commit', '-q', '-m', m); };
  write('.docs/adr/0001-storage.md', '# 0001: Storage\n\n## Decision\n\nEvery record is kept in SQLite because one file is easy to back up.\n\n## Alternatives\n\nPostgres needs a server.\n');
  write('src/services/discover.ts', "/** The services a project declares in its Compose file. */\nexport function discoverServices(dir: string): string[] {\n  return [dir];\n}\n\nexport const COMPOSE_FILES = ['compose.yml'];\n");
  write('docs/guide.md', '# Guide\n\n## Starting a project\n\nType start web to run the web project.\n');
  write('dist/bundle.js', 'export function discoverServices() {}\n');
  commit('first');
  return { root, home, write, commit };
}

test('prose is cut at headings with the heading trail as its title, and code at its declarations with their comments', () => {
  const prose = chunk('a.md', '# Title\n\nintro\n\n## Part one\n\nbody one\n\n```\n# not a heading\n```\n\n### Deeper\n\nbody two\n');
  assert.deepEqual(prose.map((c) => [c.line, c.title]), [[1, 'Title'], [5, 'Title > Part one'], [13, 'Title > Part one > Deeper']]);
  const code = chunk('a.ts', "import x from 'y';\n\n/** Says hi. */\nexport function hello(): void {}\n\nclass Thing {}\n\ntest('a thing works', () => {});\n");
  assert.deepEqual(code.map((c) => [c.line, c.title]), [[1, 'a.ts'], [3, 'hello'], [6, 'Thing'], [8, 'a thing works']]);
  assert.match(code[1]!.body, /Says hi/);
});

test('identifier words are split, so plain words find a camelCase or snake_case name', () => {
  assert.equal(wordsOf('discoverServices COMPOSE_FILES plain'), 'discover services compose files');
  assert.equal(query('Where are discoverServices?'), '"discoverservices" OR "discover" OR "services"');
  assert.equal(query('the and of'), '');
});

test('text that looks like a secret is replaced before it is stored', () => {
  const r = withhold('const key = "sk-abcdefghijklmnopqrstuv";\nconst ok = 1;');
  assert.equal(r.count, 1);
  assert.doesNotMatch(r.text, /sk-abc/);
  assert.match(r.text, /\[withheld\]/);
});

test('search finds the passage with its path, line, commit and date; generated output and excluded paths are never indexed', () => {
  const { root, home, write, commit } = repo();
  write('.onecrew/search.json', JSON.stringify({ exclude: ['docs/'] }));
  commit('exclude');
  const r = build(root, { home });
  assert.equal(r.files, 2, 'the ADR and the source file; dist/ and docs/ are left out');
  assert.ok(indexFile(root, home).startsWith(home), 'the index lives in the data folder');
  assert.ok(!readdirSync(root).some((f) => f.endsWith('.db')), 'nothing is written into the repository');
  const [hit] = search(root, 'why sqlite for records', { home });
  assert.equal(hit!.path, '.docs/adr/0001-storage.md');
  assert.equal(hit!.line, 3);
  assert.equal(hit!.title, '0001: Storage > Decision');
  assert.match(hit!.commit, /^[0-9a-f]{40}$/);
  assert.match(hit!.date, /^\d{4}-\d\d-\d\d/);
  assert.equal(search(root, 'discover services', { home })[0]!.path, 'src/services/discover.ts');
  assert.ok(!search(root, 'type start web to run the web project', { home }).some((h) => h.path.startsWith('docs/')), 'an excluded folder cannot be found');
  rmSync(join(root, '..'), { recursive: true, force: true });
});

test('index status names the last commit and every changed, added and deleted file; build reads only those again', () => {
  const { root, home, write } = repo();
  assert.equal(status(root, home).exists, false);
  build(root, { home });
  const clean = status(root, home);
  assert.deepEqual([clean.changed, clean.added, clean.removed], [[], [], []]);
  assert.equal(clean.commit, clean.head);
  write('src/services/discover.ts', 'export function discoverServices(): string[] { return []; }\n');
  write('src/new.ts', 'export const added = 1;\n');
  rmSync(join(root, 'docs/guide.md'));
  const s = status(root, home);
  assert.deepEqual([s.changed, s.added, s.removed], [['src/services/discover.ts'], ['src/new.ts'], ['docs/guide.md']]);
  const lines = indexCommand(['status'], root, { home }).lines.join('\n');
  assert.match(lines, new RegExp(`last indexed commit ${clean.commit!.slice(0, 7)}`));
  assert.match(lines, /changed  src\/services\/discover\.ts/);
  const again = build(root, { home });
  assert.deepEqual([again.indexed, again.removed], [2, 1]);
  assert.ok(!search(root, 'starting a project', { home }).some((h) => h.path === 'docs/guide.md'), 'a deleted file is gone from the index');
  assert.equal(search(root, 'added', { home })[0]!.commit, 'uncommitted');
  rmSync(join(root, '..'), { recursive: true, force: true });
});

test('deleting the index and building it again from git gives the same results', () => {
  const { root, home } = repo();
  build(root, { home });
  const questions = ['why sqlite', 'discover services compose', 'start web', 'postgres server'];
  const before = questions.map((q) => search(root, q, { home }));
  rmSync(indexFile(root, home));
  build(root, { home, full: true });
  assert.deepEqual(questions.map((q) => search(root, q, { home })), before);
  rmSync(join(root, '..'), { recursive: true, force: true });
});

test('the commands say what to type when a question or a limit is wrong, and print one passage per file', () => {
  const { root, home } = repo();
  assert.match(searchCommand([], root, { home }).lines[0]!, /search needs a question.*e\.g\. search/);
  assert.match(searchCommand(['x', '--limit', '0'], root, { home }).lines[0]!, /--limit 0 is not a number from 1 to 50\. Try:/);
  const r = searchCommand(['discover', 'services'], root, { home });
  assert.equal(r.code, 0);
  assert.match(r.lines[0]!, /^1\. src\/services\/discover\.ts:\d+ /);
  assert.equal(r.lines.filter((l) => /^\d+\. /.test(l)).length, new Set(r.lines.filter((l) => /^\d+\. /.test(l)).map((l) => l.split(':')[0])).size);
  const json = JSON.parse(searchCommand(['why', 'sqlite', '--json'], root, { home }).lines[0]!) as { hits: { path: string }[] };
  assert.equal(json.hits[0]!.path, '.docs/adr/0001-storage.md');
  assert.match(indexCommand(['wipe'], root, { home }).lines[0]!, /unknown index command 'wipe'.*Try: index status/);
  assert.equal(existsSync(indexFile(root, home)), true);
  rmSync(join(root, '..'), { recursive: true, force: true });
});
