import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { homeRows } from '../src/ui/home.ts';
import { terminalProfile } from '../src/ui/profile.ts';
import { tasksListing } from '../src/ui/listings.ts';

const status = { root: '/w/shop', git: { branch: 'dev', ahead: 2, behind: 0, changes: 3, total: 3 }, repos: [], projects: [{ name: 'web', gitChanged: 0 }], entries: [], defaultProjects: ['web'], daemon: { pid: 1, startedAt: 0, version: '1' } };

test('Home says where the work stands and what happened', () => {
  const data = { tasks: [{ id: 'W-2', title: 'Ship\u001b it', status: 'review' }], commits: [{ hash: 'abc1234', date: '2026-12-04', subject: 'fix: a thing' }] };
  const view = homeRows(status as never, [], null, data).map((r) => r.text).join('\n');
  assert.match(view, /Next work[\s\S]*W-2 +review +Ship {2}it/);
  assert.equal(tasksListing(data.tasks).groups[2]!.items[0]!.title, 'W-2  Ship  it', 'what a tracker wrote cannot move the cursor');
});

test('the terminal profile carries the logo and can be removed', () => {
  const env = { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'crew-profile-')) };
  terminalProfile([], env, 'win32');
  const file = join(env.LOCALAPPDATA, 'Microsoft', 'Windows Terminal', 'Fragments', 'OneCrewOS', 'onecrew.json');
  assert.match((JSON.parse(readFileSync(file, 'utf8')) as { profiles: { icon: string }[] }).profiles[0]!.icon, /brand-icon\.png$/);
  terminalProfile(['remove'], env, 'win32');
  assert.throws(() => readFileSync(file));
});
