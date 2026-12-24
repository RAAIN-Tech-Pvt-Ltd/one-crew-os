import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { realSeams, runAgentJob, type AgentSeams } from '../src/core/schedule/agent-job.ts';
import { parseDryRun } from '../src/core/schedule/dryrun.ts';
import { whereIs } from '../src/core/schedule/repos.ts';
import { validate, type Job } from '../src/core/schedule/schedule.ts';

function git(cwd: string, ...a: string[]): void { execFileSync('git', a, { cwd }); }
function repo(path: string): void {
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'a.txt'), 'one\n');
  git(path, 'init', '-q', '-b', 'dev'); git(path, 'config', 'user.email', 't@e.test'); git(path, 'config', 'user.name', 'T');
  git(path, 'add', '-A'); git(path, 'commit', '-q', '-m', 'start');
}

test('a repository is a GitHub name, a URL or a local clone, and anything else fails loudly', () => {
  const home = mkdtempSync(join(tmpdir(), 'repos-'));
  try {
    repo(join(home, 'app')); repo(join(home, 'visuals'));
    const root = join(home, 'app');
    assert.deepEqual(whereIs('RAAIN/website', root), { remote: true, url: 'https://github.com/RAAIN/website.git' });
    assert.deepEqual(whereIs('github:RAAIN/website', root), { remote: true, url: 'https://github.com/RAAIN/website.git' });
    assert.deepEqual(whereIs('https://example.com/x.git', root), { remote: true, url: 'https://example.com/x.git' });
    assert.deepEqual(whereIs('visuals', root), { remote: false, path: join(home, 'visuals') });
    assert.throws(() => whereIs('nowhere', root), /is not a git repository on this machine/);
    assert.equal(validate({ version: 1, jobs: [{ id: 'j', check: 'agent', agent: 'claude', prompt: 'x', at: 'daily 02:00', repos: ['a b'] }] as Job[] }).ok, false);
    const good = validate({ version: 1, jobs: [{ id: 'j', check: 'agent', agent: 'claude', prompt: 'x', at: 'daily 02:00', budgetUsd: 1, repo: 'RAAIN/app', repos: ['RAAIN/visuals'] }] as Job[] });
    assert.equal(good.ok, true, good.ok ? '' : good.problems.join('; '));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a job changes another repository too: its own branch there, the agent told where it is, and nothing left behind', async () => {
  const home = mkdtempSync(join(tmpdir(), 'repos-'));
  try {
    repo(join(home, 'app')); repo(join(home, 'visuals'));
    const root = join(home, 'app');
    mkdirSync(join(root, '.onecrew'), { recursive: true });
    const job: Job = { id: 'sync', check: 'agent', agent: 'claude', prompt: 'update the docs in both', at: 'daily 02:00', mode: 'branch', unchecked: true, repos: ['visuals'] };
    const delivered: string[] = [];
    const prompts: string[] = [];
    const dirsGiven: (string[] | undefined)[] = [];
    const seams: AgentSeams = {
      ...realSeams,
      finding: async () => ({ found: true, text: '', task: job.prompt }),
      agent: async (p, dir, _m, _d, _j, _s, addDirs) => {
        prompts.push(p); dirsGiven.push(addDirs);
        writeFileSync(join(dir, 'main.txt'), 'm');
        writeFileSync(join(addDirs![0]!, 'v.txt'), 'v');
        return { code: 0 };
      },
      checks: async () => true,
      deliver: (dir, branch) => { delivered.push(`${dir}|${branch}`); return {}; },
    };
    const d = { root, onecrew: [], store: null, home, now: () => Date.UTC(2026, 11, 6, 2, 0) };
    const run = await runAgentJob(job, d, seams);
    assert.equal(run.outcome, 'found', run.tail.join('; '));
    assert.match(prompts[0]!, /also change these other repositories[\s\S]*visuals at /i);
    assert.equal(dirsGiven[0]!.length, 1);
    assert.equal(delivered.length, 2, 'the main repository and the other one each got their own branch');
    assert.match(run.tail.join('\n'), /visuals: pushed as branch onecrew\/sync-/);
    assert.equal(existsSync(dirsGiven[0]![0]!), false, 'the working copy is removed');
    const branches = execFileSync('git', ['branch', '--list', 'onecrew/*'], { cwd: join(home, 'visuals'), encoding: 'utf8' });
    assert.match(branches, /onecrew\/sync-/, 'the work is kept on a branch in the other repository');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the dry run gives a checklist in order: steps, their kinds, and the decision a person step belongs to', () => {
  const p = parseDryRun(JSON.stringify({ summary: 's', steps: [
    { title: 'Read the failing check', kind: 'technical', detail: 'npm test' },
    { title: 'Choose the import path', kind: 'human', decision: 'd1' },
    { title: 'Run the repository checks', kind: 'check' },
    { title: 'Open a draft pull request', kind: 'delivery', detail: 'needs gh login' },
    { title: 'bad kind', kind: 'magic' },
    { title: '' },
  ], decisions: [] }));
  assert.deepEqual(p.steps.map((s) => s.kind), ['technical', 'human', 'check', 'delivery', 'technical']);
  assert.equal(p.steps[1]!.decision, 'd1');
  assert.equal(p.steps[0]!.detail, 'npm test');
});
