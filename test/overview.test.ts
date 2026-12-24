import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { headerRows } from '../src/ui/header.ts';
import { homeRows } from '../src/ui/home.ts';
import { terminalProfile } from '../src/ui/profile.ts';
import { workViewRows } from '../src/ui/workview.ts';

const status = { root: '/w/shop', git: { branch: 'dev', ahead: 2, behind: 0, changes: 3, total: 3 }, repos: [], projects: [{ name: 'web', gitChanged: 0 }], entries: [], defaultProjects: ['web'], daemon: { pid: 1, startedAt: 0, version: '1' } };

test('the header carries the status, and Home says where the work stands and what happened', () => {
  const header = headerRows(status as never, 140, 30, 'plan').map((r) => r.map((s) => s.t).join(''));
  assert.match(header[0]!, /│ projects: 1 +│ git: 3 changed .*│ repo: shop$/);
  assert.match(header[1]!, /│ 0 running {3}0 failed +│ 2 ahead .*│ branch: dev$/);
  assert.match(header[2]!, /│ 1 stopped +│ 0 behind /);
  assert.ok(header.every((l) => l.length <= 140));
  const data = { tasks: [{ id: 'W-2', title: 'Ship\u001b it', status: 'review' }], commits: [{ hash: 'abc1234', date: '2026-12-04', subject: 'fix: a thing' }] };
  const view = homeRows(status as never, [], null, data).map((r) => r.text).join('\n');
  assert.match(view, /Next work[\s\S]*W-2 +review +Ship {2}it/);
  assert.match(workViewRows(data.tasks, 100).map((r) => r.text).join('\n'), /ID +P +STATUS +TITLE[\s\S]*W-2 +review +Ship {2}it +start +top +block/);
});

test('the terminal profile carries the logo and can be removed', () => {
  const env = { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'crew-profile-')) };
  terminalProfile([], env, 'win32');
  const file = join(env.LOCALAPPDATA, 'Microsoft', 'Windows Terminal', 'Fragments', 'OneCrewOS', 'onecrew.json');
  assert.match((JSON.parse(readFileSync(file, 'utf8')) as { profiles: { icon: string }[] }).profiles[0]!.icon, /brand-icon\.png$/);
  terminalProfile(['remove'], env, 'win32');
  assert.throws(() => readFileSync(file));
});
