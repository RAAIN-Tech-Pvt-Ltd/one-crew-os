import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { governanceCommand } from '../src/core/standards/governance-cli.ts';

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'gov-'));
  execFileSync('git', ['init', '-q', root]);
  mkdirSync(join(root, '.onecrew'));
  writeFileSync(join(root, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'x', forbidAgentSignatures: true, protectedPaths: [{ glob: '.env', why: 'a secret file', instead: 'use .env.example' }] }, null, 2));
  mkdirSync(join(root, 'web', '.onecrew'), { recursive: true });
  writeFileSync(join(root, 'web', '.onecrew', 'standards.json'), JSON.stringify({ version: 1, boundaryTerms: ['pricing'] }, null, 2));
  const run = (sub: string, ...args: string[]) => { const out: string[] = []; const code = governanceCommand(sub, args, { out: (t) => out.push(t), json: false, cwd: root }); return { code, text: out.join('\n') }; };
  return { root, run, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('a project rule applies only to that project, and nothing is written without --apply', () => {
  const r = repo();
  try {
    const dry = r.run('add', 'protect', 'secrets/**', 'holds keys', 'use the vault', '--scope', 'web');
    assert.equal(dry.code, 0);
    assert.match(dry.text, /would change: protect web\/secrets\/\*\*/);
    assert.doesNotMatch(readFileSync(join(r.root, 'web', '.onecrew', 'standards.json'), 'utf8'), /secrets/, 'a dry run writes nothing');
    assert.equal(r.run('add', 'protect', 'secrets/**', 'holds keys', 'use the vault', '--scope', 'web', '--apply').code, 0);
    assert.match(r.run('test', 'web/secrets/key.txt').text, /protected by web\/protect:secrets\/\*\*/);
    assert.match(r.run('test', 'api/secrets/key.txt').text, /no rule protects/);
    assert.match(r.run('list', '--scope', 'web').text, /web\/protect:secrets/);
    assert.doesNotMatch(r.run('list').text, /secrets/);
    assert.equal(r.run('add', 'protect', 'secrets/**', 'x', 'y', '--scope', 'web', '--apply').text, 'nothing to change', 'adding it twice changes nothing');
  } finally { r.done(); }
});

test('loosening a rule is refused, and a file that does so is reported and fixed', () => {
  const r = repo();
  try {
    const refused = r.run('add', 'no-signatures', 'false', '--scope', 'web', '--apply');
    assert.equal(refused.code, 1);
    assert.match(refused.text, /refused/);
    writeFileSync(join(r.root, 'web', '.onecrew', 'standards.json'), JSON.stringify({ version: 1, forbidAgentSignatures: false, hooks: {}, boundaryTerms: ['a', 'a', ' '] }, null, 2));
    const v = r.run('validate');
    assert.equal(v.code, 1);
    assert.match(v.text, /web\/\.onecrew\/standards\.json:3  no-loosen/);
    assert.match(v.text, /standards\.json:4  layer-key/);
    assert.match(v.text, /boundaryTerms.*listed twice|'a' is listed twice/);
    assert.match(r.run('fix').text, /dry run/);
    assert.equal(r.run('validate').code, 1, 'a dry run fixed nothing');
    assert.equal(r.run('fix', '--apply').code, 0);
    assert.equal(r.run('validate').code, 0, r.run('validate').text);
    assert.deepEqual(JSON.parse(readFileSync(join(r.root, 'web', '.onecrew', 'standards.json'), 'utf8')), { version: 1, boundaryTerms: ['a'] });
  } finally { r.done(); }
});

test('a broken file is named with its line', () => {
  const r = repo();
  try {
    writeFileSync(join(r.root, '.onecrew', 'standards.json'), '{\n  "version": 1,\n  "protectedPaths": [ {"glob": "a", "why": "w"} ]\n}\n');
    const v = r.run('validate');
    assert.match(v.text, /\.onecrew\/standards\.json:3  protectedPaths  an entry needs instead/);
    writeFileSync(join(r.root, '.onecrew', 'standards.json'), '{\n  "version": 1,\n  oops\n}\n');
    assert.match(r.run('validate').text, /standards\.json:3  json  not valid JSON/);
  } finally { r.done(); }
});

test('governance files lists the instruction files above a scope, and pointers are never edited', () => {
  const r = repo();
  try {
    writeFileSync(join(r.root, 'CLAUDE.md'), '# Rules\n\n- Run the tests before a push\n');
    mkdirSync(join(r.root, '.claude', 'rules'), { recursive: true });
    writeFileSync(join(r.root, '.claude', 'rules', 'git-workflow.md'), '# Git workflow\n\n- One commit per fix\n');
    writeFileSync(join(r.root, 'AGENTS.md'), 'Read CLAUDE.md and .claude/rules/.\n');
    writeFileSync(join(r.root, 'web', 'CLAUDE.md'), '# Web\n');
    const all = r.run('files', '--scope', 'web').text;
    assert.match(all, /^CLAUDE\.md\s+instructions\s+2 lines\s+Rules$/m);
    assert.match(all, /^\.claude\/rules\/git-workflow\.md\s+rule file\s+2 lines\s+Git workflow$/m);
    assert.match(all, /^AGENTS\.md\s+pointer/m);
    assert.match(all, /^web\/CLAUDE\.md\s+instructions/m);
    assert.doesNotMatch(r.run('files').text, /web\/CLAUDE\.md/);
    assert.match(r.run('instruction', 'add', 'AGENTS.md', 'Never push on Fridays').text, /is a pointer/);
    assert.match(r.run('instruction', 'add', 'notes.txt', 'x').text, /not an instruction file/);
    assert.match(r.run('instruction', 'add', 'CLAUDE.md', `token ghp_${'a'.repeat(36)}`).text, /looks like a secret/);
  } finally { r.done(); }
});

test('an instruction line is added or removed only with --apply, and a new rule file gets a heading', () => {
  const r = repo();
  try {
    writeFileSync(join(r.root, 'CLAUDE.md'), '# Rules\n\n- Run the tests before a push\n');
    const dry = r.run('instruction', 'add', 'CLAUDE.md', 'Never push on Fridays');
    assert.match(dry.text, /would change: add to CLAUDE\.md: - Never push on Fridays\n\+ - Never push on Fridays\ndry run/);
    assert.doesNotMatch(readFileSync(join(r.root, 'CLAUDE.md'), 'utf8'), /Fridays/);
    assert.equal(r.run('instruction', 'add', 'CLAUDE.md', 'Never push on Fridays', '--apply').code, 0);
    assert.equal(readFileSync(join(r.root, 'CLAUDE.md'), 'utf8'), '# Rules\n\n- Run the tests before a push\n- Never push on Fridays\n');
    assert.match(r.run('instruction', 'add', 'CLAUDE.md', '- Never push on Fridays').text, /already has that line/);
    assert.equal(r.run('instruction', 'add', '.claude/rules/release-days.md', 'Release on Tuesdays', '--apply').code, 0);
    assert.equal(readFileSync(join(r.root, '.claude', 'rules', 'release-days.md'), 'utf8'), '# Release days\n\n- Release on Tuesdays\n');
    assert.equal(r.run('instruction', 'remove', 'CLAUDE.md', 'Never push on Fridays', '--apply').code, 0);
    assert.equal(readFileSync(join(r.root, 'CLAUDE.md'), 'utf8'), '# Rules\n\n- Run the tests before a push\n');
  } finally { r.done(); }
});

test('rule documents are listed with when they load, checked by validate, and named by test', () => {
  const r = repo();
  try {
    const rules = join(r.root, '.claude', 'rules');
    mkdirSync(rules, { recursive: true });
    mkdirSync(join(r.root, 'web', 'pages'), { recursive: true });
    writeFileSync(join(r.root, 'web', 'pages', 'home.ts'), '');
    const shared = '- Every page renders the same in the terminal and in the browser, checked in both before it ships.';
    writeFileSync(join(rules, 'web.md'), `---\npaths:\n  - "web/**"\n---\n\n# Web pages\n\n${shared}\n\nEnforced by: \`docs.links\`.\n`);
    writeFileSync(join(rules, 'style.md'), '# Style\n\n- Short sentences.\n\n`UNENFORCED`: review.\n');
    execFileSync('git', ['-C', r.root, 'add', '-A']);
    assert.equal(r.run('validate').code, 0, r.run('validate').text);

    const listed = r.run('list').text;
    assert.match(listed, /\.claude\/rules\/web\.md\s+loads with web\/\*\*/);
    assert.match(listed, /\.claude\/rules\/style\.md\s+always loaded/);
    const tested = r.run('test', 'web/pages/home.ts');
    assert.match(tested.text, /reading web\/pages\/home\.ts loads \.claude\/rules\/web\.md \(Web pages\)/);
    assert.equal(tested.code, 0, 'a rule document that loads protects nothing');
    assert.doesNotMatch(r.run('test', 'api/main.ts').text, /loads/);

    writeFileSync(join(rules, 'stale.md'), `---\npaths: ["src/gone/**"]\n---\n\nNo heading here.\n${shared}\ntoken ghp_${'a'.repeat(36)}\n`);
    const v = r.run('validate');
    assert.equal(v.code, 1);
    assert.match(v.text, /stale\.md:1  rule-title/);
    assert.match(v.text, /stale\.md:\d+  rule-enforcement/);
    assert.match(v.text, /stale\.md:2  rule-paths  paths: 'src\/gone\/\*\*' matches no file/);
    assert.match(v.text, /web\.md:8  rule-duplicate  repeats a line of \.claude\/rules\/stale\.md/, 'one of the two copies is named, with the other');
    assert.match(v.text, /stale\.md:7  rule-secret/);
    assert.doesNotMatch(v.text, /ghp_a/, 'the secret itself is never printed');
  } finally { r.done(); }
});
