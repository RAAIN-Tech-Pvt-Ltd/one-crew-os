// Issue 83: `diff` in an account's tab of the terminal lists the session folder's uncommitted files and shows one file's
// diff, from the same service the web uses; it is never sent to the agent.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { sessionDiffLines, TERMINAL_DIFF_LINES } from '../src/core/agentpane/board.ts';
import { AgentPane } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';

const base = mkdtempSync(join(tmpdir(), 'onecrew-diff-tab-'));
after(() => rmSync(base, { recursive: true, force: true }));

function repo(): string {
  const dir = mkdtempSync(join(base, 'repo-'));
  const git = (...a: string[]): void => { execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' }); };
  git('init', '-q'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'a.ts'), 'one\ntwo\n');
  git('add', '.'); git('commit', '-q', '-m', 'a');
  return dir;
}
const sent: string[] = [];
const client = (root: string) => ({ root, call: async (name: string) => { sent.push(name); return { entries: [] }; } }) as never;
const noWindow = () => assert.fail('no window');

test('diff lists the uncommitted files of the session folder, then shows one file, and nothing reaches the agent', async () => {
  const root = repo();
  const pane = new AgentPane(root, new PaneStore(root, mkdtempSync(join(base, 'home-'))));
  const s = pane.current('claude', 'claude');
  assert.equal(await pane.handle('diff', 'claude', 'claude', client(root), noWindow), `nothing is uncommitted in the folder of ${s.id}`);

  writeFileSync(join(root, 'a.ts'), 'one\nTWO\n');
  writeFileSync(join(root, 'new file.md'), 'hello\n');
  const list = await pane.handle('diff', 'claude', 'claude', client(root), noWindow);
  assert.equal(list, [`Uncommitted in the folder of ${s.id}: diff <path> shows one`, '   M a.ts', '  ?? new file.md'].join('\n'));

  const one = (await pane.handle('diff a.ts', 'claude', 'claude', client(root), noWindow))!;
  assert.match(one, /^-two$/m);
  assert.match(one, /^\+TWO$/m);
  assert.equal(await pane.handle('diff new file.md', 'claude', 'claude', client(root), noWindow), 'new file new file.md\n+hello');

  const refused = (await pane.handle('diff ../secret.txt', 'claude', 'claude', client(root), noWindow))!;
  assert.match(refused, /^\.\.\/secret\.txt is not uncommitted in the folder of s\d+\nuncommitted there:\n  a\.ts\n  new file\.md$/);
  assert.deepEqual(sent, [], 'no request was started');
  assert.equal(pane.store.take(s.id), null, 'nothing was put to the agent');
});

test('a long diff is cut in the terminal and says how much is left', () => {
  const root = repo();
  const store = new PaneStore(root, mkdtempSync(join(base, 'home-')));
  const pane = new AgentPane(root, store);
  const s = pane.current('claude', 'claude');
  const long = Array.from({ length: TERMINAL_DIFF_LINES + 25 }, (_, i) => `+line ${i}`).join('\n');
  const lines = sessionDiffLines(store, s.id, 'big.txt', () => '?? big.txt\n', () => long);
  assert.equal(lines.length, TERMINAL_DIFF_LINES + 1);
  assert.equal(lines.at(-1), '… 25 more lines not shown; the web Agents page or git diff in the Git tab shows all of it');
  assert.deepEqual(sessionDiffLines(store, s.id, 'same.txt', () => ' M same.txt\n', () => ''), ['same.txt: git shows no difference in its text']);
});
