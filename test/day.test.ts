// Clocking in without typing who you are: the company server this computer is signed in to knows it, else GitHub does.
import './own-home.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dayCommands, dayLine, myDay, runDay } from '../src/core/company/day.ts';
import { addEmployee } from '../src/core/company/people.ts';
import { CompanyView, type Fetch } from '../src/core/host/company-view.ts';
import { homeRows } from '../src/ui/home.ts';
import { clockLabel, headerRow } from '../src/ui/header.ts';
import { whereBadge } from '../src/core/places.ts';
import { dayApi } from '../src/web/day-api.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'day-'));
const github = (id: number) => ({ api: { call: () => ({ id, login: 'dana' }) } as never, gh: async () => ({ id, login: 'dana' }) });
function company() {
  const home = tmp(), root = join(home, 'co');
  mkdirSync(root);
  addEmployee(root, { id: 'dana', githubId: 7, login: 'dana', email: 'dana@acme.test', department: 'eng', position: 'Engineer', authority: 'company_owner' });
  return { home, root, io: { home, onServer: false, tz: 'Asia/Kathmandu', ...github(7) } };
}

test('clocking in and out needs no id: the GitHub sign-in says who it is, and the day says where it stands', async () => {
  const { root, io } = company();
  assert.deepEqual(await myDay(root, io), { day: { who: 'dana', week: (await myDay(root, io) as { day: { week: string } }).day.week, minutes: 0, status: 'open', rejected: [], leave: [], waiting: 0 } });
  const start = new Date('2026-12-21T04:00:00Z');
  assert.match((await runDay('clockin', [], root, { ...io, now: start })).lines[0]!, /^clocked in at 09:45/);
  const on = await myDay(root, { ...io, now: start }) as { day: Parameters<typeof dayCommands>[0] };
  assert.equal(on.day.since, '2026-12-21T04:00:00Z');
  assert.equal(dayCommands(on.day)[0]![0], 'clockout');
  assert.match(dayLine(on.day, start.getTime() + 125 * 60_000), /^clocked in for 2h 05m {3}· {3}2h 05m this week/);
  assert.match((await runDay('clockout', [], root, { ...io, now: new Date(start.getTime() + 60 * 60_000) })).lines[0]!, /1h 00m/);
  assert.equal((await runDay('clockout', [], root, io)).code, 1, 'a refusal is still a refusal');
});

test('nobody is guessed: no company says how to connect, and a stranger is told so', async () => {
  const { root, io } = company();
  assert.equal(await myDay(tmp(), io), undefined);
  assert.match((await runDay('clockin', [], tmp(), io)).lines[0]!, /onecrew host connect/);
  assert.match(((await myDay(root, { ...io, ...github(9) })) as { problem: string }).problem, /not in the people of this company/);
});

test('a page may not say who it is, and only the commands of a day run', async () => {
  const { root, home, io } = company(), run = dayApi({ root, home, io }).actions['my-time']!.run;
  await assert.rejects(async () => run({ verb: 'clockin', args: ['--as', 'boss'] }), /leave out --as/);
  await assert.rejects(async () => run({ verb: 'uninstall' }), /choose one of/);
  await assert.rejects(async () => run({ verb: 'clockin', tz: 'Mars/Base' }), /not a time zone/);
  assert.match((await run({ verb: 'clockin' }) as { said: string }).said, /^clocked in/);
  await assert.rejects(async () => run({ verb: 'clockin' }), /already clocked in/);
});

test('a server too old to keep hours is said, and nothing is recorded here instead', async () => {
  const { root, home, io } = company();
  const http: Fetch = async () => ({ status: 404, text: async () => '{"error":"You cannot do that on the company server."}' });
  const view = Object.assign(new CompanyView(home, http), { address: () => 'https://crew.acme.test', ask: async () => ({ status: 404, text: '' }) });
  const r = await runDay('clockin', [], root, { ...io, view });
  assert.equal(r.code, 1);
  assert.match(r.lines[0]!, /crew\.acme\.test runs a version that cannot keep hours yet, so nothing was recorded/);
  assert.equal(((await myDay(root, io)) as { day: { since?: string } }).day.since, undefined);
});

test('Home leads with the day and its commands, and the top row has the clock button', () => {
  const day = { who: 'dana', week: '2026-12-21', minutes: 90, status: 'open' as const, rejected: [], leave: [], waiting: 0 };
  const s = { projects: [], entries: [], git: null, repos: [] } as never;
  const rows = homeRows(s, [], null, { day: { day } });
  assert.match(rows[0]!.text, /^Your day: not clocked in/);
  const hits = rows.flatMap((r) => r.hits ?? []);
  assert.ok(hits.some((h) => h.command === 'clockin' || h.command.startsWith('clockin')), 'one click clocks in');
  assert.ok(hits.some((h) => h.command === 'hr leave request --from ' && !h.run), 'leave is finished by the person first');
  assert.match(homeRows(s, [], null, { day: { problem: 'Your sign-in ended' } })[1]!.text, /Your sign-in ended/);
  assert.doesNotMatch(homeRows(s).map((r) => r.text).join('\n'), /Your day/, 'not shown without a company');
  for (const width of [140, 80, 48]) assert.match(headerRow({ status: { root: '/w' }, where: whereBadge({}), clock: clockLabel(125) }, width).map((x) => x.t).join(''), /Clock out 2h 05m/, String(width));
});
