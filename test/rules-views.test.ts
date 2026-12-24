// Personal rules on the deck's Context tab and the web's Agents page (issue 221): both show the rows `rules list`
// prints, and turning a rule on or off from either changes the same file the terminal's `rules on|off` changes.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createContext, Script } from 'node:vm';
import { addRule, rules } from '../src/core/agentpane/rules.ts';
import { ruleViews, rulesCommand } from '../src/core/agentpane/rules-cli.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { contextRows } from '../src/ui/contextview.ts';
import { opsPagesApi } from '../src/web/ops-pages.ts';
import { pagesAsset } from '../src/web/pages.ts';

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

test('the Agents page shows your rules with a button that turns each on or off', async () => {
  const js = pagesAsset('/pages.js')!.body;
  type N = Record<string, any>;
  const node = (tag: string): N => {
    const n: N = { tagName: tag.toUpperCase(), attrs: {}, kids: [], on: {}, textContent: '' };
    n.setAttribute = (k: string, v: string) => { n.attrs[k] = v; };
    n.append = (...k: unknown[]) => { n.kids.push(...k.filter(Boolean)); };
    n.replaceChildren = (...k: unknown[]) => { n.kids = k.filter(Boolean); };
    n.addEventListener = (type: string, fn: () => unknown) => { n.on[type] = fn; };
    n.contains = (x: unknown): boolean => x === n || n.kids.some((k: N) => typeof k === 'object' && k.contains?.(x));
    n.focus = () => {};
    return n;
  };
  const all = (n: N): N[] => [n, ...n.kids.filter((k: unknown) => typeof k === 'object').flatMap(all)];
  const view = node('div');
  view.querySelectorAll = (sel: string) => (sel === 'article.card' ? view.kids.filter((k: N) => k.tagName === 'ARTICLE') : []);
  const doc: N = { body: { dataset: { page: 'agents' } }, activeElement: null, getElementById: (id: string) => (id === 'view' ? view : node('p')), createElement: node, addEventListener: () => {} };
  let list = [
    { id: 'R-1', state: 'on', text: 'do not push today', reach: 'agent claude', sets: [], until: '', switch: 'rules off R-1' },
    { id: 'R-3', state: 'expired', text: 'freeze payments', reach: 'everywhere', sets: [], until: 'until 2026-12-17 12:00 UTC', switch: null },
  ];
  const posted: unknown[] = [];
  const answer = (url: string, body?: string): unknown => {
    if (url === '/api/sessions') return { sessions: [] };
    if (url === '/api/approvals') return { approvals: [] };
    if (url === '/api/rules') return { rules: list };
    if (url === '/api/session') return { csrf: 't' };
    if (url === '/api/action/rule') { const b = JSON.parse(body!); posted.push(b); list = list.map((r) => (r.id === b.id ? { ...r, state: b.on ? 'on' : 'off' } : r)); return { result: { said: 'R-1 is off.' } }; }
    if (url === '/api/roles' || url === '/api/scope') return { roles: [], choices: [] };
    throw new Error('unexpected ' + url);
  };
  const ctx = createContext({ document: doc, fetch: async (url: string, o?: { body?: string }) => { const b = answer(url, o?.body); return { ok: true, json: async () => b, text: async () => '' }; }, confirm: () => true, navigator: {}, URLSearchParams, location: { search: '' }, console });
  new Script(js, { filename: 'pages.js' }).runInContext(ctx);
  const settle = () => new Promise((r) => setTimeout(r, 20));
  await settle();
  const text = (n: N): string => all(n).map((x) => x.textContent).join(' ');
  const card = (view.querySelectorAll('article.card') as N[]).find((c) => /Your rules \(2\)/.test(text(c)));
  assert.ok(card, 'a Your rules card beside the sessions, even with no session');
  assert.match(text(card), /R-1 on: +do not push today/);
  const buttons = all(card).filter((x) => x.tagName === 'BUTTON');
  assert.deepEqual(buttons.map((b) => b.textContent), ['Turn off'], 'an expired rule has no button');
  await buttons[0]!.on.click();
  await settle();
  assert.deepEqual(posted, [{ id: 'R-1', on: false }]);
  const again = (view.querySelectorAll('article.card') as N[]).find((c) => /Your rules/.test(text(c)))!;
  assert.deepEqual(all(again).filter((x) => x.tagName === 'BUTTON').map((b) => b.textContent), ['Turn on'], 'drawn again after the change');
});
