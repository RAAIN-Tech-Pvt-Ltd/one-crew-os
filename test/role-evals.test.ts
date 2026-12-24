import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { READERS } from '../src/core/roles/builtin.ts';
import { regressions, score, type Expected, type Score } from '../src/core/roles/evals.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';
import { openMatters } from '../src/core/roles/business.ts';
import { inbox, recordRun, RoleStore } from '../src/core/roles/store.ts';
import { spendByRole } from '../src/core/roles/triggers.ts';
import { addItem, blockItem, startItem } from '../src/core/work/ops.ts';
import { WorkStore } from '../src/core/work/store.ts';

// Each fixture is a small company with problems planted in it, and things that look like problems but are not.
// The built-in roles that read without a model are scored here; agent roles, the company report roles and the CEO,
// which write briefs rather than findings, are not.

const temp = (): string => mkdtempSync(join(tmpdir(), 'role-eval-'));
const settings = { connections: ['ci', 'pull-requests', 'releases', 'github-issue'], enabled: [], repositories: ['o/broken', 'o/flaky'] };
const who = { session: 's1', agent: 'test' };

function ctoFixture(): Score {
  const runs: Record<string, string[]> = {
    'o/broken': Array(10).fill('failure'),
    'o/flaky': [...Array(9).fill('failure'), 'success'],
  };
  const api: GitHubApi = { call: (_m, path) => ({ workflow_runs: runs[path.split('/').slice(1, 3).join('/')]!.map((c, i) => ({ conclusion: c, html_url: `https://github.test/${i}` })) }) };
  const planted: Expected[] = [{ subject: 'o/broken', kind: 'pipeline-broken' }];
  return score(planted, READERS.cto!({ root: '.', settings, api }).findings);
}

function securityFixture(): Score {
  const root = temp();
  const key = ['ghp', '_', 'c'.repeat(36)].join('');
  writeFileSync(join(root, 'deploy.js'), `const t = "${key}";\n`);
  writeFileSync(join(root, 'env.js'), 'export const token = process.env.TOKEN;\n');
  writeFileSync(join(root, 'config.js'), 'const password = readPassword();\n');
  const planted: Expected[] = [{ subject: 'deploy.js', kind: 'secret-committed' }];
  const api: GitHubApi = { call: () => ({}) };
  return score(planted, READERS.security!({ root, settings, api, tracked: () => ['deploy.js', 'env.js', 'config.js'] }).findings);
}

function projectManagerFixture(): Score {
  const root = temp();
  const work = new WorkStore(root);
  const loose = addItem(work, who, { title: 'Write the release notes' });
  const stuck = addItem(work, who, { title: 'Move the billing job' });
  const held = addItem(work, who, { title: 'Fix the login page' });
  blockItem(work, who, stuck.id, 'waiting on the vendor');
  startItem(work, who, held.id);
  const planted: Expected[] = [{ subject: loose.id, kind: 'unowned' }, { subject: stuck.id, kind: 'blocked' }];
  const api: GitHubApi = { call: () => ({}) };
  return score(planted, READERS['project-manager']!({ root, settings, api, now: Date.now() }).findings);
}

function productManagerIssuesFixture(): Score {
  const now = Date.UTC(2026, 11, 13);
  const ago = (days: number): string => new Date(now - days * 86_400_000).toISOString();
  const issue = (number: number, title: string, days: number, pr = false) => ({ number, title, html_url: `https://github.test/o/app/issues/${number}`, updated_at: ago(days), ...(pr ? { pull_request: {} } : {}) });
  const open = [
    issue(1, 'Export reports as CSV', 90),
    issue(2, 'Add dark mode to the settings page', 3),
    issue(3, 'feat: dark mode for settings page', 1),
    issue(4, 'Dark mode breaks the login form', 2),
    issue(5, 'Speed up search results', 59),
    issue(6, 'Old pull request left open', 200, true),
  ];
  const api: GitHubApi = { call: (_m, path) => (path.startsWith('repos/o/app/issues') ? open : []) };
  const planted: Expected[] = [{ subject: 'o/app#1', kind: 'untouched' }, { subject: 'o/app#2 #3', kind: 'likely-duplicate' }];
  return score(planted, READERS['product-manager']!({ root: '.', settings: { ...settings, repositories: ['o/app'] }, api, now }).findings);
}

const git = (root: string, ...a: string[]): void => { const r = spawnSync('git', a, { cwd: root, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); };
const noApi: GitHubApi = { call: () => ({}) };

function cpoFixture(): Score {
  const api: GitHubApi = { call: () => [
    { title: 'Checkout page takes four seconds to load' },
    { title: 'Fix the footer typo' },
    { title: 'Bump the lint version', pull_request: {} },
  ] };
  const objectives = ['Faster checkout', 'Offline mode for field teams'];
  const planted: Expected[] = [{ subject: 'Offline mode for field teams', kind: 'objective-without-work' }];
  return score(planted, READERS.cpo!({ root: '.', settings: { ...settings, repositories: ['o/app'], objectives }, api }).findings);
}

function designerFixture(): Score {
  const root = temp();
  writeFileSync(join(root, 'settings.tsx'), '<div><button onClick={save}>Save</button><button onClick={save}>Submit</button></div>\n');
  writeFileSync(join(root, 'delete.html'), '<button data-action="archive">Remove</button><button data-action="delete">Remove</button>\n');
  writeFileSync(join(root, 'profile.tsx'), '<div><button onClick={save}>Save</button><button onClick={cancel}>Cancel</button><button onClick={save}>Save</button></div>\n');
  const planted: Expected[] = [{ subject: 'settings.tsx', kind: 'labels-conflict' }, { subject: 'delete.html', kind: 'labels-conflict' }];
  return score(planted, READERS.designer!({ root, settings, api: noApi, tracked: () => ['settings.tsx', 'delete.html', 'profile.tsx'] }).findings);
}

function cfoFixture(): Score {
  const over = temp();
  writeFileSync(join(over, 'spend.csv'), 'month,amount\n2026-10,900\n2026-11,700\n2026-11,650\n');
  const under = temp();
  writeFileSync(join(under, 'spend.csv'), 'month,amount\n2026-10,1500\n2026-11,800\n');
  const finance = { file: 'spend.csv', monthBudget: 1000 };
  const planted: Expected[] = [{ subject: '2026-11', kind: 'over-budget' }];
  const found = [over, under].flatMap((root) => READERS.cfo!({ root, settings: { ...settings, finance }, api: noApi }).findings);
  return score(planted, found);
}

function marketingFixture(): Score {
  const planted: Expected[] = [{ subject: 'o/without', kind: 'no-launch-plan' }];
  const found = [
    READERS.marketing!({ root: '.', settings: { ...settings, repositories: ['o/without'] }, api: noApi, tracked: () => ['README.md', 'src/app.ts'] }),
    READERS.marketing!({ root: '.', settings: { ...settings, repositories: ['o/with'] }, api: noApi, tracked: () => ['README.md', 'docs/launch-plan.md'] }),
  ].flatMap((o) => o.findings);
  return score(planted, found);
}

function hrFixture(): Score {
  const repo = (authors: string[]): string => {
    const root = temp();
    git(root, 'init', '-q');
    authors.forEach((a, i) => { writeFileSync(join(root, 'f.txt'), String(i)); git(root, 'add', '.'); git(root, '-c', `user.name=${a}`, '-c', `user.email=${a}@example.test`, 'commit', '-q', '-m', `c${i}`); });
    return root;
  };
  const alone = repo([...Array(18).fill('Sam'), 'Kim', 'Lee', 'Kim']);
  const shared = repo(Array.from({ length: 21 }, (_, i) => ['Sam', 'Kim', 'Lee'][i % 3]!));
  const planted: Expected[] = [{ subject: 'o/alone', kind: 'single-person-dependency' }];
  const found = [
    READERS.hr!({ root: alone, settings: { ...settings, repositories: ['o/alone'] }, api: noApi }),
    READERS.hr!({ root: shared, settings: { ...settings, repositories: ['o/shared'] }, api: noApi }),
  ].flatMap((o) => o.findings);
  return score(planted, found);
}

test('the chief of staff counts each open matter in the Inbox once', () => {
  const store = new RoleStore(temp(), temp());
  const p = { name: 'cto', outputs: ['inbox', 'github-issue'] as never, autonomy: { inbox: 'act', 'github-issue': 'propose' } as never };
  const f = { subject: 'o/app', kind: 'pipeline-broken', title: 'Pipeline keeps failing', evidence: [{ source: 'ci', ref: 'r' }], severity: 'high' as const };
  recordRun(store, p, { findings: [f] });
  recordRun(store, { ...p, name: 'qa' }, { findings: [{ ...f, kind: 'flaky' }] });
  // A finding can hold two open items (a note and its proposal); it is one matter.
  const st = store.load();
  const twin = st.items.find((i) => i.findingId)!;
  st.items.push({ ...twin, id: 'I-900', kind: 'notify', updatedAt: twin.updatedAt - 1 });
  store.save(st);
  assert.equal(inbox(store).length, 3);
  assert.equal(openMatters(store).length, 2);
  assert.deepEqual(openMatters(new RoleStore(temp(), temp())), []);
});

test('the CFO never reads a spending sheet outside the repository', () => {
  const out = READERS.cfo!({ root: temp(), settings: { ...settings, finance: { file: '../../secret.csv', monthBudget: 1 } }, api: noApi });
  assert.deepEqual(out.findings, []);
  assert.match(out.brief![0]!, /outside the repository/);
});

test('score counts a finding as right only when its subject and kind were planted', () => {
  const s = score([{ subject: 'a', kind: 'x' }, { subject: 'b', kind: 'x' }], [
    { subject: 'a', kind: 'x', title: '', evidence: [], severity: 'low' },
    { subject: 'a', kind: 'y', title: '', evidence: [], severity: 'low' },
  ]);
  assert.deepEqual(s, { found: 2, planted: 2, right: 1, precision: 0.5, recall: 0.5 });
  assert.deepEqual(score([], []), { found: 0, planted: 0, right: 0, precision: 1, recall: 1 });
});

test('a role whose recall or precision drops below its released value is a regression', () => {
  const released = { cto: { precision: 1, recall: 1 }, security: { precision: 1, recall: 1 } };
  const ok: Score = { found: 1, planted: 1, right: 1, precision: 1, recall: 1 };
  assert.deepEqual(regressions({ cto: ok, security: ok }, released), []);
  const out = regressions({ cto: { ...ok, recall: 0.5 } }, released);
  assert.equal(out.length, 2);
  assert.match(out[0]!, /cto: recall 0.5 is below the released 1/);
  assert.match(out[1]!, /security: no score/);
});

test('every built-in role that reads without a model keeps the precision and recall it was released with', () => {
  const now: Record<string, Score> = {
    cto: ctoFixture(), security: securityFixture(), 'project-manager': projectManagerFixture(), 'product-manager': productManagerIssuesFixture(),
    cpo: cpoFixture(), designer: designerFixture(), cfo: cfoFixture(), marketing: marketingFixture(), hr: hrFixture(),
  };
  for (const [role, s] of Object.entries(now)) console.log(`role eval ${role}: precision ${s.precision}, recall ${s.recall} (${s.right} of ${s.planted} planted, ${s.found} found)`);
  const released = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'role-evals-baseline.json'), 'utf8'));
  assert.deepEqual(regressions(now, released), []);
});

test('spend by role adds this month\'s runs only, per role, most spent first', () => {
  const store = new RoleStore(temp(), temp());
  const pack = (name: string) => ({ name, outputs: [], autonomy: {} });
  const now = Date.UTC(2026, 11, 20, 12);
  recordRun(store, pack('cto'), { findings: [] }, { spent: 0.4, now });
  recordRun(store, pack('cto'), { findings: [] }, { spent: 0.35, now });
  recordRun(store, pack('qa'), { findings: [] }, { spent: 2, now });
  recordRun(store, pack('qa'), { findings: [] }, { spent: 9, now: Date.UTC(2026, 10, 20, 12) });
  const rows = spendByRole(store, [{ name: 'cto', budget: { month: 5 } }, { name: 'qa', budget: { month: 10 } }, { name: 'hr', budget: { month: 1 } }] as never, now);
  assert.deepEqual(rows.map((r) => [r.role, r.spent, r.runs, r.ok]), [['qa', 2, 1, 1], ['cto', 0.75, 2, 2], ['hr', 0, 0, 0]]);
  assert.equal(rows[0]!.month, '2026-12');
  assert.equal(rows[0]!.budget, 10);
});
