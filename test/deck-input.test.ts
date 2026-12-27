// The deck's one input on every tab, asking an agent from any of them, the account that opens, the history of chats,
// and a click on + Add account that always answers.
import './own-home.ts';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findChats, listChats } from '../src/core/agentpane/history.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { runDash } from '../src/ui/dash.ts';
import { captureStdout } from './helpers.ts';

process.env.ONECREW_AGENTS = 'none';
const temp = () => mkdtempSync(join(tmpdir(), 'crew-input-'));
const CLAUDE = { id: 'claude', provider: 'claude' };
const OPENCODE = { id: 'opencode', provider: 'opencode' };

interface Hand { type: (line: string) => Promise<string>; key: (bytes: string) => Promise<string>; press: (name: string) => Promise<string>; click: (word: string) => Promise<string>; rows: () => string[] }

/** Drives the deck over a workspace, keeping the screen as rows, as a terminal would show it. */
async function deck(root: string, agents: { id: string; provider: string }[], drive: (h: Hand) => Promise<void>, o: { projects?: string[]; /** These run, so each has a tab. */ running?: boolean; run?: (line: string) => Promise<void>; calls?: { method: string; params: any }[] } = {}): Promise<void> {
  const status = { root, git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], projects: (o.projects ?? []).map((name) => ({ name, dir: join(root, name), kind: 'node', gitChanged: 0, reload: false })), entries: o.running ? (o.projects ?? []).map((name) => ({ name, kind: 'service', project: name, state: 'running', pid: 1, childPid: 2, startedAt: 1, exitCode: null, owned: true, verified: true, muted: false, answers: [], tail: ['ready'] })) : [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };
  const screen: string[] = [];
  const written: string[] = [];
  const release = captureStdout(written);
  const read = async () => {
    await new Promise((r) => setTimeout(r, 250));
    for (const m of written.splice(0).join('').matchAll(/\u001b\[(\d+);1H(.*?)(?=\u001b\[\d+;\d+H|\u001b\[\?|$)/gs)) screen[Number(m[1])] = m[2]!.replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '');
    return screen.join('\n');
  };
  const press = (name: string) => { process.stdin.emit('keypress', name === 'return' ? '\r' : undefined, { name }); return read(); };
  const key = (bytes: string) => { process.stdin.emit('data', Buffer.from(bytes)); return read(); };
  try {
    const done = runDash({ root, call: async (method: string, params: unknown) => { o.calls?.push({ method, params }); return method === 'status' ? status : []; }, onEvent: () => () => undefined } as never, { run: async (line: string) => { await o.run?.(line); }, agents });
    await read();
    await drive({
      rows: () => screen, press, key,
      type: async (line) => { for (const c of line) process.stdin.emit('keypress', c, { name: c }); return press('return'); },
      click: (word) => { const y = screen.findIndex((r) => r?.includes(word)); const x = screen[y]!.indexOf(word) + 2; return key(`\u001b[<0;${x};${y}M\u001b[<0;${x};${y}m`); },
    });
    for (let i = 0; i < 4; i++) await press('escape');
    await done;
  } finally { release(); process.stdin.pause(); }
}

const box = (rows: string[]): { at: number; title: string; frame: string } => {
  const at = rows.findLastIndex((r) => r?.startsWith('╭'));
  return { at, title: /^╭─ (.*?) ─/.exec(rows[at]!)![1]!, frame: [rows[at]!.length, rows[at]![0], rows[at]!.trimEnd().at(-1), rows[at + 1]!.slice(0, 4), rows[at + 1]!.trimEnd().at(-1), rows[at + 2]!.trimEnd().replace(/─+/, '─')].join('|') };
};

test('every tab has the same input in the same place, and its title says what Enter does there', async () => {
  await deck(temp(), [CLAUDE], async ({ type, rows }) => {
    const seen: ReturnType<typeof box>[] = [];
    for (const [tab, title] of [['inbox', 'command'], ['projects', 'command'], ['work', 'command'], ['git', 'command'], ['help', 'command'], ['agents', 'ask claude']] as const) {
      await type(`tab ${tab}`);
      const now = box(rows());
      assert.equal(now.title.split(' · ')[0], title, tab);
      seen.push(now);
    }
    assert.equal(new Set(seen.map((s) => `${s.at} ${s.frame}`)).size, 1, 'one frame, on the same rows, on every tab');
  });
});

test('ask sends a question from any tab to the default account and opens its tab', async () => {
  const root = temp();
  const calls: { method: string; params: any }[] = [];
  await deck(root, [CLAUDE, OPENCODE], async ({ type }) => {
    const screen = await type('ask what changed today');
    assert.match(screen, /\[ ?Agents/, 'the Agents tab is open');
    assert.match(screen, /❯ what changed today/, 'on the conversation it was asked in');
    assert.match(await type('/ask home'), /❯ home/, 'words that are also a command are still sent');
  }, { calls });
  const store = new PaneStore(root);
  const sent = calls.filter((c) => c.method === 'runAgent');
  assert.equal(sent.length, 2);
  assert.equal(store.list().find((s) => `agent:${s.id}` === sent[0]!.params.name)?.account, 'claude');
});

test('ask with no account says how to add one', async () => {
  await deck(temp(), [], async ({ type }) => { assert.match(await type('ask anything'), /no coding agent account yet: account add/); });
});

test('the Agents tab opens again on the account used last', async () => {
  const root = temp();
  await deck(root, [CLAUDE, OPENCODE], async ({ type, click, rows }) => {
    await type('tab agents');
    assert.match(box(rows()).title, /^ask claude/);
    await click('OpenCode · default');
    assert.match(box(rows()).title, /^ask opencode/);
  });
  await deck(root, [CLAUDE, OPENCODE], async ({ type, rows }) => {
    await type('tab agents');
    assert.match(box(rows()).title, /^ask opencode/);
  });
});

test('+ Add account always answers a click: it opens the choice, or says what to do first', async () => {
  let finish: () => void = () => undefined;
  await deck(temp(), [CLAUDE], async ({ type, click, press }) => {
    await type('tab git');
    await type('slow command');
    await type('tab agents');
    assert.match(await click('+ Add account'), /slow command is still running: wait for it to finish, then add the account/);
    finish();
    await press('escape');
    await type('tab agents');
    assert.match(await click('+ Add account'), /provider number or name/);
    assert.match(await click('+ Add account'), /answer the open question first, or press Esc to drop it/);
  }, { run: () => new Promise((r) => { finish = r; }) });
});

test('the history lists every chat with any account, newest first, and finds one by its title or first request', async () => {
  const root = temp();
  const store = new PaneStore(root);
  const chat = (provider: 'claude' | 'opencode', title: string, asked: string, at: number) => {
    const s = store.create(provider, provider);
    store.say(s.id, ['', `you> ${asked}`, 'done']);
    store.save({ ...s, title, at });
    return s.id;
  };
  const now = Date.now();
  const old = chat('claude', 'fix the login page', 'the login page fails', now - 3 * 86_400_000);
  const release = chat('opencode', 'the release', 'how do we deploy on Friday', now - 3_600_000);
  chat('claude', 'names', 'pick a name', now - 60_000);
  store.create('claude', 'claude');
  const outside = new Map([['claude', { provider: 'claude' as const, list: [{ id: 'x1', title: 'Deploy script', at: now - 7_200_000 }] }]]);
  const all = listChats(store, outside);
  assert.deepEqual(all.map((c) => c.title), ['names', 'the release', 'Deploy script', 'fix the login page'], 'newest first, and a blank page is not a chat');
  assert.deepEqual(findChats(all, 'deploy').map((c) => c.title), ['the release', 'Deploy script'], 'by the first request, and by the title');
  assert.deepEqual(findChats(all, 'login fails').map((c) => c.session), [old], 'every word, in either');

  await deck(root, [CLAUDE, OPENCODE], async ({ type, click, press, rows }) => {
    const shown = await type('history deploy');
    assert.match(shown, /› 1h ago +OpenCode · default[^\n]*the release/);
    assert.doesNotMatch(rows().slice(0, box(rows()).at).join('\n'), /fix the login page/);
    await press('return');
    assert.match(box(rows()).title, /^ask opencode/);
    assert.match(rows().join('\n'), new RegExp(`❯ how do we deploy on Friday`), `${release} is the conversation on show`);
    await click('History');
    await click('fix the login page');
    assert.match(box(rows()).title, /^ask claude/);
    assert.match(rows().join('\n'), /❯ the login page fails/);
  });
});

test('the project tabs take a click while the output is scrolled back', async () => {
  await deck(temp(), [CLAUDE], async ({ type, key, click, rows }) => {
    await type('tab shop');
    assert.match(rows().join('\n'), /┌─ shop /);
    // The wheel turned up over the output.
    await key('\u001b[<64;10;12M');
    await click('blog');
    assert.match(rows().join('\n'), /┌─ blog /);
    await key('\u001b[<64;10;12M');
    await click('All');
    assert.doesNotMatch(rows().join('\n'), /┌─ (shop|blog) /, 'back to the list of every project');
  }, { projects: ['shop', 'blog'], running: true });
});
