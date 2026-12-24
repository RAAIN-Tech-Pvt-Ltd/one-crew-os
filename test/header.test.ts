import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setColor } from '../src/ui/ansi.ts';
import { headerRows } from '../src/ui/header.ts';

const status = { root: '/w/shop', git: { branch: 'dev', ahead: 0, behind: 0, changes: 0, total: 0 }, daemon: { pid: 1, startedAt: 0, version: '1.2.3' } };
const text = (w: number, h: number, logo = 0) => headerRows(status, w, h, 'Free and open source', logo).map((r) => r.map((s) => s.t).join(''));

test('three rows in columns by kind, each named, with room for the logo, and one row on a small screen', () => {
  const wide = text(190, 30, 7);
  assert.equal(wide.length, 3);
  assert.match(wide[0]!, /^ {9}OneCrew OS {2}v1\.2\.3 .*│ projects: 0 .*│ git: 0 changed .*│ .*│ repo: shop$/, 'the projects and git each have a column of their own, named');
  assert.match(text(190, 30)[0]!, /^ ╲ {2}━━━ ● {2}OneCrew OS/, 'without an image the logo is drawn in text');
  assert.equal(new Set(wide.map((l) => l.lastIndexOf('│'))).size, 1, 'columns line up');
  assert.match(wide[1]!, /Keep every coding agent and repository on track .*│ 0 running {3}0 failed .*│ 0 ahead .*branch: dev$/);
  assert.match(wide[2]!, /by RAAIN Tech Pvt\. Ltd\. \(raaintech\.com\) .*│ 0 stopped .*│ 0 behind .*│ Free and open source/);
  assert.ok(!/ahead/.test(wide[0]!) && !/running/.test(wide[2]!), 'a count is on the row of its own column only');
  assert.match(text(110, 30)[0]!, /│ projects: 0 .*│ repo: shop$/, 'a narrower screen keeps the projects and drops the rest');
  assert.ok(wide.every((l) => l.length <= 190));
  assert.equal(text(100, 14).length, 1);
});

test('the brand bar shows the job counts, "none yet" without jobs, and a shorter form when narrow', async () => {
  const { headerRows } = await import('../src/ui/header.ts');
  const status = { root: '/w/repo', git: { branch: 'dev', total: 0, ahead: 0, behind: 0 }, daemon: { version: '1.0.0' }, projects: [], entries: [] } as never;
  const text = (jobs: unknown, width: number): string => headerRows(status, width, 40, '', 0, jobs as never).map((r) => r.map((c) => c.t).join('')).join('\n');
  assert.match(text({ total: 3, working: 1, waiting: 1, failed: 1, held: 0, paused: 0 }, 200), /jobs: 3[\s\S]*1 working {3}1 waiting[\s\S]*1 failed {3}0 held back/);
  const rows = headerRows(status, 200, 40, '', 0, { total: 3, working: 1, waiting: 1, failed: 1, held: 0, paused: 0 }).map((r) => r.map((c) => c.t).join(''));
  const at = (needle: string): number => rows[0]!.indexOf(needle);
  assert.ok(at('running') < at('jobs: 3') && at('jobs: 3') < at('repo:'), 'services, then jobs, then the workspace, each in its own column');
  assert.equal(rows[1]!.indexOf('1 working'), rows[0]!.indexOf('jobs: 3'), 'the jobs rows line up');
  assert.match(text({ total: 0, working: 0, waiting: 0, failed: 0, held: 0, paused: 0 }, 200), /jobs: none yet/);
  assert.doesNotMatch(text(undefined, 200), /jobs/);
});

test('every divider is put at its own column, so a symbol drawn wider than a cell cannot push it out of line', () => {
  setColor(true);
  try {
    const rows = headerRows(status, 150, 30, 'Free and open source', 0);
    const columns = rows.map((r) => r.filter((s) => s.t === '│ ').map((s) => /\u001b\[(\d+)G/.exec(s.ansi ?? '')?.[1]));
    assert.ok(columns[0]!.length >= 2 && columns[0]!.every(Boolean), 'each divider carries its column');
    assert.deepEqual(columns[1], columns[0]);
    assert.deepEqual(columns[2], columns[0]);
    const plain = rows.map((r) => r.map((s) => s.t).join(''));
    assert.deepEqual(columns[0]!.map(Number), [...plain[0]!.matchAll(/│/g)].map((m) => m.index! + 1), 'the column is where the divider falls in the plain row');
  } finally { setColor(false); }
});
