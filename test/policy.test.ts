import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { loadPacks } from '../src/core/standards/policy.ts';
import { policyCommand } from '../src/core/standards/policy-cli.ts';
import { REPO_VERBS } from '../src/core/repo/commands.ts';

function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-policy-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  execFileSync('git', ['add', '-A'], { cwd: dir });
  return dir;
}

function run(cwd: string, sub: string, ...args: string[]): { code: number; text: string } {
  const lines: string[] = [];
  const code = policyCommand(sub, args, { cwd, json: args.includes('--json'), out: (t) => lines.push(t) });
  return { code, text: lines.join('\n') };
}

test('policy is a free built-in command with five packs', () => {
  assert.ok(REPO_VERBS.has('policy'));
  assert.deepEqual(loadPacks().map((p) => p.id), ['agent-safety', 'release-readiness', 'secrets-hygiene', 'supply-chain', 'web-app-security']);
});

test('policy: enable, violations with locations, explain and waivers', () => {
  const dir = repo({ 'README.md': 'x\n', '.gitignore': '.env\n', 'src/cfg.js': `const key = '${'AKIA'}ABCDEFGHIJKLMNOP';\n` });
  const packs = JSON.parse(run(dir, 'packs', '--json').text) as { id: string }[];
  assert.equal(packs.length, 5);
  const none = run(dir, 'check');
  assert.equal(none.code, 1);
  assert.match(none.text, /no packs enabled/);
  assert.equal(run(dir, 'enable', 'nope').code, 2);
  assert.equal(run(dir, 'enable', 'secrets-hygiene').code, 0);
  type R = { violations: { rule: string; file?: string; line?: number }[]; waived: { rule: string }[]; failing: number };
  const first = run(dir, 'check', '--json');
  assert.equal(first.code, 1);
  const r = JSON.parse(first.text) as R;
  const aws = r.violations.find((v) => v.rule === 'no-aws-keys');
  assert.deepEqual([aws?.file, aws?.line], ['src/cfg.js', 1]);
  assert.match(run(dir, 'explain', 'no-aws-keys').text, /Why: AWS access key ids/);
  assert.equal(run(dir, 'waive', 'nope/nothing', 'x').code, 2, 'a rule that does not exist cannot be waived');
  assert.equal(run(dir, 'waive', 'secrets-hygiene/no-aws-keys', 'test', 'fixture', 'only').code, 0);
  const r2 = JSON.parse(run(dir, 'check', '--json').text) as R;
  assert.ok(!r2.violations.some((v) => v.rule === 'no-aws-keys'), 'waived rules are not violations');
  assert.ok(r2.waived.some((w) => w.rule === 'no-aws-keys'), 'and are reported as waived');
  assert.equal(r2.failing, r.failing - 1);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, '.onecrew/policy/config.json'), 'utf8')), { packs: ['secrets-hygiene'], waivers: { 'secrets-hygiene/no-aws-keys': 'test fixture only' } });
});

test('policy: a broken config is an error, never an empty policy', () => {
  const dir = repo({ 'README.md': 'x\n' });
  mkdirSync(join(dir, '.onecrew/policy'), { recursive: true });
  writeFileSync(join(dir, '.onecrew/policy/config.json'), '{ not json');
  const r = run(dir, 'check', '--pack', 'secrets-hygiene');
  assert.equal(r.code, 1);
  assert.match(r.text, /not valid JSON/);
  assert.ok(existsSync(join(dir, '.onecrew/policy/config.json')), 'the broken file is left for the person to fix');
});

test('policy: outside a git repository it says so', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-policy-none-'));
  const r = run(dir, 'packs');
  assert.equal(r.code, 1);
  assert.match(r.text, /git repository/);
});
