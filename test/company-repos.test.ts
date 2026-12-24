import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { reposCommand } from '../src/core/company/repos-cli.ts';
import { discover, guessRole, inventory, links, reposOf, type RepoInfo, type RepoSource } from '../src/core/company/repos.ts';

const fixture = (repos: RepoInfo[]): RepoSource => ({ list: () => repos });
const R = (id: number, fullName: string, extra: Partial<RepoInfo> = {}): RepoInfo => ({ id, fullName, private: true, ...extra });
const ORG = [R(11, 'acme/Portal_Web', { readme: 'npm install && npm run build; src/ holds the app' }), R(12, 'acme/handbook', { description: 'Company handbook and policies' }), R(13, 'acme/hr-files', { description: 'Confidential HR records' }), R(14, 'acme/misc')];

test('discovery lists the organization repositories under their own names and changes nothing else', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-repos-'));
  const r = discover(root, 'acme', fixture(ORG));
  assert.equal(r.total, 4);
  assert.deepEqual(inventory(root).map((x) => x.fullName), ['acme/Portal_Web', 'acme/handbook', 'acme/hr-files', 'acme/misc']);
  assert.deepEqual(links(root), []);
  assert.deepEqual(ORG.map((x) => guessRole(x).role), ['source', 'documentation', 'restricted', 'unknown']);
});

test('connecting shows the change first and writes only with --yes and a confirming person', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-repos-'));
  discover(root, 'acme', fixture(ORG));
  const out: string[] = [];
  const run = (a: string[]): number => reposCommand(a, root, (t) => out.push(t));
  assert.equal(run(['connect', 'acme/handbook', '--to', 'department:people']), 0);
  assert.match(out.join('\n'), /Would link acme\/handbook \(id 12\) to department:people as documentation/);
  assert.deepEqual(links(root), []);
  assert.equal(run(['connect', 'acme/handbook', '--to', 'department:people', '--yes']), 2);
  assert.deepEqual(links(root), []);
  assert.equal(run(['connect', 'acme/handbook', '--to', 'department:people', '--yes', '--as', 'dana']), 0);
  assert.equal(links(root)[0]!.confirmedBy, 'dana');
  assert.equal(run(['connect', 'acme/handbook', '--to', 'department:people', '--yes', '--as', 'dana']), 1);
  assert.equal(run(['connect', 'acme/handbook', '--to', 'people']), 1);
});

test('the registry survives a rename, because a link is keyed by the repository id', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-repos-'));
  discover(root, 'acme', fixture(ORG));
  reposCommand(['connect', 'acme/Portal_Web', '--to', 'project:portal', '--yes', '--as', 'dana'], root, () => {});
  const renamed = discover(root, 'acme', fixture(ORG.map((r) => (r.id === 11 ? { ...r, fullName: 'acme/customer-portal' } : r))));
  assert.deepEqual(renamed.renamed, ['acme/Portal_Web -> acme/customer-portal']);
  assert.deepEqual(reposOf(root, 'project:portal').map((r) => r.fullName), ['acme/customer-portal']);
  const gone = discover(root, 'acme', fixture(ORG.filter((r) => r.id !== 11)));
  assert.deepEqual(gone.gone, ['acme/customer-portal']);
  assert.match(reposOf(root, 'project:portal')[0]!.fullName, /no longer found/);
});

test('discovery records the teams that reach each repository and reads READMEs for the role guess, unless quick', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-repos-'));
  const asked: string[] = [];
  const src: RepoSource = {
    list: () => [R(21, 'acme/billing'), R(22, 'acme/old', { archived: true })],
    teams: () => [{ slug: 'payments', repos: ['acme/billing'] }, { slug: 'all', repos: ['ACME/billing', 'acme/old'] }],
    readme: (n) => { asked.push(n); return n === 'acme/billing' ? 'Run npm install, then npm run build. Source in src/.' : undefined; },
  };
  const r = discover(root, 'acme', src);
  assert.deepEqual([r.teams, r.readmes], [2, 1]);
  assert.deepEqual(asked, ['acme/billing']);
  const billing = inventory(root).find((x) => x.id === 21)!;
  assert.deepEqual(billing.teams, ['all', 'payments']);
  assert.equal(guessRole(billing).role, 'source');
  const out: string[] = [];
  reposCommand(['inspect', 'acme/billing'], root, (t) => out.push(t), src);
  assert.match(out.join('\n'), /teams: all, payments/);
  asked.length = 0;
  const q = discover(root, 'acme', src, { quick: true });
  assert.deepEqual([q.teams, q.readmes, asked.length], [0, 0, 0]);
});

test('creating a repository shows the plan first, is private by default and links it when asked', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-repos-'));
  const made: { name: string; private: boolean }[] = [];
  const src: RepoSource = { list: () => [], create: (org, name, o) => { made.push({ name, private: o.private }); return R(31, `${org}/${name}`, { private: o.private }); } };
  const out: string[] = [];
  const run = (a: string[]): number => reposCommand(a, root, (t) => out.push(t), src);
  assert.equal(run(['create', 'notes-api', '--org', 'acme', '--to', 'project:notes']), 0);
  assert.match(out.join('\n'), /Would create private repository acme\/notes-api and link it to project:notes/);
  assert.deepEqual(made, []);
  assert.equal(run(['create', 'notes-api', '--org', 'acme', '--yes']), 2);
  assert.equal(run(['create', 'bad name', '--org', 'acme', '--yes', '--as', 'dana']), 1);
  assert.equal(run(['create', 'notes-api', '--org', 'acme', '--to', 'project:notes', '--yes', '--as', 'dana']), 0);
  assert.deepEqual(made, [{ name: 'notes-api', private: true }]);
  assert.deepEqual(reposOf(root, 'project:notes').map((r) => r.fullName), ['acme/notes-api']);
  assert.equal(run(['create', 'notes-api', '--org', 'acme', '--yes', '--as', 'dana']), 1);
  out.length = 0;
  assert.equal(run(['create', 'site', '--org', 'acme', '--public']), 0);
  assert.match(out.join('\n'), /PUBLIC repository acme\/site\. Note: it will be public/);
});
