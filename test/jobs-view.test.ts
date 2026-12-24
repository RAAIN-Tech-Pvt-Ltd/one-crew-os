import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { overview } from '../src/core/schedule/overview.ts';
import { jobsViewRows, runsViewRows, templatesViewRows } from '../src/ui/jobsview.ts';
import { scheduleCommand } from '../src/core/schedule/cli.ts';

const NOW = Date.UTC(2026, 11, 6, 2, 0);
const text = (rows: { text: string }[]): string => rows.map((r) => r.text).join('\n');

test('the jobs screen lists each job with its state and buttons, and does not print commands as help', async () => {
  const home = mkdtempSync(join(tmpdir(), 'jv-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  try {
    assert.match(text(jobsViewRows(overview(root, home, NOW), 120)), /No automations yet/);
    writeFileSync(join(root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs: [{ id: 'fixer', check: 'agent', agent: 'claude', prompt: 'x', at: 'daily 02:00', budgetUsd: 1, mode: 'propose' }, { id: 'nap', check: 'command', run: 'node -e 0', at: 'every 15m', paused: true }] }));
    const rows = jobsViewRows(overview(root, home, NOW), 200);
    const t = text(rows);
    assert.match(t, /2 automations/);
    assert.match(t, /fixer\s+NOT RUN YET/);
    assert.match(t, /has not run yet/);
    assert.match(t, /nap\s+PAUSED/);
    assert.match(t, /draft pull request/);
    const cmds = rows.flatMap((r) => r.hits ?? []).map((h) => h.command);
    for (const c of ['schedule run fixer', 'schedule edit fixer ', 'schedule remove fixer', 'schedule resume nap']) assert.ok(cmds.includes(c), c);
    assert.doesNotMatch(t, /onecrew schedule/);
    const out: string[] = [];
    assert.equal(await scheduleCommand(['edit', 'fixer', '--budget', '3', '--mode', 'branch'], root, { out: (x: string) => out.push(x), onecrew: [], home }), 0);
    assert.match(text(jobsViewRows(overview(root, home, NOW), 200)), /pushes a branch/);
    assert.match(text(runsViewRows(overview(root, home, NOW), 120)), /No automation has run yet/);
    const tt = templatesViewRows(overview(root, home, NOW), 160);
    assert.ok(tt.flatMap((r) => r.hits ?? []).some((h) => /^schedule add .* --template /.test(h.command)), 'a template has a Use button');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('templates are nested tabs: one sub-tab for each group, and the open group shows only its own templates', () => {
  const home = mkdtempSync(join(tmpdir(), 'jv-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  try {
    const o = overview(root, home, NOW);
    const first = templatesViewRows(o, 200);
    const cmds = first.flatMap((r) => r.hits ?? []).map((h) => h.command);
    for (const slug of ['fix-what-a-check-finds', 'keep-the-code-healthy', 'build-from-a-list', 'read-and-report-only', 'run-without-you']) assert.ok(cmds.includes(`tab templates ${slug}`), slug);
    assert.match(text(first), /fix-failing-tests/);
    assert.doesNotMatch(text(first), /overnight-unattended/);
    const other = text(templatesViewRows(o, 200, 'run-without-you'));
    assert.match(other, /overnight-unattended/);
    assert.doesNotMatch(other, /fix-failing-tests/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
