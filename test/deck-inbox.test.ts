// The deck opens on the Inbox: what the assistants found comes first. Every screen is reached by its place, its key and
// its typed command, older names included.
import './own-home.ts';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { runDash } from '../src/ui/dash.ts';
import { addNote, RoleStore } from '../src/core/roles/store.ts';
import { captureStdout } from './helpers.ts';

process.env.ONECREW_AGENTS = 'none';

const project = (name: string) => ({ name, dirName: name, dir: `/w/${name}`, kind: 'scripts', reload: false, gitChanged: 0 });
const status = (root: string) => ({ root, git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], projects: [project('web')], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } });

async function deck(root: string, drive: (h: { type: (line: string) => Promise<string>; key: (sequence: string) => Promise<string>; first: string }) => Promise<void>): Promise<void> {
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 250));
  const plain = () => written.join('').replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '\n');
  try {
    const done = runDash({ root, call: async (m: string) => (m === 'status' ? status(root) : []), onEvent: () => () => undefined } as never, { run: async () => undefined });
    await wait();
    const first = plain();
    const type = async (line: string) => { written.length = 0; for (const c of line) process.stdin.emit('keypress', c, { name: c }); process.stdin.emit('keypress', '\r', { name: 'return' }); await wait(); return plain(); };
    const key = async (sequence: string) => { written.length = 0; process.stdin.emit('data', Buffer.from(sequence)); await wait(); return plain(); };
    try { await drive({ type, key, first }); } finally {
      await type('home');
      process.stdin.emit('keypress', undefined, { name: 'escape' });
      await done;
    }
  } finally { release(); process.stdin.pause(); }
}

test('with open Inbox items the deck opens on the Inbox, items before anything else', async () => {
  const root = `/w-inbox-${process.pid}`;
  const store = new RoleStore(root);
  addNote(store, 'cto', 'Two services have no owner', ['api and worker list no owner'], 1);
  addNote(store, 'cfo', 'The cloud bill rose 40% this month', ['from the billing export'], 2);
  await deck(root, async ({ first }) => {
    assert.match(first, /\[ ?Inbox 2 ?\]/, 'the first tab is the Inbox, with its count');
    const body = first.slice(first.search(/\[ ?Inbox 2 ?\]/));
    const at = (text: string) => body.indexOf(text);
    assert.ok(at('Inbox: 2 items for you') >= 0, body);
    assert.ok(at('The cloud bill rose 40% this month') > at('Inbox: 2 items for you'), 'newest first at the same severity');
    assert.ok(at('Two services have no owner') > at('The cloud bill rose 40% this month'));
    assert.ok(at('Two services have no owner') < at('Try next'), 'the Inbox comes before the rest of the first screen');
    assert.match(body, /I-0002[\s\S]*cfo/);
  });
});

test('an Inbox that cannot be read says so instead of showing nothing', async () => {
  const root = `/w-broken-${process.pid}`;
  const store = new RoleStore(root);
  mkdirSync(store.dir, { recursive: true });
  writeFileSync(`${store.dir}/state.json`, '{ not json');
  await deck(root, async ({ first }) => {
    assert.match(first, /\[ ?Inbox ! ?\]/);
    assert.match(first, /The Inbox could not be read/);
    assert.doesNotMatch(first, /Nothing needs you right now/);
  });
});

test('every place is shown whichever is open, and each is reached by its command, its key and its older names', async () => {
  await deck(`/w-nav-${process.pid}`, async ({ type, key }) => {
    const bar = (text: string) => text.split('\n').findLast((l) => /Inbox.*Agents.*Work.*Projects/.test(l)) ?? '';
    const lands: [string, RegExp, string][] = [
      ['tab home', /Inbox/, 'Inbox'],
      ['tab projects', /web/, 'Projects'],
      ['tab agents', /Context/, 'Agents'],
      ['tab work', /\[ Tasks \]/, 'Work'],
      ['tab work runs', /\[ Runs \]/, 'Work'],
      ['tab git', /\[ Changes \]/, 'Code'],
      ['tab quality', /\[ Checks \]/, 'Code'],
      ['tab code releases', /\[ Releases \]/, 'Code'],
      ['tab roles', /\[ Assistants \]/, 'Company'],
      ['tab company people', /\[ People \]/, 'Company'],
      ['tab settings', /\[ General \]/, 'Settings'],
      ['tab web', /┌─ web /, 'Projects'],
      ['tab inbox', /Inbox/, 'Inbox'],
    ];
    for (const [command, screen, open] of lands) {
      const text = await type(command);
      assert.match(text, screen, command);
      assert.match(bar(text), new RegExp(`\\[${open}[^\\]]*\\]`), `${command}: ${open} is marked open`);
      assert.match(bar(text).replace(/[[\]]/g, ' ').replace(/ +/g, ' ').trim(), /^Inbox( \S+)? Agents( \S)? Work Projects( [●✗]\d+)* Code( \d+)? Company Settings$/, command);
    }
    assert.match(await type('tab help'), /search commands here/);
    for (const [n, open] of [[2, 'Agents'], [5, 'Code'], [7, 'Settings'], [1, 'Inbox']] as const) {
      assert.match(bar(await key(`\u001b${n}`)), new RegExp(`\\[${open}[^\\]]*\\]`), `Alt+${n}`);
    }
  });
});
