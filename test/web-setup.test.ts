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
