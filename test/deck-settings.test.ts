// The deck's Settings screen and the overviews that sum a list up in one line (Roles, History, Workspace, Accounts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountSummary, historySummary, roleSummary, settingsSummary, overviewRows, ROLE_SECTIONS, SETTINGS_SECTIONS } from '../src/ui/reportview.ts';

const roleList = [
  'architect            built-in   agent   weekly mon 09:00   needs: reads pull-requests, which is not connected',
  'ceo                  built-in   reader  weekly fri 16:00   off',
  'project-manager      built-in   reader  weekdays 09:00     on, next run in 3h',
];

test('a list is summed up in one line on the overview, not shown as its first row', () => {
  assert.equal(roleSummary(roleList), '3 roles · 1 on · 1 off · 1 need a connection');
  assert.equal(roleSummary([]), 'no roles yet');
  assert.equal(historySummary(['I-0001  high     notify   pm   A', 'I-0002  high     notify   pm   B', 'I-0003  low      notify   ceo  C']), '3 items · 2 high · 1 low');
  assert.equal(settingsSummary(['Workspace settings', '  defaultProjects    web, api', '  autoStart          not set', '', 'config set ...']), '1 of 2 set');
  assert.equal(accountSummary(['Coding agents', '  none yet. Sign in with ...', 'Git hosting', '  not signed in: gh auth login']), 'no coding agent accounts · Git hosting not signed in');
  assert.equal(accountSummary(['Coding agents', '  claude-work   claude   signed in', '  codex   codex   signed in', 'Git hosting', '  signed in as asha']), '2 coding agent accounts · Git hosting signed in');
});

test('an overview row of a list says open, and a check says run again', () => {
  const answers = new Map([['role list', { lines: roleList, running: false, at: 1 }], ['inbox --all', { lines: [], running: false, at: 1 }]]);
  const text = overviewRows(ROLE_SECTIONS, answers, 100).map((r) => r.text ?? JSON.stringify(r)).join('\n');
  assert.match(text, /PART/);
  assert.match(text, /3 roles · 1 on · 1 off · 1 need a connection/);
  assert.doesNotMatch(text, /run again/);
  assert.doesNotMatch(text, /architect/, 'the first role is not shown as if it were the result');
});

test('Settings has the settings, the accounts, the company tools, your instructions, the models and the server', () => {
  assert.deepEqual(SETTINGS_SECTIONS.map((s) => s.command), ['config list', 'account', 'company connector list', 'chat instructions', 'models', 'host status']);
});
