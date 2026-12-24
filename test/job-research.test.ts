import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEEP_MOVING } from '../src/core/agentops/runner.ts';
import { gather } from '../src/core/schedule/sources.ts';
import { BUILT_IN, GROUPS } from '../src/core/schedule/templates.ts';
import { isDue, lastSlot, nextSlot, parseCadence, toCron, validate, type Job } from '../src/core/schedule/schedule.ts';

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);

test('a one-time job runs once, at its time, and not again', () => {
  const c = parseCadence('once 2026-12-24 09:00');
  const when = at(2026, 12, 24, 9).getTime();
  assert.equal(isDue(c, at(2026, 12, 24, 8, 59), undefined, 0), false, 'not before its time');
  assert.equal(isDue(c, at(2026, 12, 24, 9, 1), undefined, 0), true);
  assert.equal(isDue(c, at(2026, 12, 25), when + 60_000, 0), false, 'a run since the time ends it');
  assert.equal(nextSlot(c, at(2026, 12, 1)).getTime(), when);
  assert.equal(lastSlot(c, at(2026, 12, 1)).getTime(), 0);
  assert.throws(() => parseCadence('once 2026-02-31 09:00'), /does not exist/);
  assert.throws(() => parseCadence('once tomorrow 09:00'), /write once 2026-12-24 09:00/);
  assert.throws(() => toCron(c, 0), /one-time/);
});

test('research templates: a group of them, each searching the web, citing sources, and delivering a document; the person adds the task', async () => {
  const group = GROUPS.find((g) => g.name === 'Research, analyze and plan')!;
  assert.ok(group.members.length >= 10);
  for (const name of group.members) {
    const t = BUILT_IN[name]!;
    assert.ok(t, name);
    assert.match(t.prompt!, /Search the web/);
    assert.match(t.prompt!, /missing, never invented/);
    assert.match(t.prompt!, /\.docs\/research\//);
    assert.equal(t.mode, 'propose');
  }
  for (const topic of ['market', 'competitors', 'finances', 'customers', 'business', 'features', 'issues', 'technical', 'development']) assert.ok(group.members.some((m) => BUILT_IN[m]!.description!.toLowerCase().includes(topic)), topic);
  const job = { id: 'r', ...BUILT_IN['research-market']!, at: 'once 2026-12-24 09:00', task: 'a tool that books rural clinics' } as Job;
  assert.equal(validate({ version: 1, jobs: [job] }).ok, true);
  const g = await gather(job, { run: () => ({ code: 0, out: '' }), read: () => undefined, issue: () => undefined } as never);
  assert.match(g.task!, /Search the web[\s\S]*The task of the job owner:\nrural|The task of the job owner:\na tool that books rural clinics/);
});

test('models are named by tier too, so a template works on any provider, and agents are told not to wait on slow commands', () => {
  for (const t of Object.values(BUILT_IN)) for (const r of Object.values(t.routes ?? {})) for (const x of [r].flat()) assert.ok(!x || !x.model || ['heavy', 'standard', 'light'].includes(x.model), `${x?.model} is provider specific`);
  assert.match(BUILT_IN['cheap-and-steady']!.description!, /any account of any provider/);
  assert.match(KEEP_MOVING, /background[\s\S]*carry on/);
});
