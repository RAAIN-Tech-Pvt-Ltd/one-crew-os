// The Scheduled jobs page: every change is the schedule command itself, and nothing a page sends reads as an option.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readSchedule } from '../src/core/schedule/file.ts';
import { jobsPageApi } from '../src/web/jobs-page.ts';
import { panelOf } from '../src/web/terminal.ts';
import { repo } from './module-helpers.ts';

test('jobs are added, paused, started and removed on the page as in the terminal', async () => {
  const root = repo({ 'README.md': 'x\n' }), home = mkdtempSync(join(tmpdir(), 'jobs-home-')), started: string[][] = [];
  const api = jobsPageApi({ root, home, start: (args) => { started.push(args); } });
  const act = async (name: string, body: Record<string, unknown>) => (await api.actions[name]!.run(body)) as { said: string };
  assert.match((await act('schedule-add', { id: 'night', kind: 'agent', prompt: 'Update the docs', mode: 'propose', at: 'daily 02:00' })).said, /^Added night/);
  await act('schedule-add', { id: 'pulls', kind: 'pulls', at: 'every 15m' });
  await act('schedule-add', { id: 'audit', kind: 'check', check: 'audit', at: 'weekdays 07:00' });
  assert.deepEqual(readSchedule(root).jobs.map((j) => [j.id, j.check, j.mode, j.prompt, j.pulls]), [['night', 'agent', 'propose', 'Update the docs', undefined], ['pulls', 'qa', undefined, undefined, true], ['audit', 'audit', undefined, undefined, undefined]]);
  await assert.rejects(act('schedule-add', { id: 'x', kind: 'check', check: 'nothing', at: 'daily 02:00' }), /nothing|check/);
  await assert.rejects(act('schedule-add', { id: 'x', kind: 'pulls', at: 'sometimes' }), /sometimes/);
  await act('schedule-pause', { id: 'audit' });
  const page = await api.endpoints.schedule!(new URLSearchParams()) as { jobs: { id: string; paused: boolean }[]; ticking: boolean };
  assert.deepEqual([page.jobs.map((j) => [j.id, j.paused]), page.ticking], [[['night', false], ['pulls', false], ['audit', true]], false]);
  await act('schedule-run', { id: 'night' });
  assert.deepEqual(started, [['schedule', 'run', 'night']]);
  for (const id of ['--ci', 'none', '']) await assert.rejects(act('schedule-run', { id }), /name|no job/);
  assert.equal(api.actions['schedule-remove']!.confirm, true);
  await act('schedule-remove', { id: 'night' });
  assert.deepEqual(readSchedule(root).jobs.map((j) => j.id), ['pulls', 'audit']);
});

test('the terminal under a page is a program of its own, without the menu', () => {
  assert.deepEqual([panelOf('s', 'panel'), panelOf('s', null), panelOf('s', 'other')], [{ id: 's:panel', panel: true }, { id: 's', panel: false }, { id: 's', panel: false }]);
});
