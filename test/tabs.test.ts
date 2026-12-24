import './own-home.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDash } from '../src/ui/dash.ts';
import { chipStrip } from '../src/ui/strip.ts';
import { layoutBar, MORE_TAB, MOUSE_OFF, MOUSE_ON, type Bar, type Tab } from '../src/ui/tabs.ts';
import { captureStdout } from './helpers.ts';

// The agents signed in on the machine running the tests would add tabs of their own.
process.env.ONECREW_AGENTS = 'none';

const project = (name: string) => ({ name, dirName: name, dir: `/w/${name}`, kind: 'scripts', reload: false, gitChanged: 0 });
const status = { root: '/w', git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], projects: [project('api'), project('web')], entries: ['api', 'web'].map((name) => ({ name, kind: 'service', project: name, state: 'running', pid: 1, startedAt: 1, exitCode: null, answers: [], tail: [] })), defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };

const SCREENS: Tab[] = [
  { id: '', title: 'Inbox', group: 'inbox' },
  { id: '+roles', title: 'Roles', group: 'roles' }, { id: '+quality', title: 'Quality', group: 'roles' },
  { id: '+projects', title: 'Projects', badge: '● 2 ✗ 1', group: 'work' }, { id: 'agents', title: 'Agents', group: 'work' }, { id: '+work', title: 'Work map', short: 'Map', group: 'work' }, { id: '+git', title: 'Git', badge: '12', group: 'work' },
  { id: '+settings', title: 'Settings', group: 'settings' }, { id: '+help', title: 'Help', group: 'settings' },
];
const drawn = (bar: Bar) => bar.segments.map((x) => x.text).join('');

test('on a 120 column bar every screen shows whichever is open, and opening one moves no other', () => {
  const first = layoutBar(SCREENS, '', 120);
  assert.deepEqual(first.hits.map((h) => h.id), SCREENS.map((t) => t.id));
  for (const t of SCREENS) {
    const bar = layoutBar(SCREENS, t.id, 120);
    assert.deepEqual(bar.hits, first.hits, `opening ${t.title} changes no column`);
    assert.deepEqual(bar.rest, []);
    assert.ok(drawn(bar).includes(`[ ${t.title}`), `${t.title} is marked open`);
  }
  assert.match(drawn(first), /│ {2}Roles {2}· {2}Quality {2}│/, 'an area is a group: dots inside it, a line after it');
});

test('a narrower bar tightens, then shortens names, and only then leaves tabs out behind a mark', () => {
  assert.match(drawn(layoutBar(SCREENS, '', 95)), /\[Inbox\]│ Roles · Quality │ .* Work map ·/);
  const short = layoutBar(SCREENS, '', 88);
  assert.match(drawn(short), / Map ·/);
  assert.deepEqual(short.rest, []);
  for (const t of SCREENS) {
    const bar = layoutBar(SCREENS, t.id, 40);
    assert.ok(drawn(bar).length <= 40, drawn(bar));
    assert.ok(bar.hits.some((h) => h.id === t.id), `${t.title} is shown while it is open`);
    assert.equal(bar.hits.at(-1)!.id, MORE_TAB);
    assert.deepEqual([...bar.hits.slice(0, -1).map((h) => h.id), ...bar.rest.map((r) => r.id)].sort(), SCREENS.map((x) => x.id).sort(), 'nothing is lost: what is not shown is listed');
  }
});

async function deck(drive: (h: { send: (bytes: string) => Promise<void>; screen: () => string }) => Promise<void>): Promise<string> {
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 150));
  try {
    const done = runDash({ call: async () => status, onEvent: () => () => undefined } as never, { run: async () => undefined });
    await wait();
    await drive({ send: async (bytes) => { written.length = 0; process.stdin.emit('data', Buffer.from(bytes)); await wait(); }, screen: () => written.join('') });
    written.length = 0;
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
    return written.join('');
  } finally { release(); process.stdin.pause(); }
}

test('a click and the keyboard both switch tabs, and mouse reporting is reset on the way out', async () => {
  // The running projects sit on a second row under Projects.
  const bar = layoutBar([{ id: '', title: 'Inbox', group: 'a' }, { id: '+roles', title: 'Roles', group: 'b' }, { id: '+quality', title: 'Quality', group: 'b' }, { id: '+projects', title: 'Projects', badge: '● 2', group: 'c' }, { id: 'agents', title: 'Agents', group: 'c' }, { id: '+work', title: 'Work map', short: 'Map', group: 'c' }, { id: '+git', title: 'Git', group: 'c' }, { id: '+settings', title: 'Settings', group: 'd' }, { id: '+help', title: 'Help', group: 'd' }], '', 99);
  const projects = bar.hits.find((h) => h.id === '+projects')!;
  const nested = chipStrip([{ id: '', label: 'Overview' }, { id: 'api', label: '● api' }, { id: 'web', label: '● web' }], 'api', 99);
  const web = nested.hits.find((h) => h.id === 'web')!;
  const click = (x: number, y: number) => `[<0;${x};${y}M[<0;${x};${y}m`;
  const out = await deck(async ({ send, screen }) => {
    await send(click(projects.from + 1, 5));
    assert.match(screen(), /Overview[^\n]*● api[^\n]*● web/, 'the projects overview with its sub-tabs');
    assert.ok(!screen().includes(';1m0'), 'the report never reaches the prompt');
    await send(click(web.from + 1, 7));
    assert.match(screen(), /\┌─ web /, 'a click on a nested tab');
    await send(click(3, 5));
    assert.match(screen(), /\[ ?Inbox ?\]/, 'a click on Inbox goes back');
    await send('[1;5D');
    assert.match(screen(), /\[ ?Help ?\]/, 'Ctrl+Left from the first tab goes round to the last');
    await send('[1;5D');
    assert.match(screen(), /\[ ?Settings ?\][\s\S]*Workspace[\s\S]*Accounts/, 'and then to Settings');
    await send('1');
    assert.match(screen(), /\[ ?Inbox ?\]/, 'Alt+1');
    await send('3');
    assert.match(screen(), /\[ ?Projects[^\n]*\]/, 'Alt+3 opens the first of the work screens');
    await send('1');
  });
  assert.ok(out.includes(MOUSE_OFF) && !out.includes(MOUSE_ON));
});

test('mouse reporting is reset when the first draw throws', async () => {
  const written: string[] = [];
  const release = captureStdout(written);
  try {
    await assert.rejects(runDash({ call: async () => ({ ...status, projects: null }), onEvent: () => () => undefined } as never, { run: async () => undefined }));
  } finally { release(); process.stdin.pause(); }
  assert.ok(written.join('').lastIndexOf(MOUSE_OFF) > written.join('').lastIndexOf(MOUSE_ON));
});

test('the Git tab opens by click, key and command, shows the repository, and leaves the project tabs as they were', async () => {
  const methods: string[] = [];
  const answers: Record<string, unknown> = {
    status,
    'git.status': { branch: 'feature', detached: false, head: 'abc12345', upstream: 'origin/feature', ahead: 2, behind: 0, staged: [], unstaged: [{ path: 'src/x.ts', code: 'M' }], untracked: [], conflicted: [], operation: null, stashes: 0, clean: false },
    'git.branches': [{ name: 'feature', current: true, upstream: 'origin/feature', merged: false, last: '' }],
    'git.log': [{ hash: 'abc12345def', date: '2026-12-04', author: 'a', subject: 'add the thing' }],
  };
  const client = { call: async (m: string) => { methods.push(m); return m in answers ? answers[m] : status; }, onEvent: () => () => undefined };
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 200));
  try {
    const done = runDash(client as never, { run: async () => undefined });
    try {
    await wait();
    const row5 = () => (/\u001b\[5;1H([^\u001b]*)/.exec(written.join(''))?.[1] ?? '');
    const click = (x: number) => { written.length = 0; process.stdin.emit('data', Buffer.from(`\u001b[<0;${x};5M\u001b[<0;${x};5m`)); };
    assert.match(row5(), /Projects[\s\S]*Agents[\s\S]*Work map[\s\S]*Git[\s\S]*Settings/, 'Git is on the bar from the start');
    click(row5().indexOf('Git') + 2);
    await wait();
    await wait();
    const screen = written.join('');
    assert.match(screen, /\[ ?Git ?\]/);
    assert.match(screen, /feature {2}->  origin\/feature, 2 ahead/);
    assert.match(screen, /modified +src\/x\.ts/);
    assert.match(screen, /add the thing/);
    assert.ok(methods.includes('git.status'));
    written.length = 0;
    process.stdin.emit('data', Buffer.from('\u001b1'));
    await wait();
    assert.match(written.join(''), /\[ ?Inbox ?\]/);
    } finally {
      // Esc on a screen goes back to the Inbox; on the Inbox it leaves.
      process.stdin.emit('keypress', undefined, { name: 'escape' });
      await wait();
      process.stdin.emit('keypress', undefined, { name: 'escape' });
      await done;
    }
  } finally { release(); process.stdin.pause(); }
});

test('a row\'s action on the Git tab is clicked: staging runs at once, and a commit waits in the input', async () => {
  const ran: string[] = [];
  const answers: Record<string, unknown> = {
    status,
    'git.status': { branch: 'feature', detached: false, head: 'abc', upstream: null, ahead: 0, behind: 0, staged: [], unstaged: [{ path: 'src/x.ts', code: 'M' }], untracked: [], conflicted: [], operation: null, stashes: 0, clean: false },
  };
  const client = { call: async (m: string) => (m in answers ? answers[m] : []), onEvent: () => () => undefined };
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 300));
  const screen = () => written.join('');
  // The latest drawing of the row that holds a word, with where the word is on it.
  const spot = (word: string, holds: string) => {
    const rows = [...screen().matchAll(/\u001b\[(\d+);1H(.*?)(?=\u001b\[\d+;1H|$)/gs)].map((m) => ({ y: Number(m[1]), text: m[2]!.replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '') }));
    const row = rows.filter((r) => r.text.includes(word) && r.text.includes(holds)).at(-1)!;
    return `\u001b[<0;${row.text.lastIndexOf(word) + 1};${row.y}M\u001b[<0;${row.text.lastIndexOf(word) + 1};${row.y}m`;
  };
  try {
    const done = runDash(client as never, { run: async (line) => { ran.push(line); } });
    await wait();
    for (const c of 'tab git') process.stdin.emit('keypress', c, { name: c });
    process.stdin.emit('keypress', '\r', { name: 'return' });
    await wait();
    process.stdin.emit('data', Buffer.from(spot('stage', 'src/x.ts')));
    await wait();
    assert.deepEqual(ran, ['git stage src/x.ts']);
    process.stdin.emit('data', Buffer.from(spot('[ Commit ]', '->')));
    await wait();
    assert.deepEqual(ran, ['git stage src/x.ts'], 'a commit is not run by a click');
    assert.match(screen(), /git commit -m ""[\s\S]*|press Enter to run it/);
    for (let i = 0; i < 20; i++) process.stdin.emit('keypress', undefined, { name: 'backspace' });
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await wait();
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); }
});

test('with colour the open tab is marked by its colour alone, at both levels; without colour, by brackets of the same width', async () => {
  const { setColor, colorEnabled } = await import('../src/ui/ansi.ts');
  const tabs = [{ id: '', title: 'Home' }, { id: '+git', title: 'Git' }];
  const chips = [{ id: '', label: 'Overview' }, { id: 'log', label: 'History' }];
  try {
    setColor(true);
    const bar = layoutBar(tabs, '+git', 80);
    const strip = chipStrip(chips, 'log', 80);
    assert.doesNotMatch(bar.segments.map((s) => s.text).join(''), /\[|\]/, 'no brackets on the top bar');
    assert.ok(bar.segments.find((s) => s.active)!.text.includes('Git'), 'the open tab is the one drawn in its colour');
    assert.doesNotMatch(strip.text, /\[|\]/, 'no brackets on the sub-tabs');
    assert.doesNotMatch(strip.under, /━/, 'no heavy line under the open sub-tab');
    assert.equal(strip.text.slice(strip.active.from - 1, strip.active.to).trim(), 'History');
    setColor(false);
    const plainBar = layoutBar(tabs, '+git', 80);
    const plainStrip = chipStrip(chips, 'log', 80);
    assert.match(plainBar.segments.map((s) => s.text).join(''), /\[ Git \]/);
    assert.match(plainStrip.text, /\[ History \]/);
    assert.equal(plainStrip.text.length, strip.text.length, 'the same width either way');
  } finally { setColor(colorEnabled()); }
});

test('a command run from a tab leaves that tab open; only choosing a project moves to its tab', async () => {
  let chosen: string | null = null;
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 200));
  try {
    const done = runDash({ call: async () => status, onEvent: () => () => undefined } as never, { run: async (line) => { if (line.startsWith('use ')) chosen = line.slice(4); return undefined; }, active: () => chosen });
    await wait();
    const type = async (line: string) => {
      for (const ch of line) process.stdin.emit('keypress', ch, { name: ch });
      process.stdin.emit('keypress', '\r', { name: 'return' });
      await wait();
    };
    try {
    await type('tab work');
    written.length = 0;
    await type('work add something');
    assert.doesNotMatch(written.join(''), /\[ Inbox \]/, 'still on the work map');
    written.length = 0;
    await type('use web');
    assert.match(written.join(''), /\┌─ web /, 'use opens the project');
    } finally {
    for (let i = 0; i < 2; i++) { process.stdin.emit('keypress', undefined, { name: 'escape' }); await wait(); }
    await done;
    }
  } finally { release(); process.stdin.pause(); }
});

test('a drag that starts on the tab bar selects and copies nothing', async () => {
  await deck(async ({ send, screen }) => {
    const at = (kind: number, x: number, end = 'M') => `\u001b[<${kind};${x};5${end}`;
    await send(at(0, 3) + at(32, 40) + at(0, 40, 'm'));
    assert.ok(!screen().includes('\u001b]52;'), 'nothing was sent to the clipboard');
  });
});

test('the Git tab scopes to the workspace or one project, by chip and by command, and branches stay repository-wide', async () => {
  const calls: { method: string; project?: string }[] = [];
  const gitStatus = (path: string) => ({ branch: 'feature', detached: false, head: 'abc12345', upstream: 'origin/feature', ahead: 2, behind: 0, staged: [], unstaged: [{ path, code: 'M' }], untracked: [], conflicted: [], operation: null, stashes: 0, clean: false });
  const answers: Record<string, unknown> = {
    status,
    'git.branches': [{ name: 'feature', current: true, upstream: 'origin/feature', merged: false, last: '' }],
    'git.log': [{ hash: 'abc12345def', date: '2026-12-08', author: 'a', subject: 'add the thing' }],
  };
  const client = {
    call: async (m: string, p?: { project?: string }) => {
      calls.push({ method: m, ...(p?.project ? { project: p.project } : {}) });
      if (m === 'git.status') return gitStatus(p?.project ? `${p.project}/src/x.ts` : 'src/x.ts');
      return m in answers ? answers[m] : status;
    },
    onEvent: () => () => undefined,
  };
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 250));
  const screen = () => written.join('');
  // The latest drawing of the row that holds a word, and where the word sits on it.
  const rowWith = (word: string) => {
    const rows = [...screen().matchAll(/\u001b\[(\d+);1H(.*?)(?=\u001b\[\d+;1H|$)/gs)].map((m) => ({ y: Number(m[1]), text: m[2]!.replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '') }));
    return rows.filter((r) => r.text.includes(word)).at(-1)!;
  };
  const click = (row: { y: number; text: string }, word: string) => {
    const x = row.text.lastIndexOf(word) + 1;
    return `\u001b[<0;${x};${row.y}M\u001b[<0;${x};${row.y}m`;
  };
  const type = async (line: string) => {
    for (const ch of line) process.stdin.emit('keypress', ch, { name: ch });
    process.stdin.emit('keypress', '\r', { name: 'return' });
    await wait();
  };
  try {
    const done = runDash(client as never, { run: async () => undefined });
    try {
      await wait();
      await type('tab git');
      assert.match(screen(), /\[ Workspace \]/, 'the scope strip names the open scope');
      assert.match(screen(), /  api  │  web  /, 'one chip per project');
      assert.match(screen(), /modified +src\/x\.ts/, 'the workspace repository shows its own paths');
      assert.ok(calls.some((c) => c.method === 'git.status' && !c.project));
      assert.ok(calls.every((c) => c.method !== 'git.branches' || !c.project), 'branches are read repository-wide');
      await type('tab git api');
      assert.match(screen(), /\[ api \]/, 'the project chip is the open scope');
      assert.match(screen(), /modified +api\/src\/x\.ts/, 'the project\'s paths');
      assert.ok(calls.some((c) => c.method === 'git.status' && c.project === 'api'), 'the status read is scoped');
      const strip = rowWith('Workspace');
      written.length = 0;
      process.stdin.emit('data', Buffer.from(click(strip, 'web')));
      await wait();
      assert.match(screen(), /\[ web \]/);
      assert.match(screen(), /modified +web\/src\/x\.ts/);
      assert.ok(calls.some((c) => c.method === 'git.status' && c.project === 'web'), 'a click scopes too');
      written.length = 0;
      await type('tab git nope');
      assert.match(screen(), /no project 'nope' to scope the Git tab/, 'an unknown name is refused with the list');
    } finally {
      process.stdin.emit('keypress', undefined, { name: 'escape' });
      await wait();
      process.stdin.emit('keypress', undefined, { name: 'escape' });
      await done;
    }
  } finally { release(); process.stdin.pause(); }
});
