/** `onecrew social` (#382). */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readSchedule } from '../src/core/schedule/file.ts';
import { commandFor } from '../src/core/schedule/schedule.ts';
import { socialCommand } from '../src/core/social/cli.ts';
import type { Plan } from '../src/core/social/types.ts';

const at = (text: string): number => new Date(`${text.replace(' ', 'T')}:00`).getTime();
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'social-cli-')), home = mkdtempSync(join(tmpdir(), 'social-cli-home-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  let now = at('2027-01-05 10:00');
  const run = async (...args: string[]) => { const out: string[] = []; const code = await socialCommand(args, root, { out: (l) => out.push(l), now: () => now, home, writer: () => async () => { throw new Error('no account is signed in'); } }); return { code, text: out.join('\n') }; };
  return { root, run, set: (t: string) => { now = at(t); } };
}

test('social plan list --json gives each plan with its next slot', async () => {
  const s = setup();
  assert.equal((await s.run('plan', 'add', 'The new export', '--to', 'x:acme,linkedin:acme', '--at', 'weekly mon 09:00', '--doc', 'docs/export.md', '--releases', '--work', 'feature', '--tone', 'calm', '--clip', 'demo.mp4@12+20')).code, 0);
  assert.equal((await s.run('plan', 'add', 'Launch', '--to', 'x:acme', '--at', 'once 2027-01-10 09:00', '--lead', '3d', '--late', 'skip')).code, 0);
  await s.run('plan', 'add', 'Tips', '--to', 'x:acme', '--at', 'daily 08:00');
  await s.run('plan', 'pause', 'SP-3');
  const { plans } = JSON.parse((await s.run('plan', 'list', '--json')).text) as { plans: (Plan & { next: number | null })[] };
  assert.deepEqual(plans.map((p) => [p.id, p.next, p.late]), [['SP-1', at('2027-01-11 09:00'), 'next'], ['SP-2', at('2027-01-10 09:00'), 'skip'], ['SP-3', null, 'next']]);
  assert.deepEqual(plans[0]!.sources, [{ kind: 'document', path: 'docs/export.md' }, { kind: 'releases' }, { kind: 'work', label: 'feature' }]);
  assert.deepEqual(plans[0]!.media, { clips: [{ file: 'demo.mp4', start: 12, seconds: 20 }] });
  assert.deepEqual([plans[1]!.leadMinutes, plans[1]!.sources], [4320, [{ kind: 'search', query: 'Launch' }]]);
  assert.match((await s.run('plan', 'show', 'SP-1')).text, /from docs\/export\.md; the newest release notes; finished work labelled feature/);
});

test('the schedule looks for posts while there is a plan or an open post', async () => {
  const s = setup();
  writeFileSync(join(s.root, 'launch.md'), '# Launch\n\nWe are live.\n');
  await s.run('plan', 'add', 'Launch', '--to', 'x:acme', '--at', 'once 2027-01-10 09:00', '--doc', 'launch.md');
  const job = readSchedule(s.root).jobs[0]!;
  assert.deepEqual([job.id, job.at, commandFor(job)], ['social-posts', 'every 15m', { onecrew: ['social', 'tick'] }]);
  s.set('2027-01-09 09:00');
  assert.equal((await s.run('tick')).text, 'planned: P-1');
  assert.match((await s.run('show', 'P-1')).text, /not written yet: no account is signed in/);
  await s.run('plan', 'remove', 'SP-1');
  assert.equal(readSchedule(s.root).jobs.length, 1, 'the post still needs it');
  const t = setup();
  await t.run('plan', 'add', 'Launch', '--to', 'x:acme', '--at', 'once 2027-01-10 09:00');
  await t.run('plan', 'remove', 'SP-1');
  assert.equal(readSchedule(t.root).jobs.length, 0);
});

test('a mistake is named, and pause stops publishing at once', async () => {
  const s = setup();
  assert.deepEqual(await s.run('plan', 'add', 'Launch', '--to', 'x:acme'), { code: 1, text: 'say when: --at "once 2027-01-10 09:00" or --at "weekly mon 09:00"' });
  assert.match((await s.run('plan', 'show', 'SP-9')).text, /no post plan SP-9/);
  assert.match((await s.run('show', '../x')).text, /no post/);
  await s.run('pause');
  assert.equal((JSON.parse((await s.run('list', '--json')).text) as { paused: boolean }).paused, true);
  await s.run('resume');
  assert.equal((JSON.parse((await s.run('list', '--json')).text) as { paused: boolean }).paused, false);
});
