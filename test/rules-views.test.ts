// Personal rules on the deck's Context tab and the web's Agents page: both show the rows `rules list`
// prints, and turning a rule on or off from either changes the same file the terminal's `rules on|off` changes.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { addRule, rules } from '../src/core/agentpane/rules.ts';
import { ruleViews, rulesCommand } from '../src/core/agentpane/rules-cli.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { contextRows } from '../src/ui/contextview.ts';
import { opsPagesApi } from '../src/web/ops-pages.ts';

const base = mkdtempSync(join(tmpdir(), 'onecrew-rules-view-'));
const home = join(base, 'home');
process.env.ONECREW_HOME = home;
after(() => rmSync(base, { recursive: true, force: true }));
const NOW = Date.parse('2026-12-18T12:00:00Z');

test('the Context tab lists your rules as rules list does, and a click gives the command that turns one on or off', () => {
  const repo = join(base, 'repo');
  const on = addRule(home, { text: 'do not push today', targets: { agent: ['claude'] } }, NOW);
  const off = addRule(home, { text: 'use the work account for this client' }, NOW);
  rulesCommand(['off', off.id], repo, home, () => {}, NOW);
  const old = addRule(home, { text: 'freeze payments', expires: NOW - 1 }, NOW - 1000);
  const views = ruleViews(home, NOW);
  assert.deepEqual(views.map((v) => [v.id, v.state, v.reach, v.switch]), [
    [on.id, 'on', 'agent claude', `rules off ${on.id}`],
    [off.id, 'off', 'everywhere', `rules on ${off.id}`],
    [old.id, 'expired', 'everywhere', null],
  ]);
  const listed: string[] = [];
  rulesCommand(['list'], repo, home, (t) => listed.push(t), NOW);
  for (const v of views) assert.match(listed.join('\n'), new RegExp(`${v.id} +${v.state} +${v.text}`), 'the same state as rules list');

  const rows = contextRows(new PaneStore(repo, home), 100, [], undefined, { changes: '', rules: views });
  const at = rows.findIndex((r) => r.text.startsWith('Your rules (3)'));
  assert.ok(at > 0, 'a section of its own, apart from the shared context');
  assert.match(rows[at + 1]!.text, new RegExp(`${on.id} +on +do not push today`));
  assert.equal(rows[at + 1]!.command, `rules off ${on.id}`);
  assert.equal(rows[at + 2]!.command, `rules off ${on.id}`, 'its second line answers the click too');
  assert.equal(rows.find((r) => r.text.includes('freeze payments'))!.command, undefined, 'an expired rule has nothing to switch');

  const none = contextRows(new PaneStore(repo, home), 100, [], undefined, { changes: '', rules: [] });
  assert.match(none.map((r) => r.text).join('\n'), /Your rules \(0\)\n {2}none yet: rules add "<text>"/);
});

test('the web reads the same rules and turns one off, and refuses what is not a rule', async () => {
  const api = opsPagesApi({ root: join(base, 'repo'), configure: async () => ({}) as never });
  const first = rules(home)[0]!;
  assert.deepEqual((await api.endpoints.rules!(new URLSearchParams())) as unknown, { rules: ruleViews(home) });
  assert.deepEqual(await api.actions.rule!.run({ id: first.id, on: false }), { said: `${first.id} is off.` });
  assert.equal(rules(home).find((r) => r.id === first.id)!.on, false, 'the file rules on|off changes');
  await assert.rejects(async () => api.actions.rule!.run({ id: '../x', on: true }), /a rule id/);
  await assert.rejects(async () => api.actions.rule!.run({ id: first.id, on: 'yes' }), /true or false/);
  assert.equal(api.actions.rule!.confirm, undefined, 'a rule of your own changes back as easily, so it asks for no confirm');
});

