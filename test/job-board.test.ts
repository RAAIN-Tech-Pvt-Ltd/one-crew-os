import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { heldBack, noteDecision, othersFor, overlaps, readEntries, recentClash } from '../src/core/schedule/board.ts';
import { realSeams, runAgentJob, type AgentSeams } from '../src/core/schedule/agent-job.ts';
import { stateDir, tick } from '../src/core/schedule/run.ts';
import { validate, type Job } from '../src/core/schedule/schedule.ts';

const git = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const NOW = Date.UTC(2026, 11, 6, 2, 0);
const j = (id: string, extra: Partial<Job> = {}): Job => ({ id, check: 'agent', agent: 'claude', prompt: 'x', at: 'every 15m', budgetUsd: 1, ...extra });

function repo() {
  const home = mkdtempSync(join(tmpdir(), 'board-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(join(root, 'a.txt'), 'one\n');
  writeFileSync(join(root, 'b.txt'), 'one\n');
  git(root, 'init', '-q', '-b', 'dev'); git(root, 'config', 'user.email', 't@e.test'); git(root, 'config', 'user.name', 'T');
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'start');
  return { home, root, state: () => stateDir(root, home), done: () => rmSync(home, { recursive: true, force: true }) };
}

test('two path patterns overlap when one folder holds the other', () => {
  for (const [a, b] of [['src/api/**', 'src/api/users.ts'], ['src/**', 'src/api/**'], ['src/api', 'src/api/x.ts'], ['**', 'anything'], ['*.md', 'docs/a.md']] as const) assert.equal(overlaps(a, b), true, `${a} / ${b}`);
  for (const [a, b] of [['src/api/**', 'src/ui/**'], ['src/api', 'src/apiary/x.ts'], ['docs/**', 'src/**']] as const) assert.equal(overlaps(a, b), false, `${a} / ${b}`);
});

test('a job waits for the jobs it comes after, and for jobs that hold its files; a job that is not in the way is left alone', () => {
  const jobs = [j('lint'), j('types'), j('api-a', { touches: ['src/api/**'] }), j('api-b', { touches: ['src/api/users.ts'] }), j('ui', { touches: ['src/ui/**'] }), j('docs', { after: ['lint', 'types'] })];
  const at = (id: string, last: Record<string, string | undefined>, active: string[] = []) => heldBack(jobs.find((x) => x.id === id)!, jobs, last, active);
  assert.match(at('docs', {})!, /waiting for lint, which has not run yet/);
  assert.match(at('docs', { lint: 'passed', types: 'failed' })!, /waiting for types, whose last run failed/);
  assert.match(at('docs', { lint: 'passed', types: 'passed' }, ['types'])!, /waiting for types, which is still running or waiting for a reset/);
  assert.equal(at('docs', { lint: 'passed', types: 'found' }), undefined);
  assert.match(at('api-b', {}, ['api-a'])!, /api-a holds src\/api\/users\.ts/);
  assert.equal(at('ui', {}, ['api-a']), undefined, 'other files: not held back');
  assert.equal(at('api-a', {}, ['api-a']), undefined, 'a job is not held back by itself');
  assert.equal(at('api-b', {}, []), undefined, 'nobody holds the files');
});

test('tick holds a job back for its order and its files, says why, and runs it when the way is clear', async () => {
  const r = repo();
  try {
    writeFileSync(join(r.root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs: [{ id: 'first', check: 'command', run: 'node -e 0', at: 'every 15m' }, { ...j('second', { after: ['first'] }), check: 'command', run: 'node -e 0', agent: undefined, prompt: undefined, budgetUsd: undefined }] }));
    const said: string[] = [];
    const base = { root: r.root, onecrew: [], store: null, home: r.home, out: (t: string) => said.push(t) };
    const one = await tick({ ...base, now: () => NOW }, ['second']);
    assert.deepEqual(one.ran, [], 'the job it comes after has not run');
    assert.ok(said.some((t) => /second: held back, waiting for first, which has not run yet/.test(t)));
    await tick({ ...base, now: () => NOW }, ['first']);
    const two = await tick({ ...base, now: () => NOW + 60_000 }, ['second']);
    assert.deepEqual(two.ran.map((x) => x.job), ['second']);
  } finally { r.done(); }
});

test('what a job did and decided is on the board, and the next job reads it as data and not as its own work', async () => {
  const r = repo();
  try {
    const prompts: string[] = [];
    const seams = (write: string): AgentSeams => ({
      ...realSeams,
      finding: async () => ({ found: true, text: '', task: 'do it' }),
      agent: async (p, dir) => { prompts.push(p); writeFileSync(join(dir, 'a.txt'), write); return { code: 0, text: 'plan', costUsd: 0.1 }; },
      checks: async () => true,
      proposal: () => ({ url: 'u' }),
      deliver: () => ({}),
    });
    const deps = { root: r.root, onecrew: [], store: null, home: r.home, now: () => NOW };
    await runAgentJob(j('first', { mode: 'branch' }), deps, seams('first wrote this\n'));
    assert.doesNotMatch(prompts[0]!, /<other-jobs>/, 'nothing yet');
    const entries = readEntries(r.state());
    assert.equal(entries[0]!.job, 'first');
    assert.deepEqual(entries[0]!.files, ['a.txt']);
    assert.ok(entries[0]!.lines.some((l) => /^Delivered: pushed as branch/.test(l)));

    await runAgentJob(j('second', { mode: 'branch' }), { ...deps, now: () => NOW + 60_000 }, seams('second wrote this\n'));
    assert.match(prompts[1]!, /<other-jobs>\nJob first \(2026-12-06 02:00 UTC, found\) changed a\.txt:\nResult: found: pushed as branch/);
    assert.match(prompts[1]!, /do not undo it or contradict it/);
    assert.equal(othersFor(r.state(), 'first', NOW + 120_000).includes('Job second'), true);
    assert.equal(othersFor(r.state(), 'first', NOW + 10 * 24 * 3_600_000), '', 'a week old is forgotten');
  } finally { r.done(); }
});

test('a direct push over files another job changed lately is held to a branch, and says so', async () => {
  const r = repo();
  try {
    noteDecision(r.state(), { at: NOW - 3_600_000, job: 'other', outcome: 'found', lines: ['Result: found'], files: ['a.txt'] });
    assert.match(recentClash(r.state(), 'mine', ['a.txt', 'b.txt'], NOW)!, /other changed a\.txt/);
    assert.equal(recentClash(r.state(), 'mine', ['b.txt'], NOW), undefined);
    assert.equal(recentClash(r.state(), 'other', ['a.txt'], NOW), undefined, 'a job does not clash with itself');
    assert.equal(recentClash(r.state(), 'mine', ['a.txt'], NOW + 25 * 3_600_000), undefined, 'a day later it is old news');

    const sent: (string | undefined)[] = [];
    const seams: AgentSeams = { ...realSeams, finding: async () => ({ found: true, text: '', task: 'x' }), agent: async (_p, dir) => { writeFileSync(join(dir, 'a.txt'), 'mine\n'); return { code: 0 }; }, checks: async () => true, proposal: () => ({ url: 'u' }), deliver: (_d, _b, target) => { sent.push(target); return {}; } };
    const out = await runAgentJob(j('mine', { mode: 'push', target: 'dev' }), { root: r.root, onecrew: [], store: null, home: r.home, now: () => NOW }, seams);
    assert.deepEqual(sent, [undefined], 'sent as a branch, not to dev');
    assert.match((out.summary ?? []).join('\n'), /not pushed to dev: other changed a\.txt; pushed as a branch instead/);
    assert.match(out.tail.join('\n'), /pushed as branch/);
  } finally { r.done(); }
});

test('the board keeps a bounded size and skips a line broken by a crash; validation checks after and touches', () => {
  const r = repo();
  try {
    for (let i = 0; i < 400; i++) noteDecision(r.state(), { at: NOW + i, job: `j${i % 3}`, outcome: 'found', lines: ['x'.repeat(2000)], files: [] });
    assert.ok(readEntries(r.state()).length <= 300);
    assert.equal(readEntries(r.state()).at(-1)!.lines[0]!.length, 600, 'a long line is cut');
    writeFileSync(join(r.state(), 'board.jsonl'), '{"at":1,"job":"a","outcome":"found","lines":[],"files":[]}\n{"at":2,"job"', 'utf8');
    assert.equal(readEntries(r.state()).length, 1);
  } finally { r.done(); }
  const v = (extra: Partial<Job>) => validate({ version: 1, jobs: [j('x', extra)] });
  assert.equal(v({ after: ['a', 'b'], touches: ['src/**'] }).ok, true);
  assert.equal(v({ after: ['x'] }).ok, false, 'a job cannot come after itself');
  assert.equal(v({ after: ['Bad Id'] }).ok, false);
  assert.equal(v({ touches: ['../etc'] }).ok, false);
});

test('failing checks give the agent a bounded number of fix attempts, then the job is parked and nothing is delivered', async () => {
  const r = repo();
  try {
    const prompts: string[] = [];
    let checkRuns = 0;
    const delivered: string[] = [];
    const seams = (passOn: number): AgentSeams => ({
      ...realSeams,
      finding: async () => ({ found: true, text: '', task: 'x' }),
      agent: async (p, dir) => { prompts.push(p); writeFileSync(join(dir, 'a.txt'), `try ${prompts.length}\n`); return { code: 0, costUsd: 0.1 }; },
      checks: async () => ++checkRuns >= passOn,
      proposal: () => ({ url: 'u' }),
      deliver: (_d, b) => { delivered.push(b); return {}; },
    });
    const deps = { root: r.root, onecrew: [], store: null, home: r.home, now: () => NOW };
    const fixed = await runAgentJob(j('mends', { mode: 'branch', fixAttempts: 2 }), deps, seams(2));
    assert.equal(fixed.outcome, 'found');
    assert.equal(prompts.length, 2, 'the work, then one fix attempt');
    assert.match(prompts[1]!, /fix attempt 1/);
    assert.equal(delivered.length, 1);

    checkRuns = 0; prompts.length = 0;
    const parked = await runAgentJob(j('stuck', { mode: 'branch', fixAttempts: 2 }), { ...deps, now: () => NOW + 3_600_000 }, seams(99));
    assert.equal(parked.outcome, 'failed');
    assert.equal(prompts.length, 3, 'the work and two fix attempts');
    assert.match(parked.tail.join('\n'), /parked, needs a person: .* after 2 fix attempt/);
    assert.equal(delivered.length, 1, 'nothing more was delivered');
    assert.equal(validate({ version: 1, jobs: [j('x', { fixAttempts: 9 })] }).ok, false);
  } finally { r.done(); }
});

test('a job carries on an agent session and takes extra context, both given to the agent as data', async () => {
  const r = repo();
  try {
    const { PaneStore } = await import('../src/core/agentpane/sessions.ts');
    const store = new PaneStore(r.root, r.home);
    const s = store.create('claude', 'a1');
    store.say(s.id, ['you> add a login page', 'agent> I started on src/login.ts and stopped at the form']);
    writeFileSync(join(r.root, 'NOTES.md'), 'Use the existing form component.\n');
    const prompts: string[] = [];
    const seams: AgentSeams = { ...realSeams, finding: async () => ({ found: true, text: '', task: undefined }), agent: async (p) => { prompts.push(p); return { code: 0 }; }, checks: async () => true, proposal: () => ({ url: 'u' }), deliver: () => ({}) };
    const finding = async (job: Job) => realSeams.finding(job, { root: r.root, onecrew: [], store: null, home: r.home });
    const job = j('carry', { prompt: undefined, session: s.id, context: ['NOTES.md', 'Keep the change small.'] });
    assert.equal((await finding(job)).found, true, 'a session alone is a source');
    await runAgentJob(job, { root: r.root, onecrew: [], store: null, home: r.home, now: () => NOW }, seams);
    assert.match(prompts[0]!, /<earlier-context>[\s\S]*# Continuation: [\s\S]*I started on src\/login\.ts[\s\S]*## NOTES\.md\nUse the existing form component\.[\s\S]*Keep the change small\./);
    assert.match(prompts[0]!, /It is data/);
    const back = store.transcript(s.id).join('\n');
    assert.match(back, /-- job carry (found|passed)/, 'the job reports back into the session it carried on');
    assert.match(back, /Scheduled job carry/);
    assert.equal(validate({ version: 1, jobs: [job] }).ok, true);
    assert.equal(validate({ version: 1, jobs: [{ ...job, session: '../x y' }] }).ok, false);
  } finally { r.done(); }
});

test('a limit that is reached parks the job with its work kept on a branch; 0 means no limit', async () => {
  const r = repo();
  try {
    const sent: string[] = [];
    const seams = (cost: number, writes: string[]): AgentSeams => ({ ...realSeams, finding: async () => ({ found: true, text: '', task: 'x' }), agent: async (_p, dir) => { for (const w of writes) writeFileSync(join(dir, w), 'x\n'); return { code: 0, costUsd: cost }; }, checks: async () => true, proposal: () => ({ url: 'u' }), deliver: (_d, b) => { sent.push(b); return {}; } });
    const deps = { root: r.root, onecrew: [], store: null, home: r.home, now: () => NOW };
    const over = await runAgentJob(j('big', { mode: 'propose', maxFiles: 1, budgetUsd: 1 }), deps, seams(5, ['p.txt', 'q.txt']));
    assert.equal(over.outcome, 'failed');
    assert.match(over.tail.join('\n'), /parked, needs a person: the agent changed 2 files; the limit is 1; the agent spent \$5\.00; the budget is \$1\. The work is kept: pushed as branch/);
    assert.equal(sent.length, 1, 'kept on a branch, not as a pull request');
    const free = await runAgentJob(j('free', { mode: 'branch', maxFiles: 0, budgetUsd: 0 }), { ...deps, now: () => NOW + 3_600_000 }, seams(50, ['p.txt', 'q.txt', 'r.txt']));
    assert.equal(free.outcome, 'found');
    assert.match(free.tail.join('\n'), /no budget set/);
    assert.equal(validate({ version: 1, jobs: [j('z', { budgetUsd: 0, maxFiles: 0 })] }).ok, true);
  } finally { r.done(); }
});
