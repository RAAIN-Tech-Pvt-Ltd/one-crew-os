// Pausing what keeps coming back: a finding, or everything like it, stays out of the Inbox until the pause ends.
import './own-home.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inboxCommand } from '../src/core/roles/cli.ts';
import { pauseLength } from '../src/core/roles/pause.ts';
import { answerItem, inboxEntries, pauseItem, pausesView, resumePause, storeAt } from '../src/core/roles/service.ts';
import { addNote, exportState, inbox, mergeRemote, recordRun, type RawFinding } from '../src/core/roles/store.ts';

const PACK = { name: 'cto', outputs: ['inbox'] as never, autonomy: {} as never, runner: 'builtin:cto' };
const DAY = 86_400_000;
const broken = (repo: string, severity: RawFinding['severity'] = 'high', more: Partial<RawFinding> = {}): RawFinding => ({ subject: repo, kind: 'pipeline-broken', title: `Every run in ${repo} failed`, severity, evidence: [{ source: 'ci', ref: `https://github.com/${repo}/actions/runs/1` }], ...more });
function world() {
  const home = mkdtempSync(join(tmpdir(), 'pause-')), root = join(home, 'repo');
  mkdirSync(root);
  const w = { root, home }, st = storeAt(w);
  const run = (...findings: RawFinding[]) => recordRun(st, PACK, { findings });
  return { w, st, run, open: () => inbox(st).map((i) => i.title), item: (title: RegExp) => inbox(st).find((i) => title.test(i.title))!.id };
}

test('a finding marked as done comes back on the next run, and a paused one does not until the pause ends', () => {
  const { w, st, run, open, item } = world();
  run(broken('acme/erp'));
  assert.match(pauseItem(w, item(/erp/), {}), /^Paused "pipeline broken" about acme\/erp until \d{4}-/);
  assert.deepEqual(open(), []);
  for (let i = 0; i < 3; i++) run(broken('acme/erp', 'high', { detail: `run ${i}` }));
  assert.deepEqual(open(), [], 'a repeat with new details stays out');
  assert.equal(st.items().length, 1, 'and is not piled up behind the pause');
  assert.equal(pausesView(w)[0]!.held, 3);
  run(broken('acme/shop'));
  assert.deepEqual(open(), ['Every run in acme/shop failed'], 'the same about another repository still comes');
  assert.match(resumePause(w, pausesView(w)[0]!.id), /1 item is back/);
  assert.equal(open().length, 2);
});

test('a pause can cover a kind in a repository, a kind everywhere, or everything about a repository', () => {
  const { w, run, open, item } = world();
  const old = (n: number): RawFinding => ({ ...broken(`acme/erp#${n}`, 'low'), kind: 'untouched', title: `erp ${n} is untouched` });
  run(old(1), old(2), broken('acme/erp'));
  const choices = inboxEntries(w).find((i) => i.title === 'erp 1 is untouched')!.pause!;
  assert.deepEqual(choices.map((c) => c.words), ['"untouched" about acme/erp#1', '"untouched" anywhere in acme/erp', '"untouched" everywhere', 'everything about acme/erp']);
  pauseItem(w, item(/erp 1 /), { scope: 'target', length: 'always' });
  assert.deepEqual(open(), ['Every run in acme/erp failed']);
  run(old(3), { ...old(4), subject: 'acme/erp-2#4', title: 'another repository' });
  assert.ok(open().includes('another repository') && !open().includes('erp 3 is untouched'), 'erp-2 is not in erp');
  pauseItem(w, item(/Every run/), { scope: 'place' });
  assert.deepEqual(open(), ['another repository']);
});

test('what gets worse comes through, and a pause ends by itself', () => {
  const { w, st, run, open, item } = world();
  run(broken('acme/erp', 'medium'));
  pauseItem(w, item(/erp/), {});
  run(broken('acme/erp', 'critical'));
  assert.deepEqual(open(), ['Every run in acme/erp failed'], 'more severe than when it was paused');
  const b = world();
  b.run(broken('acme/erp'));
  // Set eight days ago for a week, so it is over.
  pauseItem(b.w, b.item(/erp/), { length: '1w', now: Date.now() - 8 * DAY });
  assert.equal(b.open().length, 1);
  assert.deepEqual(pausesView(b.w), []);
  assert.ok(st.findings()[0]!.seen > 1);
});

test('notes and a runner\'s results are held too; what waits for a yes cannot be paused', async () => {
  const { w, st, run, open, item } = world();
  addNote(st, 'chief-of-staff', 'Nightly sweep', ['3 problems']);
  pauseItem(w, item(/Nightly/), {});
  addNote(st, 'chief-of-staff', 'Nightly sweep', ['4 problems']);
  assert.deepEqual(open(), []);
  assert.equal(st.items().length, 1);
  run(broken('acme/erp'));
  pauseItem(w, item(/erp/), { scope: 'kind' });
  const far = world();
  far.run(broken('acme/site'));
  mergeRemote(st, exportState(far.st, 'runner'));
  assert.deepEqual(open(), []);
  recordRun(st, PACK, { findings: [], questions: ['Which plan?'] });
  assert.throws(() => pauseItem(w, item(/Which plan/), {}), /waits for an answer/);
  await assert.rejects(answerItem(w, 'I-0002', 'reject'), /already paused/);
});

test('the inbox command pauses, lists and resumes, and says how from an item', async () => {
  const { w, run } = world();
  run(broken('acme/erp'));
  const say = async (...a: string[]) => { const out: string[] = []; const code = await inboxCommand(a, w.root, (t) => out.push(t), { home: w.home }); return { code, text: out.join('\n') }; };
  assert.match((await say('show', 'I-0001')).text, /not now: onecrew inbox pause I-0001 --only place +everything about acme\/erp/);
  assert.equal((await say('pause', 'I-0001', '--for', 'soon')).code, 1);
  assert.match((await say('pause', 'I-0001', '--only', 'place', '--for', '2w')).text, /Paused everything about acme\/erp until/);
  assert.match((await say('paused')).text, /^P-1 {2}everything about acme\/erp/);
  assert.match((await say('resume', 'P-1')).text, /1 item is back/);
  assert.match((await say('paused')).text, /Nothing is paused/);
  assert.equal(pauseLength('always'), undefined);
});
