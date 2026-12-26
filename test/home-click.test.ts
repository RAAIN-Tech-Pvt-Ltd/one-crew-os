import './own-home.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDash } from '../src/ui/dash.ts';
import { captureStdout } from './helpers.ts';

// The agents signed in on the machine running the tests would add tabs of their own.
process.env.ONECREW_AGENTS = 'none';

const project = (name: string) => ({ name, dirName: name, dir: `/w/${name}`, kind: 'scripts', reload: false, gitChanged: 0 });
const status = { root: '/w', git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], projects: [project('api'), project('web')], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };

test('Home shows the next work item, and a click on a project line opens its tab', async () => {
  const client = { call: async (m: string) => (m === 'work.next' ? { item: { id: 'W-7', title: 'Fix\u001b[31m the thing' } } : m === 'status' ? status : []), onEvent: () => () => undefined };
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 200));
  try {
    const done = runDash(client as never, { run: async () => undefined });
    await wait();
    assert.match(written.join(''), /Next work[\s\S]*W-7 +next +Fix /);
    written.length = 0;
    for (const c of 'tab projects') process.stdin.emit('keypress', c, { name: c });
    process.stdin.emit('keypress', '\r', { name: 'return' });
    await wait();
    const screen = written.join('');
    const row = Number([...screen.matchAll(/\u001b\[(\d+);1H([^\u001b]*(?:\u001b\[[\d;]*m[^\u001b]*)*)/g)].find((m) => / web +stopped/.test(m[2]!))![1]);
    written.length = 0;
    // The first click chooses the project, the second opens it.
    for (let i = 0; i < 2; i++) { process.stdin.emit('data', Buffer.from(`\u001b[<0;6;${row}M\u001b[<0;6;${row}m`)); await wait(); }
    assert.match(written.join(''), /\[ ?Projects ?\][\s\S]*\┌─ web /);
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); }
});
