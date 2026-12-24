import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assess, publish, readInventory, takeInventory, type AssetApi } from '../src/core/company/assets.ts';
import { assetsCommand } from '../src/core/company/assets-cli.ts';
import { list as decisions } from '../src/core/company/decisions.ts';
import { savePlan, DEFAULTS } from '../src/core/storage/plan.ts';
import { writeJsonAtomic } from '../src/core/state.ts';

const FILES: Record<string, { text: string; date: string }> = {
  'README.md': { text: '# Handbook\n\nHow we work.', date: '2026-11-01T00:00:00Z' },
  'docs/adr/0001-use-postgres.md': { text: '# ADR 0001: Use Postgres\n\nStatus: Accepted\n\nWe keep records in Postgres.', date: '2026-10-01T00:00:00Z' },
  'decisions/use-postgres.md': { text: '# Use Postgres\n\nStatus: Proposed\n\nWe keep records in MySQL instead.', date: '2026-10-02T00:00:00Z' },
  'docs/adr/0002-ship-weekly.md': { text: '# ADR 0002: Ship weekly\n\nStatus: Accepted\nDeciders: Asha\n\nWe ship every week.', date: '2026-10-03T00:00:00Z' },
  'policies/leave.md': { text: '# Leave policy\n\nTwenty days a year.', date: '2026-09-01T00:00:00Z' },
  'copies/leave-copy.md': { text: '# Leave  policy\n\ntwenty days a year.', date: '2026-09-02T00:00:00Z' },
  'notes/weekly-sync.md': { text: '# Weekly sync\n\nAttendees: Asha, Ben\nAction items: none', date: '2026-11-02T00:00:00Z' },
  'plans/roadmap.md': { text: '# Roadmap 2025\n\nThings to build.', date: '2025-01-01T00:00:00Z' },
  'archive/old-process.md': { text: '# Old process\n\nHow we used to work.', date: '2026-08-01T00:00:00Z' },
  'src/index.ts': { text: 'export {}', date: '2026-11-01T00:00:00Z' },
};
const ISSUES = [
  { number: 1, title: 'Fix login', body: 'it fails', html_url: 'https://github.com/acme/handbook/issues/1', updated_at: '2026-11-03T00:00:00Z', user: { login: 'ben' }, milestone: { title: 'Launch' } },
  { number: 2, title: 'Fix  login', body: 'same', html_url: 'https://github.com/acme/handbook/issues/2', updated_at: '2026-11-04T00:00:00Z', user: { login: 'asha' } },
  { number: 3, title: 'A pull request', html_url: 'x', updated_at: '2026-11-04T00:00:00Z', pull_request: {} },
];
const sha = (p: string): string => `sha-${p}`;

function fake(files = FILES, calls: string[] = []): AssetApi & { calls: string[] } {
  return {
    calls,
    get(path: string): unknown {
      calls.push(path);
      if (path === 'repos/acme/handbook') return { default_branch: 'main', private: true };
      if (path.startsWith('repos/acme/handbook/git/trees/')) return { tree: Object.keys(files).map((p) => ({ path: p, type: 'blob', sha: sha(p) })) };
      if (path.startsWith('repos/acme/handbook/git/blobs/')) { const p = Object.keys(files).find((k) => path.endsWith(sha(k)))!; return { encoding: 'base64', content: Buffer.from(files[p]!.text).toString('base64') }; }
      if (path.startsWith('repos/acme/handbook/commits?')) { const p = decodeURIComponent(path.match(/path=([^&]+)/)![1]!); return [{ commit: { author: { date: files[p]!.date, name: 'Asha' } }, author: { login: 'asha' } }]; }
      if (path.startsWith('repos/acme/handbook/issues?')) return path.includes('page=1') ? ISSUES : [];
      throw new Error(`404 ${path}`);
    },
  };
}
const NOW = new Date('2026-12-15T00:00:00Z');
const root = (): string => {
  const r = mkdtempSync(join(tmpdir(), 'crew-assets-'));
  writeJsonAtomic(join(r, '.onecrew', 'company', 'repositories.json'), { version: 1, repos: [{ id: 7, fullName: 'acme/handbook', private: true }, { id: 8, fullName: 'acme/gone', private: true }], links: [{ unit: 'department:people', repoId: 7, role: 'documentation', confirmedBy: 'asha', at: '2026-12-01' }] });
  return r;
};
const kind = (es: ReturnType<typeof assess>['entries'], id: string): string => es.find((e) => e.asset.id === `github:acme/handbook${id}`)!.kind;

test('the inventory lists every document and open issue with source, classification and proposed action', async () => {
  const r = root(); savePlan(r, { version: 1, mode: 'solo', choices: DEFAULTS.solo });
  const inv = takeInventory(r, fake(), undefined, NOW);
  const { entries } = assess(r, inv, NOW);
  assert.equal(entries.length, 11, 'nine documents and two issues; the source file and the pull request are left out');
  assert.equal(kind(entries, ':README.md'), 'project-doc');
  assert.equal(kind(entries, ':docs/adr/0001-use-postgres.md'), 'decision-approved');
  assert.equal(kind(entries, ':decisions/use-postgres.md'), 'decision-proposed');
  assert.equal(kind(entries, ':policies/leave.md'), 'policy');
  assert.equal(kind(entries, ':notes/weekly-sync.md'), 'meeting-note');
  assert.equal(kind(entries, ':archive/old-process.md'), 'obsolete');
  assert.equal(kind(entries, '#1'), 'task');
  const issue = entries.find((e) => e.asset.id === 'github:acme/handbook#1')!;
  assert.equal(issue.asset.initiative, 'Launch');
  assert.equal(issue.asset.department, 'people');
  assert.equal(issue.asset.access, 'private');
  assert.match(entries.find((e) => e.asset.id.endsWith(':README.md'))!.action, /^publish to projects \(Local filesystem\)/);
  assert.deepEqual(inv.inaccessible.map((i) => i.source), ['GitHub acme/gone'], 'a repository that fails and Drive are listed as not inspected');

  const out: string[] = [];
  const api = { call: (_m: string, p: string): unknown => fake().get(p) };
  assert.equal(await assetsCommand(['inventory', '--repo', 'acme/handbook'], r, (t) => out.push(t), api as never), 0);
  const table = readFileSync(join(r, 'docs', 'implementation', 'ASSET_INVENTORY.md'), 'utf8');
  for (const col of ['Source', 'Stable identifier', 'Location', 'Owner', 'Last modified', 'Access', 'Department', 'Initiative', 'Classification', 'Proposed action', 'Migration status']) assert.match(table, new RegExp(`\\| ${col} \\|`));
  for (const e of entries) assert.ok(table.includes(e.asset.id), `${e.asset.id} is in the inventory`);
  const report = readFileSync(join(r, 'docs', 'implementation', 'MIGRATION_REPORT.md'), 'utf8');
  for (const h of ['Sources inspected', 'Assets found', 'Assets classified', 'Assets migrated', 'Duplicates found', 'Conflicts found', 'Records requiring human validation', 'Inaccessible sources', 'Failed migrations', 'Remaining work']) assert.match(report, new RegExp(`## ${h}`));
  assert.match(report, /Google Drive: no company Drive is set up/);
});

test('duplicates and conflicts are reported for a person and never merged or published', async () => {
  const r = root(); savePlan(r, { version: 1, mode: 'solo', choices: DEFAULTS.solo });
  const inv = takeInventory(r, fake(), ['acme/handbook'], NOW);
  const { entries, findings } = assess(r, inv, NOW);
  const of = (t: string): string[][] => findings.filter((f) => f.type === t).map((f) => f.ids);
  assert.deepEqual(of('duplicate-document'), [['github:acme/handbook:policies/leave.md', 'github:acme/handbook:copies/leave-copy.md']]);
  assert.deepEqual(of('duplicate-task'), [['github:acme/handbook#1', 'github:acme/handbook#2']]);
  assert.deepEqual(of('contradictory-decisions'), [['github:acme/handbook:docs/adr/0001-use-postgres.md', 'github:acme/handbook:decisions/use-postgres.md']]);
  assert.deepEqual(of('stale-plan'), [['github:acme/handbook:plans/roadmap.md']]);
  for (const ids of [...of('duplicate-document'), ...of('contradictory-decisions')]) for (const id of ids) {
    const e = entries.find((x) => x.asset.id === id)!;
    assert.match(e.action, /^review: /); assert.equal(e.publishable, false);
  }
  const into = mkdtempSync(join(tmpdir(), 'crew-into-'));
  const res = publish(r, inv, into, { now: NOW });
  for (const p of res.written) assert.ok(!/leave|use-postgres/.test(p), `${p} was not in a finding`);
  assert.equal(readInventory(r), undefined, 'assess and publish do not rewrite the inventory');
  assert.equal(inv.assets.length, 11, 'both copies stay listed');
});

test('a decision with no approval evidence is historical_unverified; one that names its deciders is not', async () => {
  const r = root(); savePlan(r, { version: 1, mode: 'solo', choices: DEFAULTS.solo });
  const { entries } = assess(r, takeInventory(r, fake(), ['acme/handbook'], NOW), NOW);
  const v = (p: string): string | undefined => entries.find((e) => e.asset.id === `github:acme/handbook:${p}`)!.verification;
  assert.equal(v('docs/adr/0001-use-postgres.md'), 'historical_unverified', 'Status: Accepted alone is not evidence of approval');
  assert.equal(v('docs/adr/0002-ship-weekly.md'), 'approval evidence in the text');
});

test('publishing copies records with a link to their source, never overwrites, and notices a changed original', async () => {
  const r = root();
  const inv0 = takeInventory(r, fake(), ['acme/handbook'], NOW);
  assert.ok(assess(r, inv0, NOW).entries.every((e) => !e.publishable), 'nothing is publishable before a storage plan is chosen');
  savePlan(r, { version: 1, mode: 'solo', choices: { ...DEFAULTS.solo, knowledge: 'drive' } });
  assert.match(assess(r, inv0, NOW).entries.find((e) => e.asset.id.endsWith('weekly-sync.md'))!.action, /^publish to knowledge \(Google Drive\)/);
  savePlan(r, { version: 1, mode: 'solo', choices: DEFAULTS.solo });

  const into = mkdtempSync(join(tmpdir(), 'crew-into-'));
  mkdirSync(join(into, 'projects'), { recursive: true });
  const taken = join(into, 'projects', 'acme-handbook-README.md');
  writeFileSync(taken, 'mine');
  const first = publish(r, inv0, into, { now: NOW, decide: (t, s) => `D-${t}-${s.length}` });
  assert.equal(readFileSync(taken, 'utf8'), 'mine', 'an existing file is left as it was');
  assert.ok(first.skipped.some((s) => s.id.endsWith(':README.md') && /already exists/.test(s.why)));
  const adr = join(into, 'decisions', 'acme-handbook-docs-adr-0002-ship-weekly.md');
  assert.ok(existsSync(adr));
  const text = readFileSync(adr, 'utf8');
  assert.match(text, /^source: https:\/\/github\.com\/acme\/handbook\/blob\/main\/docs\/adr\/0002-ship-weekly\.md$/m);
  assert.match(text, /^source_version: sha-docs\/adr\/0002-ship-weekly\.md$/m);
  assert.match(text, /We ship every week\./);
  assert.ok(first.written.includes(join(into, 'knowledge', 'acme-handbook-notes-weekly-sync.md')));

  const again = publish(r, inv0, into, { now: NOW });
  assert.equal(again.written.length, 0);
  const st = (inv: typeof inv0): string => assess(r, inv, NOW).entries.find((e) => e.asset.id.endsWith('0002-ship-weekly.md'))!.status;
  assert.match(st(inv0), /^migrated to /);
  const inv1 = { ...inv0, assets: inv0.assets.map((a) => (a.id.endsWith('0002-ship-weekly.md') ? { ...a, version: 'sha-new' } : a)) };
  assert.match(st(inv1), /the original changed since/);
});

test('no code path can delete, move or change an original', async () => {
  const calls: string[] = [];
  const r = root(); savePlan(r, { version: 1, mode: 'solo', choices: DEFAULTS.solo });
  const methods: string[] = [];
  const api = { call: (m: string, p: string): unknown => { methods.push(m); return fake(FILES, calls).get(p); } };
  const into = mkdtempSync(join(tmpdir(), 'crew-into-'));
  for (const a of [['inventory', '--repo', 'acme/handbook'], ['report'], ['publish', '--into', into], ['publish', '--into', into, '--yes', '--as', 'asha']]) assert.equal(await assetsCommand(a, r, () => undefined, api as never), 0);
  assert.deepEqual([...new Set(methods)], ['GET'], 'the GitHub seam is only ever asked to read');
  for (const f of ['src/core/company/assets.ts', 'src/core/company/assets-cli.ts']) {
    const src = readFileSync(join(import.meta.dirname, '..', f), 'utf8');
    assert.doesNotMatch(src, /\b(unlinkSync|unlink|rmSync|rmdirSync|renameSync|rename|cpSync)\s*\(|'(DELETE|PATCH|POST|PUT)'/, `${f} has no delete, move or write call against a source`);
  }
  assert.ok(decisions(r).every((d) => d.status === 'historical_unverified'), 'decisions recorded by publish are never approved by it');
  assert.ok(decisions(r).length >= 1);
});

test('publish without --yes only lists what it would write', async () => {
  const r = root(); savePlan(r, { version: 1, mode: 'solo', choices: DEFAULTS.solo });
  const api = { call: (_m: string, p: string): unknown => fake().get(p) };
  await assetsCommand(['inventory'], r, () => undefined, api as never);
  const into = join(r, 'out');
  const out: string[] = [];
  assert.equal(await assetsCommand(['publish', '--into', into], r, (t) => out.push(t), api as never), 0);
  assert.match(out.join('\n'), /would be written .*Run again with --yes/s);
  assert.equal(existsSync(into), false);
});
