import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertWithinCap, onPlatform, platformCap, PLATFORM_RUNNER } from '../src/core/schedule/caps.ts';
import type { LicenseCheck } from '../src/core/modules/license.ts';
import type { Job, ScheduleFile } from '../src/core/schedule/schedule.ts';

const license = (state: LicenseCheck['state'], ent: string[]): LicenseCheck => ({ state, claims: { v: 1, jti: 'j', sub: 's', plan: 'paid', ent, dev: 'd', iat: 0, exp: 1, grace: 2 } });
const jobs = (n: number, runner?: string): Job[] => Array.from({ length: n }, (_, i) => ({ id: `${runner ?? 'local'}-${i}`, check: 'audit', at: 'daily 02:00', ...(runner ? { runner } : {}) }));
const file = (...groups: Job[][]): ScheduleFile => ({ version: 1, jobs: groups.flat() });

test('everyone has 10 automations on the platform; a license can raise the number and never lowers it', () => {
  assert.equal(platformCap(undefined), 10);
  assert.equal(platformCap(license('valid', ['automation-cap:25'])), 25);
  assert.equal(platformCap(license('valid', ['automation-cap:4'])), 10);
  assert.equal(platformCap(license('grace', ['automation-cap:25', 'automation-pack:2'])), 35, 'offline grace still counts, and a pack adds 5');
  assert.equal(platformCap(license('expired', ['automation-cap:25'])), 10, 'a lapsed license adds nothing');
});

test('one platform automation too many is refused, naming the limit and the way around it', () => {
  assert.doesNotThrow(() => assertWithinCap(file(jobs(10, PLATFORM_RUNNER)), undefined));
  assert.throws(() => assertWithinCap(file(jobs(11, PLATFORM_RUNNER)), undefined), /11 automations are set to run on our platform; the limit is 10\. .*--runner <name>/);
  assert.doesNotThrow(() => assertWithinCap(file(jobs(11, PLATFORM_RUNNER)), license('valid', ['automation-pack:1'])));
});

test('local and custom-server automations are never counted, and a paused platform job is not either', () => {
  const many = file(jobs(50), jobs(30, 'office-server'), jobs(10, PLATFORM_RUNNER));
  assert.doesNotThrow(() => assertWithinCap(many, undefined), 'eighty local automations and ten on the platform');
  assert.equal(onPlatform(many.jobs).length, 10);
  const paused = file(jobs(10, PLATFORM_RUNNER), [{ ...jobs(1, PLATFORM_RUNNER)[0]!, id: 'later', paused: true }]);
  assert.doesNotThrow(() => assertWithinCap(paused, undefined));
});

test('--only-task with a trailing * keeps one family of usage: automation usage is never mixed with other agent usage', async () => {
  const { filterRecords } = await import('../src/core/ledger/aggregate.ts');
  const row = (task: string | undefined): never => ({ ts: 1, provider: 'claude', model: 'm', account: 'a', source: 's', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, ...(task ? { task } : {}) }) as never;
  const rows = [row('schedule:fix-lint'), row('schedule:docs'), row('W-12'), row(undefined)];
  assert.equal(filterRecords(rows, { task: 'schedule:*' }).length, 2);
  assert.equal(filterRecords(rows, { task: 'schedule:docs' }).length, 1, 'an exact name still matches exactly');
  assert.equal(filterRecords(rows, { task: 'W-12' }).length, 1);
});
