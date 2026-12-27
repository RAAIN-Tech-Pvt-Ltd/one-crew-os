// Setup in the browser is the terminal's setup, asked one question at a time: the same steps, the same saved answers.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { workspacePaths } from '../src/core/paths.ts';
import { runSetup } from '../src/core/setup.ts';
import { describeQuestion } from '../src/core/setup-session.ts';
import { setupPageApi } from '../src/web/setup-page.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';

const repo = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'web-setup-'));
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  return root;
};
const withHome = async <T>(home: string, body: () => Promise<T>): Promise<T> => {
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = home;
  try { return await body(); } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
};
const quiet = { ollama: async () => null, signedIn: () => true };

test('a prompt becomes data: its choices, its yes or no, its default', () => {
  const printed = ['', '  What are you setting up?', '    1) Just this repository: three short steps', '    2) A whole company'];
  const q = describeQuestion('  Type a number from 1 to 2 (Enter = 1) ', 'scope', printed, 3);
  assert.deepEqual({ kind: q.kind, fallback: q.fallback, options: q.options?.map((o) => o.value) }, { kind: 'choice', fallback: '1', options: ['1', '2'] });
  assert.equal(q.options?.[0]?.label, 'Just this repository: three short steps');
  assert.deepEqual(describeQuestion('Add them? (y/n, Enter = no) ', 'k', [], 4), { seq: 4, key: 'k', text: 'Add them? (y/n, Enter = no)', kind: 'yesno', fallback: 'n' });
  assert.deepEqual(describeQuestion('Folder (Enter = .todo) ', 'k', [], 5), { seq: 5, key: 'k', text: 'Folder (Enter = .todo)', kind: 'text', fallback: '.todo' });
});

test('setup runs in the browser as the same questions the terminal asks, and either interface can carry on what the other began', async () => {
  // The terminal: the same function with a screen that answers every question with its default.
  const terminalKeys: string[] = [];
  const terminalRoot = repo();
  await withHome(mkdtempSync(join(tmpdir(), 'web-setup-home-')), () => runSetup({ say: () => undefined, ask: async (_q, key) => { terminalKeys.push(key); return ''; }, ...quiet, ensure: async () => null, spawnInteractive: async () => 127 }, { cwd: terminalRoot, yes: false, scope: 'repository' }));

  // The browser: the same function, one answered question at a time.
  const home = mkdtempSync(join(tmpdir(), 'web-setup-home-'));
  const root = repo();
  const api = setupPageApi({ root, home, io: quiet });
  assert.equal(api.session.view().isSetUp, false, 'a new repository is told apart, so a page can offer setup first');
  const webKeys: string[] = [];
  const kinds = new Set<string>();
  await withHome(home, async () => {
    let view = (await api.actions['setup-start']!.run({ scope: 'repository' })) as ReturnType<typeof api.session.view>;
    for (let i = 0; i < 60 && view.status === 'waiting'; i++) {
      webKeys.push(view.question!.key);
      kinds.add(view.question!.kind);
      view = (await api.actions['setup-answer']!.run({ answer: '', seq: view.question!.seq })) as typeof view;
    }
    assert.equal(view.status, 'done', view.error ?? view.lines.slice(-5).join('\n'));
    assert.equal(view.root, root);
  });
  assert.deepEqual(webKeys, terminalKeys, 'the browser asks exactly what the terminal asks');
  assert.ok(existsSync(workspacePaths(root, home).config), 'and saves the same settings');
  assert.equal(api.session.view().isSetUp, true);
  assert.ok(kinds.has('yesno') || kinds.has('choice') || kinds.has('text'));

  // Begun in the browser and left: the terminal offers to carry on from the answers given.
  const left = repo();
  const second = setupPageApi({ root: left, home, io: quiet });
  await withHome(home, async () => {
    let view = (await second.actions['setup-start']!.run({ scope: 'repository' })) as ReturnType<typeof second.session.view>;
    for (let i = 0; i < 2; i++) view = (await second.actions['setup-answer']!.run({ answer: '', seq: view.question!.seq })) as typeof view;
    assert.equal(view.status, 'waiting');
    await assert.rejects(async () => second.actions['setup-answer']!.run({ answer: 'x', seq: 1 }), /already been answered/, 'a stale answer is refused');
    assert.throws(() => second.session.start({ scope: 'repository' }), /already running/);
    view = (await second.actions['setup-cancel']!.run({})) as typeof view;
    assert.equal(view.status, 'cancelled');
    const seen: string[] = [];
    // `again` is the terminal's own way of saying: the folder is set up, or has answers kept.
    await runSetup({ say: () => undefined, ask: async (_q, key) => { seen.push(key); if (key === 'resume') throw new Error('stop here'); return ''; }, ...quiet, progress: (await import('../src/core/setup-progress.ts')).fileProgress(home, left) }, { cwd: left, yes: false, scope: 'repository' }).catch(() => undefined);
    assert.ok(seen.includes('resume'), 'the terminal offers to continue what the browser left');
  });
});

test('the company is set up as parts with forms: each is saved by itself, one can be opened alone, and a wrong answer is said', async () => {
  const root = repo(), home = mkdtempSync(join(tmpdir(), 'web-setup-home-')), saved: number[] = [];
  const api: GitHubApi = { call: (method, path) => {
    assert.equal(method, 'GET');
    const p = path.replace(/[?&]per_page=100&page=\d+$/, '');
    if (p === 'user') return { id: 7, login: 'dana' };
    if (/page=([2-9]|10)$/.test(path)) return [];
    if (p === 'orgs/acme/teams') return [{ slug: 'eng' }];
    if (p.endsWith('/members')) return [{ id: 7, login: 'dana' }];
    if (p.endsWith('/repos')) return [];
    throw new Error(`unexpected ${path}`);
  } };
  const repos = { list: () => [{ id: 1, fullName: 'acme/shop', private: true, readme: 'npm install; src/ holds the app' }, { id: 2, fullName: 'acme/handbook', private: true, description: 'Company handbook and policies' }], teams: () => [] };
  const page = setupPageApi({ root, home, hosted: () => ({ api, repos }), companySaved: () => { saved.push(1); return []; } });
  type V = ReturnType<typeof page.session.view>;
  const answer = async (v: V, a: string): Promise<V> => (await page.actions['setup-answer']!.run({ answer: a, seq: v.question!.seq })) as V;
  await withHome(home, async () => {
    assert.deepEqual(page.session.view().offers, ['company-os'], 'a server has no repository of its own to set up');
    const before = ((await page.endpoints['setup-parts']!(new URLSearchParams())) as { parts: V['parts'] }).parts;
    assert.equal(before.length, 7);
    assert.ok(before.every((p) => p.state !== 'done'));

    let v = (await page.actions['setup-start']!.run({ scope: 'repository' })) as V;
    assert.equal(v.saves, 'each');
    assert.deepEqual(v.parts.map((p) => p.state), ['now', 'later', 'later', 'later', 'later', 'later', 'later']);
    assert.deepEqual([v.question!.form!.kind, v.question!.form!.label], ['yesno', 'Add yourself (GitHub dana) as the company owner?']);
    v = await answer(v, 'y');
    v = await answer(v, 'dana');
    v = await answer(v, 'not an address');
    assert.match(v.question!.problem!, /"not an address" is not an email address/);
    v = await answer(v, 'dana@acme.test');
    assert.equal(v.question!.problem, undefined);
    v = await answer(v, 'leadership');
    v = await answer(v, 'Founder');
    assert.equal(v.parts[0]!.state, 'set');
    assert.equal(v.parts[1]!.state, 'now');
    assert.deepEqual(v.question!.form!.skip, { value: 'skip', label: 'Not now' });
    assert.equal(saved.length, 0);
    v = (await page.actions['setup-cancel']!.run({})) as V;
    assert.equal(v.status, 'cancelled');
    assert.equal(saved.length, 1, 'what is done is saved when the person leaves');

    // One part alone: the others are read and not asked.
    v = (await page.actions['setup-start']!.run({ part: 2 })) as V;
    assert.equal(v.question!.key, 'company:org');
    v = await answer(v, 'acme');
    v = await answer(v, 'y');
    assert.equal(v.status, 'done', v.error);
    v = (await page.actions['setup-start']!.run({ part: 3 })) as V;
    v = await answer(v, 'y');
    const form = v.question!.form!;
    assert.equal(form.kind, 'names');
    assert.deepEqual(form.options!.map((o) => [o.label, o.note]), [['acme/shop', 'shop']]);
    v = await answer(v, '1=webshop');
    assert.equal(v.question!.key, 'company:product-department', 'there are several departments now, so it is asked');
    v = await answer(v, 'engineering');
    assert.equal(v.status, 'done', v.error);
    const { tree } = await import('../src/core/company/scopes.ts');
    assert.deepEqual(tree(root).products.map((p) => p.id), ['webshop']);
    v = (await page.actions['setup-start']!.run({ part: 4 })) as V;
    assert.deepEqual([v.question!.form!.kind, v.question!.form!.value, v.question!.form!.none], ['checks', '1', 'none']);
    await page.actions['setup-cancel']!.run({});
    await assert.rejects(async () => page.actions['setup-start']!.run({ scope: 'other' }), /scope is/);
  });
});

test('every question of the whole setup is a form, and the last one shows what was chosen with a way to change it', async () => {
  const root = repo(), home = mkdtempSync(join(tmpdir(), 'web-setup-home-')), page = setupPageApi({ root, home, io: quiet });
  type V = ReturnType<typeof page.session.view>;
  await withHome(home, async () => {
    let v = (await page.actions['setup-start']!.run({ scope: 'company' })) as V, last = v.question!;
    for (let i = 0; i < 80 && v.status === 'waiting'; i++) {
      last = v.question!;
      assert.ok(last.form, `${last.key} has no form`);
      assert.doesNotMatch(`${last.form.label} ${last.form.help ?? ''}`, /Enter|y\/n/, last.key);
      if (last.key === 'confirm') break;
      v = (await page.actions['setup-answer']!.run({ answer: '', seq: last.seq })) as V;
    }
    assert.equal(last.key, 'confirm');
    assert.equal(v.parts.length, 11);
    assert.equal(v.parts[10]!.state, 'now');
    assert.ok(last.form!.review!.some((r) => r.step === 6 && r.label === 'test command'));
    v = (await page.actions['setup-answer']!.run({ answer: '6', seq: last.seq })) as V;
    assert.equal(v.parts[5]!.state, 'now');
    assert.equal(v.question!.key, 'check');
    await page.actions['setup-cancel']!.run({});
  });
});
