import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { scheduleCommand } from '../src/core/schedule/cli.ts';
import { validate, type Job } from '../src/core/schedule/schedule.ts';
import { BUILT_IN, findTemplate, listTemplates, removeTemplate, saveTemplate, templateOf } from '../src/core/schedule/templates.ts';

function ws() {
  const home = mkdtempSync(join(tmpdir(), 'tmpl-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  const out: string[] = [];
  const io = { out: (t: string) => out.push(t), onecrew: [], home };
  const jobs = (): Job[] => (JSON.parse(readFileSync(join(root, '.onecrew', 'schedule.json'), 'utf8')) as { jobs: Job[] }).jobs;
  return { home, root, out, io, jobs, done: () => rmSync(home, { recursive: true, force: true }) };
}

test('every built-in template is a valid agent job once it has a name and a time', () => {
  for (const [name, t] of Object.entries(BUILT_IN)) {
    const { description, ...rest } = t;
    assert.ok(description, `${name} says what it is for`);
    assert.doesNotMatch(JSON.stringify(rest), /bin\/onecrew\.js/, `${name} runs in a repository that is not onecrew's own`);
    const needsSource = !rest.fromCheck && !rest.files && !rest.item && !rest.issues && !rest.prompt;
    const job = { id: 'x', at: 'daily 02:00', ...rest, ...(needsSource ? { prompt: 'a placeholder source' } : {}) } as Job;
    const v = validate({ version: 1, jobs: [job] });
    assert.equal(v.ok, true, `${name}: ${v.ok ? '' : v.problems.join('; ')}`);
  }
});

test('a job is added from a template, with anything changed by a flag, and the template itself is not changed', async () => {
  const w = ws();
  try {
    assert.equal(await scheduleCommand(['add', 'nightly', '--template', 'fix-audit-findings', '--at', 'daily 02:00', '--budget', '4', '--implement-with', 'sonnet@work|sonnet@home'], w.root, w.io), 0);
    const [job] = w.jobs();
    assert.equal(job!.fromCheck, 'audit', 'from the template');
    assert.equal(job!.mode, 'propose', 'from the template');
    assert.equal(job!.budgetUsd, 4, 'the flag wins');
    assert.deepEqual(job!.routes, { implement: [{ model: 'sonnet', account: 'work' }, { model: 'sonnet', account: 'home' }] });
    assert.equal((job as unknown as { description?: string }).description, undefined, 'the description stays with the template');
    assert.equal(BUILT_IN['fix-audit-findings']!.budgetUsd, 2);
    w.out.length = 0;
    assert.equal(await scheduleCommand(['add', 'bad', '--template', 'nope', '--at', 'daily 02:00'], w.root, w.io), 2);
    assert.match(w.out.join(' '), /no template named nope\. Templates: .*fix-audit-findings/);
    w.out.length = 0;
    assert.equal(await scheduleCommand(['add', 'nosrc', '--template', 'issue-fixer', '--at', 'daily 02:00'], w.root, w.io), 2);
    assert.match(w.out.join(' '), /needs something to work from/, 'a template without a source asks for one: --issue 12');
    assert.equal(await scheduleCommand(['add', 'issues', '--template', 'issue-fixer', '--issue', '12,15', '--at', 'daily 02:00'], w.root, w.io), 0);
    assert.deepEqual(w.jobs().find((j) => j.id === 'issues')!.issues, [12, 15]);
  } finally { w.done(); }
});

test('a job can be saved as a template for the repository or for the person; the repository wins, and a user template is there in every repository', async () => {
  const w = ws();
  try {
    assert.equal(await scheduleCommand(['add', 'mine', '--agent', 'claude', '--prompt', 'tidy', '--budget', '3', '--at', 'daily 02:00', '--mode', 'branch', '--fallback', 'codex', '--save-as', 'tidy-branch', '--description', 'Tidy on a branch'], w.root, w.io), 0);
    const found = findTemplate(w.root, 'tidy-branch', w.home)!;
    assert.equal(found.scope, 'repo');
    assert.deepEqual([found.template.mode, found.template.fallback, found.template.description], ['branch', [{ provider: 'codex' }], 'Tidy on a branch']);
    assert.equal('id' in found.template || 'at' in found.template, false, 'no name and no time in a template');

    assert.equal(await scheduleCommand(['template', 'save', 'personal', '--from', 'mine', '--scope', 'user'], w.root, w.io), 0);
    const other = join(w.home, 'other-repo');
    mkdirSync(join(other, '.onecrew'), { recursive: true });
    assert.equal(findTemplate(other, 'personal', w.home)!.scope, 'user', 'every repository of the person');
    assert.equal(findTemplate(other, 'tidy-branch', w.home), undefined, 'a repository template stays with the repository');

    saveTemplate(w.root, 'personal', { description: 'the repository version', mode: 'report' }, 'repo', w.home);
    assert.equal(findTemplate(w.root, 'personal', w.home)!.template.description, 'the repository version', 'the nearest wins');
    assert.equal(findTemplate(w.root, 'fix-audit-findings', w.home)!.scope, 'built-in');

    w.out.length = 0;
    assert.equal(await scheduleCommand(['template', 'list'], w.root, w.io), 0);
    assert.match(w.out.join('\n'), /fix-audit-findings +built-in[\s\S]*personal +repo +the repository version[\s\S]*tidy-branch +repo +Tidy on a branch/);
    w.out.length = 0;
    assert.equal(await scheduleCommand(['template', 'show', 'tidy-branch'], w.root, w.io), 0);
    assert.equal((JSON.parse(w.out.join('')) as { mode: string }).mode, 'branch');

    assert.equal(await scheduleCommand(['template', 'delete', 'tidy-branch'], w.root, w.io), 0);
    assert.equal(findTemplate(w.root, 'tidy-branch', w.home), undefined);
    w.out.length = 0;
    assert.equal(await scheduleCommand(['template', 'delete', 'fix-audit-findings'], w.root, w.io), 2);
    assert.match(w.out.join(' '), /built-in templates cannot be deleted/);
    assert.equal(removeTemplate(w.root, 'nothing', 'repo', w.home), false);
    assert.ok(listTemplates(w.root, w.home).length >= Object.keys(BUILT_IN).length);
    assert.throws(() => saveTemplate(w.root, 'Bad Name', {}, 'repo', w.home), /lowercase letters, digits and dashes/);
  } finally { w.done(); }
});

test('what a template keeps: the settings, not the name, the time, the pause or the run state', () => {
  const t = templateOf({ id: 'a', check: 'agent', agent: 'claude', at: 'daily 02:00', paused: true, prompt: 'x', budgetUsd: 1, lastRun: 5 } as unknown as Job, 'd');
  assert.deepEqual(t, { description: 'd', check: 'agent', agent: 'claude', prompt: 'x', budgetUsd: 1 });
});
