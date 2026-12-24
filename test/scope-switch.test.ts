// One scope switcher in the terminal and the web (#254): it picks a unit of the company tree, and pages and lists
// show only what that scope covers, saying why when this workspace is outside it.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { switchCommand } from '../src/core/company/scopes-cli.ts';
import { addUnit, currentScope, scopeChoices, scopeView } from '../src/core/company/scopes.ts';
import { headerRows } from '../src/ui/header.ts';
import { navHtml, rolePagesApi } from '../src/web/pages.ts';

const dir = (p: string): string => mkdtempSync(join(tmpdir(), p));
const company = (): { root: string; home: string } => {
  const root = dir('crew-switch-');
  addUnit(root, 'department', 'eng', {});
  addUnit(root, 'product', 'portal', { parent: 'eng' });
  addUnit(root, 'project', 'portal-web', { parent: 'portal' });
  addUnit(root, 'project', 'billing', { parent: 'portal' });
  return { root, home: dir('crew-switch-home-') };
};

test('the switcher lists the choices, sets one and goes back with ..', () => {
  const { root, home } = company();
  assert.deepEqual(scopeChoices(root), ['company', 'department:eng', 'product:portal', 'project:portal-web', 'project:billing']);
  const out: string[] = [];
  assert.equal(switchCommand([], root, (l) => out.push(l), home), 0);
  assert.match(out.join('\n'), /Scope: company/);
  out.length = 0;
  assert.equal(switchCommand(['product:portal'], root, (l) => out.push(l), home), 0);
  assert.equal(currentScope(root, home), 'product:portal');
  assert.equal(switchCommand(['project:nope'], root, (l) => out.push(l), home), 1);
  assert.equal(currentScope(root, home), 'product:portal', 'a wrong name changes nothing');
  assert.equal(switchCommand(['..'], root, () => {}, home), 0);
  assert.equal(currentScope(root, home), 'company');
});

test('a scope that leaves this workspace out shows nothing here, with the reason', () => {
  const { root, home } = company();
  assert.equal(scopeView(root, home).here, true);
  switchCommand(['project:billing'], root, () => {}, home);
  const v = scopeView(root, home);
  assert.equal(v.here, false);
  assert.match(v.note!, /does not include this workspace/);
});

test('the web pages read the scope, switch it, and empty the inbox outside it', async () => {
  const { root, home } = company();
  const api = rolePagesApi({ root, home });
  const s = api.endpoints.scope!(new URLSearchParams()) as { scope: string; choices: string[] };
  assert.equal(s.scope, 'company');
  assert.ok(s.choices.includes('project:billing'));
  const done = await api.actions.scope!.run({ scope: 'project:billing' }) as { said: string };
  assert.match(done.said, /project:billing/);
  const inbox = await api.endpoints.inbox!(new URLSearchParams()) as { items: unknown[]; note?: string };
  assert.deepEqual(inbox.items, []);
  assert.match(inbox.note!, /does not include this workspace/);
  const runs = await api.endpoints.roleruns!(new URLSearchParams()) as { runs: unknown[]; spend: unknown[] };
  assert.deepEqual([runs.runs, runs.spend], [[], []]);
  assert.match(navHtml('/inbox'), /id="scope"/, 'the navigation has a place for the switcher');
});

test('the header names the scope when one is set', () => {
  const status = { root: '/w/shop', git: { branch: 'dev', ahead: 0, behind: 0, changes: 0, total: 0 }, daemon: { pid: 1, startedAt: 0, version: '1.2.3' } };
  const rows = (scope: string): string => headerRows(status, 190, 30, '', 0, undefined, scope).map((r) => r.map((c) => c.t).join('')).join('\n');
  assert.match(rows('product:portal'), /scope: product:portal/);
  assert.doesNotMatch(rows(''), /scope:/);
});
