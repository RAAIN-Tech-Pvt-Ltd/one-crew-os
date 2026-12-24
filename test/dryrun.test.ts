import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { realSeams, runAgentJob, type AgentSeams } from '../src/core/schedule/agent-job.ts';
import { scheduleCommand } from '../src/core/schedule/cli.ts';
import { acceptRecommended, decide, decisionsBlock, dryRun, open, parseDryRun, readDryRun } from '../src/core/schedule/dryrun.ts';
import { overview } from '../src/core/schedule/overview.ts';
import type { Job } from '../src/core/schedule/schedule.ts';

const NOW = Date.UTC(2026, 11, 6, 2, 0);
const job: Job = { id: 'mover', check: 'agent', agent: 'claude', prompt: 'move the billing code to its own package', at: 'daily 02:00', budgetUsd: 2 };
const ANSWER = JSON.stringify({ summary: 'It moves billing into packages/billing.', decisions: [
  { id: 'd1', question: 'Keep the old import path working?', options: [{ label: 'Yes, re-export', detail: 'no caller changes' }, { label: 'No, update callers' }], recommended: 0 },
  { id: 'd2', question: 'Rename the table?', options: [{ label: 'Keep the name' }, { label: 'Rename it' }, { label: 'Ask later' }], recommended: 9 },
  { question: 'x', options: [{ label: 'only one' }] },
], risks: ['The migration is not reversible'] });

function repo() {
  const home = mkdtempSync(join(tmpdir(), 'dry-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs: [job] }));
  writeFileSync(join(root, 'a.txt'), 'one'+String.fromCharCode(10));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: root });
  g('init', '-q', '-b', 'dev'); g('config', 'user.email', 't@e.test'); g('config', 'user.name', 'T'); g('add', '-A'); g('commit', '-q', '-m', 'start');
  return { home, root, done: () => rmSync(home, { recursive: true, force: true }) };
}
const seams = (text: string, seen: string[] = []): AgentSeams => ({ ...realSeams, finding: async () => ({ found: true, text: '', task: job.prompt }), agent: async (p) => { seen.push(p); return { code: 0, text }; } });

test('the answer is read as data: a question with one option is dropped, a bad recommendation becomes the first, a broken answer fails', () => {
  const p = parseDryRun(`Here you go: ${ANSWER} done`);
  assert.deepEqual(p.decisions.map((d) => d.id), ['d1', 'd2']);
  assert.equal(p.decisions[1]!.recommended, 0);
  assert.deepEqual(p.risks, ['The migration is not reversible']);
  assert.throws(() => parseDryRun('no json here'), /did not answer/);
  assert.throws(() => parseDryRun('{ nope }'), /not valid JSON/);
  assert.equal(parseDryRun('{"summary":"s","decisions":[]}').decisions.length, 0);
});

test('a dry run keeps what needs a person, answers are by option number or words, and the real run is told them as the owner\'s instruction', async () => {
  const r = repo();
  try {
    const d = { root: r.root, onecrew: [], store: null, home: r.home, now: () => NOW };
    const seen: string[] = [];
    const run = await dryRun(job, d, seams(ANSWER, seen));
    assert.match(seen[0]!, /Change no file/);
    assert.match(seen[0]!, /without stopping/);
    assert.equal(open(run).length, 2);
    assert.equal(decide(d, 'mover', 'd1', '2'), 'No, update callers');
    assert.equal(decide(d, 'mover', 'd2', 'rename it to invoices, in a second step'), 'rename it to invoices, in a second step');
    assert.throws(() => decide(d, 'mover', 'zz', '1'), /no decision zz/);
    assert.equal(open(readDryRun(d, 'mover')).length, 0);
    assert.match(decisionsBlock(d, 'mover'), /Decisions the job owner made ahead of time[\s\S]*Keep the old import path working\? Answer: No, update callers/);

    const prompts: string[] = [];
    const real: AgentSeams = { ...seams(''), agent: async (p, dir) => { prompts.push(p); writeFileSync(join(dir, 'x.txt'), 'x'); return { code: 0 }; }, checks: async () => true, proposal: () => ({ url: 'u' }), deliver: () => ({}) };
    await runAgentJob({ ...job, mode: 'branch' }, d, real);
    assert.match(prompts[0]!, /<task>[\s\S]*move the billing code[\s\S]*Answer: No, update callers[\s\S]*<\/task>/, 'in the owner\'s instruction, not in the data');
  } finally { r.done(); }
});

test('"decide for me" takes the recommendations, an unanswered decision is left to the agent to decide and log, and a dry run again keeps earlier answers', async () => {
  const r = repo();
  try {
    const d = { root: r.root, onecrew: [], store: null, home: r.home, now: () => NOW };
    await dryRun(job, d, seams(ANSWER));
    decide(d, 'mover', 'd1', '2');
    assert.match(decisionsBlock(d, 'mover'), /Not decided by the owner\. Do not stop to ask: take the recommendation[\s\S]*Rename the table\? \(recommended: Keep the name\)/);
    assert.equal(acceptRecommended(d, 'mover'), 1);
    assert.equal(readDryRun(d, 'mover')!.answers.d2, 'Keep the name');
    const again = await dryRun(job, d, seams(ANSWER));
    assert.equal(again.answers.d1, 'No, update callers', 'kept');
    const narrower = await dryRun(job, d, seams(JSON.stringify({ summary: 's', decisions: [{ id: 'd1', question: 'Keep?', options: [{ label: 'a' }, { label: 'b' }], recommended: 1 }] })));
    assert.deepEqual(Object.keys(narrower.answers), ['d1'], 'an answer to a question no longer asked is dropped');
    await assert.rejects(dryRun(job, d, { ...seams(ANSWER), agent: async () => ({ code: 75, waitUntil: NOW + 3_600_000 }) }), /at its limit until/);
    await assert.rejects(dryRun(job, d, { ...seams(ANSWER), finding: async () => ({ found: false, text: 'issue #9 is closed' }) }), /nothing to dry run: issue #9 is closed/);
  } finally { r.done(); }
});

test('the commands: decisions lists the options and how to answer, decide answers, and the job screen says how many wait', async () => {
  const r = repo();
  try {
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), onecrew: [], home: r.home };
    assert.equal(await scheduleCommand(['decisions'], r.root, io), 0);
    assert.match(out.join('\n'), /No job is waiting for a decision/);
    const d = { root: r.root, onecrew: [], store: null, home: r.home, now: () => NOW };
    await dryRun(job, d, seams(ANSWER));
    out.length = 0;
    assert.equal(await scheduleCommand(['decisions', 'mover'], r.root, io), 0);
    const text = out.join('\n');
    assert.match(text, /\? d1 {2}Keep the old import path working\?/);
    assert.match(text, /1\. Yes, re-export {2}\(recommended\): no caller changes/);
    assert.match(text, /answer: onecrew schedule decide mover d1/);
    assert.match(text, /risk: The migration is not reversible/);
    assert.match(overview(r.root, r.home, NOW).jobs[0]!.status, /2 decision\(s\) for you/);
    out.length = 0;
    await scheduleCommand(['decide', 'mover', 'd1', '1'], r.root, io);
    await scheduleCommand(['decide', 'mover', '--recommended'], r.root, io);
    assert.match(out.join('\n'), /d1: Yes, re-export[\s\S]*Took the recommendation for 1 decision/);
    assert.match(out.join('\n'), /All answered\. The next run of mover is told these/);
    assert.equal(await scheduleCommand(['decide', 'nope', 'd1', '1'], r.root, io), 2);
  } finally { r.done(); }
});
