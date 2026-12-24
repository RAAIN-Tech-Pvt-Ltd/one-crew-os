import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { decide } from '../src/core/schedule/autonomy.ts';
import { agentPrompt, readWaiting, runAgentJob, type AgentSeams } from '../src/core/schedule/agent-job.ts';
import { scheduleCommand } from '../src/core/schedule/cli.ts';
import { parseRoute, showRoute } from '../src/core/routing/route.ts';
import { routeFor } from '../src/core/schedule/routes.ts';
import { validate, type Job } from '../src/core/schedule/schedule.ts';

const git = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
function repo() {
  const home = mkdtempSync(join(tmpdir(), 'stages-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(join(root, 'a.txt'), 'one\n');
  git(root, 'init', '-q'); git(root, 'config', 'user.email', 't@e.test'); git(root, 'config', 'user.name', 'T');
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'start');
  return { home, root, done: () => rmSync(home, { recursive: true, force: true }) };
}
const deps = (r: { root: string; home: string }) => ({ root: r.root, onecrew: [], store: null, home: r.home, now: () => Date.UTC(2026, 11, 6, 2, 0) });
const job: Job = { id: 'multi', check: 'agent', agent: 'claude', fromCheck: 'audit', at: 'daily 02:00', budgetUsd: 5, mode: 'report', routes: { plan: { model: 'opus', account: 'one' }, implement: { model: 'sonnet' }, review: { provider: 'codex' } } };

test('a route is provider:model@account with every part optional, and a stage takes the job defaults for what it leaves out', () => {
  assert.deepEqual(parseRoute('opus'), { model: 'opus' });
  assert.deepEqual(parseRoute('claude'), { provider: 'claude' });
  assert.deepEqual(parseRoute('claude:sonnet@work'), { provider: 'claude', model: 'sonnet', account: 'work' });
  assert.deepEqual(parseRoute('@two'), { account: 'two' });
  assert.deepEqual(parseRoute(':opus'), { model: 'opus' });
  for (const bad of ['a@b@c', 'x:y:z', 'bad name', 'llama:big', '@']) assert.throws(() => parseRoute(bad), /is not a route|is not a provider/, bad);
  assert.equal(showRoute({ provider: 'claude', model: 'opus', account: 'one' }), 'claude:opus@one');
  assert.equal(showRoute({}), 'automatic');
  const j = { agent: 'claude', account: 'main', model: 'haiku', routes: { plan: { model: 'opus' }, review: { provider: 'codex', account: 'other' } } };
  assert.deepEqual(routeFor(j, 'plan'), { provider: 'claude', account: 'main', model: 'opus' });
  assert.deepEqual(routeFor(j, 'implement'), { provider: 'claude', account: 'main', model: 'haiku' });
  assert.deepEqual(routeFor(j, 'review'), { provider: 'codex', account: 'other', model: 'haiku' });
  assert.deepEqual(routeFor({ agent: 'any' }, 'implement'), {}, 'any provider, any account, any model: all automatic');
});

test('a plan or review stage only reads: every change is refused whatever the autonomy', () => {
  for (const autonomy of ['ask', 'guarded', 'autonomous'] as const) {
    assert.deepEqual((['low', 'medium', 'high'] as const).map((t) => decide({ autonomy, autoApprove: true, readOnly: true }, t)), ['allow', 'refuse', 'refuse'], autonomy);
  }
});

test('the plan is made first by its own route and handed to the implementation; the review reads the change by its own route; each stage is named in the summary', async () => {
  const r = repo();
  try {
    const seen: { stage: string; prompt: string }[] = [];
    const seams: AgentSeams = {
      finding: async () => ({ found: true, text: 'lint: a.txt' }),
      git: (args, cwd) => { try { return { code: 0, out: execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; } catch (e) { return { code: 1, out: String((e as Error).message) }; } },
      agent: async (prompt, dir, _m, _d, j, stage = 'implement') => {
        seen.push({ stage, prompt });
        const route = routeFor(j, stage);
        if (stage === 'plan') { writeFileSync(join(dir, 'stray.txt'), 'a planner must not leave this'); return { code: 0, text: '1. fix a.txt\n2. run the checks', account: route.account ?? 'auto', model: route.model, costUsd: 0.5 }; }
        if (stage === 'implement') { writeFileSync(join(dir, 'a.txt'), 'two\n'); return { code: 0, account: 'b', model: route.model, costUsd: 0.25 }; }
        return { code: 0, text: 'Looks right. No tests were added.', account: 'c', model: 'gpt', costUsd: 0.1 };
      },
      checks: async () => true,
      proposal: () => ({ url: 'https://example.test/pr/1' }),
      deliver: () => ({}),
    };
    const out = await runAgentJob(job, deps(r), seams);
    assert.deepEqual(seen.map((s) => s.stage), ['plan', 'implement', 'review']);
    assert.match(seen[0]!.prompt, /Do not change any file\. Write the plan/);
    assert.match(seen[1]!.prompt, /<plan>\n1\. fix a\.txt\n2\. run the checks\n<\/plan>/);
    assert.match(seen[2]!.prompt, /<diff>[\s\S]*\+two[\s\S]*<\/diff>/, 'the review reads the change');
    const text = (out.summary ?? []).join('\n');
    assert.match(text, /Stages: plan with opus on account one; implement with sonnet on account b; review with gpt on account c/);
    assert.match(text, /Plan:\n1\. fix a\.txt/);
    assert.match(text, /Review:\nLooks right/);
    assert.match(out.tail.join('\n'), /spent \$0\.85 of \$5/, 'the stages are added together against one budget');
    assert.ok(!existsSync(join(r.home, 'stray.txt')));
    assert.equal(git(r.root, 'worktree', 'list').split('\n').length, 1, 'nothing is left behind');
  } finally { r.done(); }
});

test('a plan is kept when the run waits, so it is not made again; the budget covers every stage', async () => {
  const r = repo();
  try {
    let plans = 0;
    let impl = 0;
    const base = (waitFirst: boolean): AgentSeams => ({
      finding: async () => ({ found: true, text: 'x' }),
      git: (args, cwd) => { try { return { code: 0, out: execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; } catch (e) { return { code: 1, out: String((e as Error).message) }; } },
      agent: async (_p, dir, _m, _d, _j, stage = 'implement') => {
        if (stage === 'plan') { plans++; return { code: 0, text: 'the plan', costUsd: 4.9 }; }
        impl++;
        if (waitFirst && impl === 1) return { code: 75, waitUntil: Date.UTC(2026, 11, 6, 5, 0), note: 'every connected account is at its limit' };
        writeFileSync(join(dir, 'a.txt'), 'two\n');
        return { code: 0, costUsd: 0.5 };
      },
      checks: async () => true,
      proposal: () => ({ url: 'u' }),
      deliver: () => ({}),
    });
    const j: Job = { ...job, routes: { plan: { model: 'opus' } } };
    const first = await runAgentJob(j, deps(r), base(true));
    assert.equal(first.outcome, 'waiting');
    const saved = Object.values(readWaiting(deps(r)))[0]!;
    assert.equal(saved.plan, 'the plan');
    const second = await runAgentJob(j, deps(r), base(true), saved);
    assert.equal(plans, 1, 'the plan was not made again');
    assert.equal(second.outcome, 'failed', 'the plan cost $4.90 and the implementation $0.50 against a $5 budget');
    assert.match(second.tail.join('\n'), /the budget is \$5/);
  } finally { r.done(); }
});

test('the prompt of an implementation names the plan, and schedule add takes routes, defaults and a done-when command', async () => {
  assert.match(agentPrompt(job, 'f', undefined, 'step one'), /Follow it, and say where you had to depart from it[\s\S]*<plan>\nstep one\n<\/plan>/);
  const r = repo();
  try {
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), onecrew: [], home: r.home };
    assert.equal(await scheduleCommand(['add', 'j', '--agent', 'claude', '--prompt', 'do it', '--budget', '3', '--at', 'daily 02:00', '--plan-with', 'opus@one', '--implement-with', 'sonnet', '--account', 'main', '--verify', 'npm test'], r.root, io), 0);
    assert.match(out.join(' '), /plan: opus@one, implement: sonnet@main, review: @main; done only when `npm test` passes/);
    out.length = 0;
    assert.equal(await scheduleCommand(['add', 'k', '--agent', 'claude', '--prompt', 'do it', '--budget', '3', '--at', 'daily 02:00', '--plan-with', 'llama:big'], r.root, io), 2);
    assert.match(out.join(' '), /"llama" is not a provider/);
    assert.equal(validate({ version: 1, jobs: [{ ...job, routes: { design: {} } }] as never }).ok, false);
    assert.equal(validate({ version: 1, jobs: [{ ...job, model: 'bad name' }] }).ok, false);
  } finally { r.done(); }
});
