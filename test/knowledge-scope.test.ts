import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { addEmployee, importSnapshot, type OrgSnapshot } from '../src/core/company/people.ts';
import { searchCommand } from '../src/core/knowledge/cli.ts';
import { scopeFor } from '../src/core/knowledge/scope.ts';
import { workspacePaths } from '../src/core/paths.ts';

const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };

function gitRepo(root: string, remote: string | undefined, files: Record<string, string>): void {
  mkdirSync(root, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', ['-C', root, ...a], { stdio: 'ignore', env });
  g('init', '-q');
  if (remote) g('remote', 'add', 'origin', remote);
  for (const [p, t] of Object.entries(files)) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), t); }
  g('add', '-A');
  g('commit', '-q', '-m', 'first');
}

/** A workspace on acme/app with its business companion on acme/business, both naming the launch price. */
function company(o: { registry?: boolean; appRemote?: string } = {}): { root: string; home: string; biz: string } {
  const base = mkdtempSync(join(tmpdir(), 'onecrew-scope-'));
  const root = join(base, 'app');
  const biz = join(base, 'business');
  const home = join(base, 'home');
  gitRepo(root, o.appRemote ?? 'https://github.com/acme/app.git', { 'docs/launch.md': '# Launch\n\n## Checklist\n\nThe launch checklist covers the release notes and the price page.\n' });
  gitRepo(biz, 'git@github.com:acme/business.git', { 'products/app/pricing.md': '# Pricing\n\n## Launch price\n\nThe launch price is held back until the board approves the pricing memo.\n' });
  const config = workspacePaths(root, home).config;
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, JSON.stringify({ companions: { business: biz } }));
  if (o.registry !== false) {
    addEmployee(root, { id: 'dana', githubId: 101, login: 'dana', email: 'dana@acme.test', department: 'leadership', position: 'Founder', authority: 'company_owner' });
    addEmployee(root, { id: 'lee', githubId: 102, login: 'lee', email: 'lee@acme.test', department: 'engineering', position: 'Developer', authority: 'employee' });
    importSnapshot(root, snap([{ slug: 'eng', members: [101, 102], repos: [{ repo: 'acme/app', permission: 'write' }] }, { slug: 'leadership', members: [101], repos: [{ repo: 'acme/business', permission: 'read' }] }]));
  }
  return { root, home, biz };
}

const snap = (teams: OrgSnapshot['teams'], importedAt = '2026-12-18T00:00:00Z'): OrgSnapshot => ({ version: 1, org: 'acme', importedAt, logins: { dana: 101, lee: 102 }, teams });
const now = new Date('2026-12-18T12:00:00Z');
const text = (r: { lines: string[] }) => r.lines.join('\n');

test('a developer never sees a business record; the owner whose team grants the business repository does', () => {
  const { root, home } = company();
  const asLee = searchCommand(['launch', 'price', '--as', 'lee'], root, { home, now });
  assert.equal(asLee.code, 0);
  assert.match(text(asLee), /docs\/launch\.md/);
  assert.doesNotMatch(text(asLee), /pricing\.md|board approves|business/);
  assert.match(text(asLee), /searched acme\/app for lee, by team access in the org snapshot imported 2026-12-18/);

  const asDana = searchCommand(['launch', 'price', '--as', 'dana'], root, { home, now });
  assert.match(text(asDana), /business: products\/app\/pricing\.md:3  Pricing > Launch price/);
  assert.match(text(asDana), /acme\/app: docs\/launch\.md/);
  assert.match(text(asDana), /searched acme\/app and business for dana/);

  const json = JSON.parse(searchCommand(['board', 'pricing', 'memo', '--as', 'lee', '--json'], root, { home, now }).lines[0]!);
  assert.deepEqual(json.searched, ['acme/app']);
  assert.equal(json.as, 'lee');
  assert.ok(json.hits.every((h: { source: string }) => h.source === 'acme/app'));
});

test('with a registry, search needs to know who asks, and refuses a person whose teams do not grant this repository', () => {
  const { root, home } = company();
  const nobody = searchCommand(['launch'], root, { home, now });
  assert.equal(nobody.code, 1);
  assert.match(text(nobody), /needs to know who is asking\. Try: search "<question>" --as <your id>/);
  assert.match(text(searchCommand(['launch', '--as', 'sam'], root, { home, now })), /sam is not an active employee/);
  assert.match(text(searchCommand(['launch', '--as'], root, { home, now })), /--as needs the id of the person asking/);

  importSnapshot(root, snap([{ slug: 'leadership', members: [101], repos: [{ repo: 'acme/app', permission: 'read' }, { repo: 'acme/business', permission: 'read' }] }]));
  const removed = searchCommand(['launch', '--as', 'lee'], root, { home, now });
  assert.equal(removed.code, 1);
  assert.match(text(removed), /lee's teams do not grant acme\/app/);
  assert.equal(searchCommand(['launch', '--as', 'dana'], root, { home, now }).code, 0);
});

test('a revoked grant takes effect at the next search with nothing rebuilt', () => {
  const { root, home } = company();
  assert.match(text(searchCommand(['launch', 'price', '--as', 'dana'], root, { home, now })), /pricing\.md/);
  importSnapshot(root, snap([{ slug: 'eng', members: [101, 102], repos: [{ repo: 'acme/app', permission: 'write' }] }]));
  const after = text(searchCommand(['launch', 'price', '--as', 'dana'], root, { home, now }));
  assert.doesNotMatch(after, /pricing\.md|board approves/);
  assert.match(after, /searched acme\/app for dana/);
});

test('an old org snapshot is named in the results', () => {
  const { root, home } = company();
  importSnapshot(root, snap([{ slug: 'eng', members: [102], repos: [{ repo: 'acme/app', permission: 'read' }] }], '2026-11-01T00:00:00Z'));
  assert.match(text(searchCommand(['launch', '--as', 'lee'], root, { home, now })), /imported 2026-11-01, which is more than 7 days old\. Refresh it: onecrew company people import --org <org>/);
});

test('with no registry, everything on this machine is searched and the results say they were not limited', () => {
  const { root, home } = company({ registry: false });
  const r = text(searchCommand(['launch', 'price'], root, { home, now }));
  assert.match(r, /pricing\.md/);
  assert.match(r, /not limited by who asks, because this workspace has no employee registry/);
  assert.match(text(searchCommand(['launch', '--as', 'lee'], root, { home, now })), /no employee registry to check it against/);
});

test('a repository with no GitHub remote is not searched for anyone once a registry exists', () => {
  const { root, home } = company({ appRemote: undefined });
  execFileSync('git', ['-C', root, 'remote', 'remove', 'origin'], { stdio: 'ignore' });
  assert.throws(() => scopeFor(root, 'dana', { home, now }), /has no GitHub remote/);
});
