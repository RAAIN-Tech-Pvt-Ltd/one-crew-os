// A run plan: nothing runs before approval, dependencies order the work, evidence completes a task, every later change says why.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PlanError, PlanStore, addTask, amendTask, approve, blockTask, checkGraph, complete, failTask, newPlan, quickPlan, removeTask, render, runPlanCommand, skipTask, start, view, type Ctx, type Plan } from '../src/core/runplan.ts';

let clock = Date.UTC(2026, 11, 4, 9);
const c: Ctx = { by: 'person', now: () => (clock += 60000) };
const agent: Ctx = { by: 'agent', now: c.now };
const throwsPlan = (fn: () => unknown, re: RegExp): void => assert.throws(fn, (e: Error) => e instanceof PlanError && re.test(e.message), String(re));

function draft(): Plan {
  let p = newPlan('Speed up the parser', { workItem: 'T-9', id: 'speed' }, c);
  p = addTask(p, { id: 'a', title: 'Profile it', validation: ['a flame graph exists'], priority: 'high' }, c);
  p = addTask(p, { id: 'b', title: 'Fix the hot loop', dependsOn: ['a'], files: ['src/parse.ts'], validation: ['bench is 2x faster'] }, c);
  p = addTask(p, { id: 'c', title: 'Update the docs', dependsOn: ['b'], priority: 'low' }, c);
  return p;
}

test('a plan holds structured tasks with every field, and names the work item it serves', () => {
  const p = draft();
  assert.equal(p.workItem, 'T-9');
  assert.deepEqual(Object.keys(p.tasks[1]!).sort(), ['dependsOn', 'description', 'evidence', 'files', 'id', 'objective', 'priority', 'status', 'title', 'validation']);
  assert.deepEqual(p.tasks.map((t) => t.status), ['pending', 'pending', 'pending']);
});

test('nothing runs before approval, and a plan with no tasks or a cycle cannot be approved', () => {
  const p = draft();
  throwsPlan(() => start(p, 'a', c), /not approved yet; nothing runs before approval/);
  throwsPlan(() => approve(newPlan('empty', {}, c), c), /no tasks to approve/);
  throwsPlan(() => amendTask(p, 'a', { dependsOn: ['b'] }, c), /dependency cycle: (a -> b -> a|b -> a -> b)/);
  const handEdited = JSON.parse(JSON.stringify(p)) as Plan; // a stored plan edited by hand
  handEdited.tasks[0]!.dependsOn = ['c'];
  throwsPlan(() => approve(handEdited, c), /dependency cycle/);
  throwsPlan(() => addTask(p, { id: 'z', title: 'x', dependsOn: ['nope'] }, c), /depends on 'nope', which is not in the plan/);
  throwsPlan(() => addTask(p, { id: 'z', title: 'x', dependsOn: ['z'] }, c), /depends on itself/);
  assert.equal(approve(p, c).state, 'approved');
});

test('before approval the person edits freely; afterwards every change needs a reason and is recorded', () => {
  let p = draft();
  p = amendTask(p, 'c', { title: 'Update docs and changelog' }, c);
  p = removeTask(p, 'c', c);
  assert.deepEqual(p.tasks.map((t) => t.id), ['a', 'b']);
  p = approve(p, c);
  throwsPlan(() => amendTask(p, 'b', { files: ['src/parse.ts', 'src/lex.ts'] }, agent), /already approved, so say why it changes/);
  throwsPlan(() => addTask(p, { title: 'More' }, agent), /say why it changes/);
  const changed = amendTask(p, 'b', { files: ['src/parse.ts', 'src/lex.ts'] }, agent, 'profiling showed the lexer is hot too');
  const last = changed.revisions.at(-1)!;
  assert.deepEqual([last.by, last.what, last.why], ['agent', 'changed b: files', 'profiling showed the lexer is hot too']);
  assert.ok(changed.revisions.every((r) => r.at && r.by && r.what && r.why), 'every revision names who, what, why and when');
  assert.deepEqual(p.tasks[1]!.files, ['src/parse.ts'], 'the original plan object is not mutated');
});

test('a task starts only when what it depends on is complete, one at a time, and the active, next and waiting tasks are always visible', () => {
  let p = approve(draft(), c);
  throwsPlan(() => start(p, 'b', c), /b waits for a/);
  let v = view(p);
  assert.deepEqual([v.active?.id, v.next.map((t) => t.id), v.waiting.map((t) => t.id)], [undefined, ['a'], ['b', 'c']]);
  p = start(p, 'a', c);
  throwsPlan(() => start(p, 'a', c), /a is in progress/);
  v = view(p);
  assert.deepEqual([v.active?.id, v.next.map((t) => t.id)], ['a', []]);
  assert.match(render(p).join('\n'), /NOW\s+a\s+Profile it[\s\S]*in progress\s+a[\s\S]*pending\s+b[\s\S]*after a/);
  p = complete(p, 'a', 'flame graph saved at perf/flame.svg', c);
  v = view(p);
  assert.deepEqual([v.next.map((t) => t.id), v.waiting.map((t) => t.id), v.done.map((t) => t.id)], [['b'], ['c'], ['a']]);
  assert.match(render(p).join('\n'), /NEXT\s+b/);
});

test('completing a task needs evidence; a failed or blocked task says why and can be started again', () => {
  let p = approve(draft(), c);
  p = start(p, 'a', c);
  throwsPlan(() => complete(p, 'a', '  ', c), /cannot be completed without evidence/);
  p = failTask(p, 'a', 'the profiler crashed on the large input', c);
  assert.equal(p.tasks[0]!.status, 'failed');
  assert.deepEqual(p.tasks[0]!.evidence, ['the profiler crashed on the large input']);
  p = start(p, 'a', c);
  p = blockTask(p, 'a', 'waiting for a bigger machine', c);
  assert.equal(p.tasks[0]!.status, 'blocked');
  throwsPlan(() => failTask(p, 'a', 'x', c), /a is blocked, not in progress/);
  p = start(p, 'a', c);
  assert.equal(complete(p, 'a', 'ran on the large input', c).tasks[0]!.status, 'completed');
});

test('a completed task is never edited, and a pending task with dependents is not removed', () => {
  let p = approve(draft(), c);
  p = complete(start(p, 'a', c), 'a', 'done', c);
  throwsPlan(() => amendTask(p, 'a', { title: 'Renamed' }, c, 'x'), /a is completed and is not edited; add a new task instead/);
  throwsPlan(() => removeTask(p, 'a', c, 'x'), /only a pending task is removed/);
  throwsPlan(() => removeTask(p, 'b', c, 'x'), /c depend on b; change them first/);
  throwsPlan(() => amendTask(p, 'b', {}, c, 'x'), /nothing to change in b/);
});

test('skipping needs a reason, counts as finished for what depends on it, and the plan finishes when every task is completed or skipped', () => {
  let p = approve(draft(), c);
  p = complete(start(p, 'a', c), 'a', 'ok', c);
  p = complete(start(p, 'b', c), 'b', 'ok', c);
  throwsPlan(() => skipTask(p, 'c', '', c), /say why it is skipped/);
  p = skipTask(p, 'c', 'docs are generated', c);
  assert.equal(p.state, 'done');
  assert.equal(p.revisions.at(-1)!.what, 'finished the plan');
  throwsPlan(() => addTask(p, { title: 'late' }, c, 'x'), /the plan is finished/);
});

test('a simple request stays lightweight: one approved task, no ceremony', () => {
  const p = quickPlan('Fix the typo in the README heading', agent);
  assert.equal(p.state, 'approved');
  assert.equal(p.tasks.length, 1);
  assert.equal(start(p, 't1', agent).tasks[0]!.status, 'in progress');
  assert.equal(p.revisions.length, 1);
});

test('credentials in evidence or reasons are not stored', () => {
  const key = 'sk-' + 'p0o9i8u7y6t5r4e3w2q1l9';
  let p = approve(draft(), c);
  p = complete(start(p, 'a', c), 'a', `used ${key} to call the API`, c);
  assert.ok(!JSON.stringify(p).includes(key));
  assert.doesNotThrow(() => checkGraph({ ...p, tasks: [] }));
});

test('onecrew runplan: new, add, approve, start, done, revisions, and refusals', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-runplan-'));
  const out: string[] = [];
  const say = (t: string) => out.push(t);
  const run = (...a: string[]) => runPlanCommand(a, dir, say, 'person', c.now);
  assert.equal(run('show'), 1);
  assert.equal(run('new', 'Ship it', '--work', 'T-1'), 0);
  assert.equal(run('add', 'Build', '--done-when', 'build is green;size is under 1MB', '--priority', 'high'), 0);
  assert.equal(run('add', 'Publish', '--after', 't1'), 0);
  assert.equal(run('start', 't1'), 1, 'not approved');
  assert.match(out.at(-1)!, /nothing runs before approval/);
  assert.equal(run('approve'), 0);
  assert.equal(run('amend', 't2', '--title', 'Publish to npm'), 1);
  assert.match(out.at(-1)!, /say why it changes/);
  assert.equal(run('amend', 't2', '--title', 'Publish to npm', '--why', 'the registry changed'), 0);
  assert.equal(run('start', 't1'), 0);
  assert.equal(run('done', 't1'), 1);
  assert.equal(run('done', 't1', '--evidence', 'build green, 800KB'), 0);
  out.length = 0;
  run('show');
  assert.match(out.join('\n'), /Ship it\s+\[running\]\s+work item T-1\s+\(1 of 2 done\)[\s\S]*completed\s+t1[\s\S]*done when: build is green; size is under 1MB[\s\S]*evidence: build green, 800KB[\s\S]*NEXT\s+t2/);
  out.length = 0;
  run('revisions');
  assert.match(out.join('\n'), /person: changed t2: title  \(why: the registry changed\)/);
  assert.equal(new PlanStore(dir).list().length, 1);
  assert.equal(run('quick', 'Fix a typo'), 0);
  assert.equal(new PlanStore(dir).current()!.tasks[0]!.title, 'Fix a typo');
  assert.equal(run('bogus'), 2);
});

test('only one task is in progress at a time, even when two could start', () => {
  let p = addTask(draft(), { id: 'd', title: 'Independent chore' }, c);
  p = approve(p, c);
  assert.deepEqual(view(p).next.map((t) => t.id), ['a', 'd']);
  p = start(p, 'a', c);
  throwsPlan(() => start(p, 'd', c), /a is in progress; finish or block it first/);
  p = blockTask(p, 'a', 'waiting on a machine', c);
  assert.equal(start(p, 'd', c).tasks.find((t) => t.id === 'd')!.status, 'in progress');
});
