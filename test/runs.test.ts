import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS, RunStore, canMove } from '../src/core/runs/store.ts';
import { RunRecorder } from '../src/core/runs/record.ts';
import { planLines, runsCommand, usageLine } from '../src/core/runs/cli.ts';
import { runsStream } from '../src/core/runs/api.ts';
import { timelineLines, toolLines } from '../src/core/runs/timeline.ts';
import { readLine } from '../src/core/agentpane/adapters.ts';
import { sideRunLines } from '../src/core/runs/side.ts';
import { WebHost } from '../src/web/server.ts';

const fresh = () => { const home = mkdtempSync(join(tmpdir(), 'runs-')); return { home, store: new RunStore(join(home, 'ws'), home), done: () => rmSync(home, { recursive: true, force: true }) }; };
const make = (s: RunStore, pid?: number) => s.create({ session: 's1', provider: 'claude', account: 'a', request: 'fix the bug', ...(pid ? { pid } : {}) });

test('a run starts CREATED, and events are numbered in order', () => {
  const { store, done } = fresh();
  try {
    const r = make(store);
    assert.equal(r.state, 'CREATED');
    store.move(r.id, 'UNDERSTANDING');
    store.note(r.id, 'tool', { name: 'Read', detail: 'a.ts' });
    assert.deepEqual(store.events(r.id).map((e) => [e.seq, e.type]), [[1, 'created'], [2, 'state'], [3, 'tool']]);
    assert.deepEqual(store.events(r.id, 2).map((e) => e.seq), [3], 'replay after a number gives only what was missed');
    assert.equal(new Set(store.events(r.id).map((e) => e.id)).size, 3, 'ids are unique, so a repeat can be dropped');
  } finally { done(); }
});

test('final states are final, and a cancelled run is never reported completed', () => {
  const { store, done } = fresh();
  try {
    const r = make(store);
    assert.ok(canMove('BLOCKED', 'EXECUTING'));
    assert.ok(!canMove('COMPLETED', 'EXECUTING'));
    assert.ok(!canMove('EXECUTING', 'CREATED'));
    store.cancel(r.id);
    const end = store.finish(r.id, true, 'all done', false);
    assert.equal(end?.state, 'CANCELLED');
    assert.equal(store.move(r.id, 'EXECUTING'), undefined);
  } finally { done(); }
});

import { verificationOf, verificationLine } from '../src/core/runs/verification.ts';

test('a run whose process is gone becomes BLOCKED and says why', () => {
  const { store, done } = fresh();
  try {
    const r = make(store, 2 ** 22 + 12345);
    const seen = store.list().find((x) => x.id === r.id)!;
    assert.equal(seen.state, 'BLOCKED');
    assert.match(seen.errors[0]!, /process/);
    const live = make(store, process.pid);
    assert.equal(store.list().find((x) => x.id === live.id)!.state, 'CREATED');
  } finally { done(); }
});

test('secrets are redacted and text is bounded before anything is written', () => {
  const { store, home, done } = fresh();
  try {
    const key = `sk-ant-api03-${'a'.repeat(40)}`;
    const r = store.create({ session: 's1', provider: 'claude', account: 'a', request: `use ${key} ${'x'.repeat(5000)}` });
    store.note(r.id, 'command', { command: `curl -H ${key}` });
    const all = JSON.stringify([store.get(r.id), store.events(r.id)]);
    assert.ok(!all.includes(key));
    assert.ok(store.get(r.id)!.request.length <= LIMITS.text);
    assert.ok(!readFileSync(join(store.dir, r.id, 'events.jsonl'), 'utf8').includes(key));
    void home;
  } finally { done(); }
});

test('a log at its cap keeps only critical events, so it cannot grow without bound', () => {
  const { store, done } = fresh();
  try {
    const r = make(store);
    const rec = store.get(r.id)!;
    writeFileSync(join(store.dir, r.id, 'record.json'), JSON.stringify({ ...rec, seq: LIMITS.events }));
    assert.equal(store.event(r.id, 'tool', { name: 'Read' }), undefined);
    assert.ok(store.event(r.id, 'error', { text: 'boom' }));
  } finally { done(); }
});

test('only the newest runs are kept, and unfinished ones never removed', () => {
  const { store, done } = fresh();
  try {
    const open = make(store, process.pid);
    for (let i = 0; i < LIMITS.runs + 5; i++) { const r = make(store); store.finish(r.id, true, '', false); }
    const ids = store.list().map((r) => r.id);
    assert.ok(ids.includes(open.id));
    assert.ok(ids.length <= LIMITS.runs + 1);
  } finally { done(); }
});

test('the recorder maps tools to phases, files and a refused tool ends BLOCKED', () => {
  const { store, done } = fresh();
  try {
    const r = make(store);
    const rec = new RunRecorder(store, r.id, () => assert.fail('recording failed'));
    rec.start();
    rec.on({ kind: 'tool', name: 'Read', detail: 'src/a.ts' });
    assert.equal(store.get(r.id)!.state, 'INSPECTING');
    rec.on({ kind: 'tool', name: 'Edit', detail: 'src/a.ts' });
    rec.on({ kind: 'tool', name: 'Bash', detail: 'npm test' });
    rec.test('npm test', false);
    assert.equal(store.get(r.id)!.state, 'VALIDATING');
    rec.on({ kind: 'usage', input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.01 });
    rec.on({ kind: 'text', text: 'summary' });
    rec.on({ kind: 'denied', tool: 'Write' });
    rec.end(true);
    const s = store.get(r.id)!;
    assert.equal(s.state, 'BLOCKED');
    assert.deepEqual([s.toolCalls, s.inspected, s.modified, s.commands, s.tests, s.tokens.output, s.report], [3, ['src/a.ts'], ['src/a.ts'], ['npm test'], [{ command: 'npm test', ok: false }], 5, 'summary']);
    assert.equal(s.approvals[0]!.decision, 'refused');
  } finally { done(); }
});

test('runs show, events --after and cancel answer from the store', async () => {
  const { store, done } = fresh();
  try {
    const r = make(store);
    store.move(r.id, 'EXECUTING');
    const lines: string[] = [];
    const io = { store, out: (t: string) => lines.push(t) };
    assert.equal(await runsCommand(['list', '--json'], io), 0);
    assert.equal(JSON.parse(lines.pop()!).runs[0].id, r.id);
    assert.equal(await runsCommand(['events', 'last', '--after', '1', '--json'], io), 0);
    assert.deepEqual(lines.map((l) => JSON.parse(l).seq), [2]);
    assert.equal(await runsCommand(['cancel', r.id], io), 0);
    assert.equal(await runsCommand(['cancel', r.id], io), 1, 'a finished run cannot be cancelled again');
    assert.equal(store.get(r.id)!.state, 'CANCELLED');
    assert.equal(await runsCommand(['show', 'nope'], io), 1);
  } finally { done(); }
});

// A turn against a stand-in program: the run is recorded from what the program prints, and cancelling ends it.
import { mkdirSync } from 'node:fs';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { runTurn } from '../src/core/agentpane/turn.ts';
import { sessionBoard } from '../src/core/agentpane/board.ts';

function turnFixture(script: string) {
  const home = mkdtempSync(join(tmpdir(), 'runs-turn-'));
  const root = join(home, 'ws');
  mkdirSync(root);
  const fake = join(home, 'fake.cjs');
  writeFileSync(fake, script);
  const command = join(home, process.platform === 'win32' ? 'fake.cmd' : 'fake.sh');
  writeFileSync(command, process.platform === 'win32' ? `@node "${fake}"\r\n` : `#!/bin/sh\nexec node "${fake}"\n`, { mode: 0o755 });
  const panes = new PaneStore(root, home);
  const s = panes.create('claude', '');
  panes.put(s.id, 'look at a.ts');
  const env = { ...process.env, ONECREW_AGENT_CLAUDE_COMMAND: command, ONECREW_HOME: home };
  return { home, root, panes, s, env, runs: new RunStore(root, home) };
}

test('a turn is recorded as a run: tools, files, final state', async () => {
  const f = turnFixture("process.stdin.resume();process.stdin.on('end',()=>{const o=(x)=>console.log(JSON.stringify(x));o({type:'system',session_id:'abc'});o({type:'assistant',message:{content:[{type:'tool_use',id:'t1',name:'Read',input:{file_path:'a.ts'}}]}});o({type:'assistant',message:{content:[{type:'text',text:'looked'}]}});o({type:'result',session_id:'abc'})})");
  try {
    assert.equal(await runTurn(f.root, f.s.id, () => undefined, f.env, f.panes), 0);
    const [r] = f.runs.list();
    assert.equal(r!.state, 'COMPLETED');
    assert.equal(r!.session, f.s.id);
    assert.deepEqual(r!.inspected, ['a.ts']);
    assert.equal(r!.report, 'looked');
    assert.equal(f.runs.events(r!.id).at(-1)!.type, 'completed');
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test('cancelling a run from outside ends its process and it stays CANCELLED', async () => {
  const f = turnFixture("process.stdin.resume();setTimeout(()=>{},60000)");
  try {
    const turn = runTurn(f.root, f.s.id, () => undefined, f.env, f.panes);
    for (let i = 0; i < 100 && !f.runs.list().length; i++) await new Promise((ok) => setTimeout(ok, 50));
    assert.ok(f.runs.cancel(f.runs.list()[0]!.id));
    const t0 = Date.now();
    assert.equal(await turn, 1);
    assert.ok(Date.now() - t0 < 15_000, 'the process was ended, not waited out');
    assert.equal(f.runs.list()[0]!.state, 'CANCELLED');
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

import { runsEndpoint } from '../src/core/runs/api.ts';

test('a browser that reconnects asks for the events after the last number it holds', async () => {
  const { store, done } = fresh();
  const host = new WebHost({ endpoints: { runs: runsEndpoint(store) } });
  const started = await host.start();
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const r = make(store);
    store.move(r.id, 'EXECUTING');
    store.note(r.id, 'tool', { name: 'Bash', detail: 'ls' });
    const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual' });
    await login.arrayBuffer();
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const get = async (q: string) => { const res = await fetch(`${base}/api/runs${q}`, { headers: { cookie } }); const body = (res.ok ? await res.json() : await res.text()) as { runs: { id: string }[]; events: { seq: number }[] }; return { status: res.status, body }; };
    assert.equal((await get('')).body.runs[0]!.id, r.id);
    assert.deepEqual((await get(`?id=${r.id}&after=1`)).body.events.map((e) => e.seq), [2, 3]);
    assert.equal((await get('?id=r-none')).status, 500);
  } finally { await host.stop(); done(); }
});

test('a run answers truthfully whether it is verified: five states, each resting on its checks', () => {
  const { store, done } = fresh();
  try {
    const none = make(store);
    store.finish(none.id, true, 'done', false);
    assert.deepEqual(verificationOf(store.get(none.id)!), { state: 'UNVERIFIED', why: 'the run ended (completed) without running a check' });
    assert.match(verificationLine(store.get(none.id)!), /verification: UNVERIFIED - the run ended \(completed\) without running a check/);

    const ok2 = make(store, process.pid);
    store.note(ok2.id, 'test', { command: 'npm test', ok: true });
    store.note(ok2.id, 'test', { command: 'tsc', ok: true });
    store.finish(ok2.id, true, 'done', false);
    assert.deepEqual(verificationOf(store.get(ok2.id)!), { state: 'VERIFIED', why: '2 check(s) passed' });

    const open = make(store, process.pid);
    store.move(open.id, 'INSPECTING', 'reading');
    store.note(open.id, 'test', { command: 'npm test', ok: true });
    assert.deepEqual(verificationOf(store.get(open.id)!), { state: 'PARTIALLY VERIFIED', why: '1 check(s) passed; the run is still inspecting' });

    const bad = make(store, process.pid);
    store.note(bad.id, 'test', { command: 'npm test', ok: false });
    store.finish(bad.id, false, 'failed', false);
    assert.deepEqual(verificationOf(store.get(bad.id)!), { state: 'FAILED', why: '1 of 1 check(s) failed' });

    const blocked = make(store, process.pid);
    store.move(blocked.id, 'BLOCKED', 'a tool was refused');
    assert.deepEqual(verificationOf(store.get(blocked.id)!), { state: 'BLOCKED', why: 'the run was blocked before it finished' });
  } finally { done(); }
});

test('the endpoint, the page and runs show carry the same derived verification, so no client computes it twice', async () => {
  const { store, done } = fresh();
  const host = new WebHost({ endpoints: { runs: runsEndpoint(store) }, streams: { runs: runsStream(store) } });
  const started = await host.start();
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const r = make(store);
    store.note(r.id, 'test', { command: 'npm test', ok: true });
    store.finish(r.id, true, 'done', false);
    const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual' });
    await login.arrayBuffer();
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const list = (await (await fetch(`${base}/api/runs`, { headers: { cookie } })).json()) as { runs: { id: string; verification: { state: string; why: string } }[] };
    assert.deepEqual([list.runs[0]!.id, list.runs[0]!.verification.state, list.runs[0]!.verification.why], [r.id, 'VERIFIED', '1 check(s) passed']);
    const one = (await (await fetch(`${base}/api/runs?id=${r.id}`, { headers: { cookie } })).json()) as { run: { verification: { state: string } } };
    assert.equal(one.run.verification.state, 'VERIFIED');
    const page = await (await fetch(`${base}/status`, { headers: { cookie } })).text();
    assert.match(page, /<th>verified<\/th>/);
    const out: string[] = [];
    assert.equal(await runsCommand(['show', r.id], { out: (t) => out.push(t), store }), 0);
    assert.match(out.join('\n'), /verification: VERIFIED - 1 check\(s\) passed/);
  } finally { await host.stop(); done(); }
});

test('a run and its history survive a restart: a new store reads them and carries on numbering', () => {
  const { home, store, done } = fresh();
  try {
    const r = make(store, process.pid);
    store.move(r.id, 'INSPECTING');
    store.note(r.id, 'file', { path: 'a.ts', write: false });
    const again = new RunStore(join(home, 'ws'), home);
    const got = again.get(r.id)!;
    assert.equal(got.state, 'INSPECTING');
    assert.deepEqual(got.inspected, ['a.ts']);
    assert.deepEqual(again.events(r.id).map((e) => e.seq), [1, 2, 3]);
    again.note(r.id, 'tool', { name: 'Edit', detail: 'a.ts' });
    assert.deepEqual(again.events(r.id).map((e) => e.seq), [1, 2, 3, 4], 'numbering continues, so no event is repeated');
    assert.equal(again.list().length, 1);
  } finally { done(); }
});

test('a connected browser is sent new events at once, a reconnecting one gets what it missed, and the stream ends with the run', async () => {
  const { store, done } = fresh();
  const host = new WebHost({ endpoints: {}, streams: { runs: runsStream(store) } });
  const started = await host.start();
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const r = make(store);
    store.move(r.id, 'EXECUTING');
    const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual' });
    await login.arrayBuffer();
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    assert.equal((await fetch(`${base}/api/runs/stream?id=${r.id}`)).status, 401, 'no session, no stream');
    assert.equal((await fetch(`${base}/api/nope/stream`, { headers: { cookie } })).status, 404);

    const read = async (headers: Record<string, string>, until: (text: string) => boolean): Promise<string> => {
      const res = await fetch(`${base}/api/runs/stream?id=${r.id}`, { headers: { cookie, ...headers } });
      const reader = res.body!.getReader();
      let text = '';
      for (let i = 0; i < 40 && !until(text); i++) { const { value, done: over } = await reader.read(); if (over) break; text += new TextDecoder().decode(value); }
      await reader.cancel();
      return text;
    };
    const ids = (t: string) => [...t.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    assert.deepEqual(ids(await read({}, (t) => ids(t).length >= 2)), [1, 2], 'a new client gets the history in order');
    assert.deepEqual(ids(await read({ 'last-event-id': '1' }, (t) => ids(t).length >= 1)), [2], 'a reconnecting client gets only what it missed');

    const live = read({ 'last-event-id': '2' }, (t) => ids(t).length >= 1);
    await new Promise((res) => setTimeout(res, 200));
    store.note(r.id, 'tool', { name: 'Bash', detail: 'ls' });
    assert.deepEqual(ids(await live), [3], 'an event written while connected arrives without asking');

    store.cancel(r.id);
    const ended = await read({ 'last-event-id': '4' }, (t) => t.includes('event: end'));
    assert.match(ended, /event: end/, 'the stream closes once the run is final and drained');
  } finally { await host.stop(); done(); }
});

test('the status page lists the agent runs and follows one live', async () => {
  const { store, done } = fresh();
  const host = new WebHost({ endpoints: { runs: runsEndpoint(store) }, streams: { runs: runsStream(store) } });
  const started = await host.start();
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const r = make(store);
    store.move(r.id, 'WAITING_FOR_APPROVAL', 'asking about Bash');
    const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual' });
    await login.arrayBuffer();
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const page = await (await fetch(`${base}/status`, { headers: { cookie } })).text();
    assert.match(page, /<h3>agent runs<\/h3>/);
    assert.match(page, /api\/runs\/stream\?id=' \+ encodeURIComponent\(id\)/, 'a run is followed through the server-sent stream, not by asking again');
    assert.match(page, /WAITING_FOR_APPROVAL' \? 'waiting'/, 'a run asking for a person is marked, not shown as plain running');
    const list = (await (await fetch(`${base}/api/runs`, { headers: { cookie } })).json()) as { runs: { id: string }[] };
    assert.equal(list.runs[0]!.id, r.id, "the page's rows come from the same endpoint the terminal uses");
  } finally { await host.stop(); done(); }
});

test('the timeline groups what was recorded into phases, numbers the tools, and says what is not recorded', async () => {
  const { store, done } = fresh();
  try {
    const r = make(store, process.pid);
    const rec = new RunRecorder(store, r.id, () => undefined);
    rec.start();
    rec.on({ kind: 'tool', name: 'Read', detail: 'a.ts' });
    rec.on({ kind: 'tool', name: 'Edit', detail: 'a.ts' });
    rec.on({ kind: 'denied', tool: 'Bash' });
    rec.test('npm test', true);
    const lines = timelineLines(store.get(r.id)!, store.events(r.id, 0, 1000));
    const text = lines.join('\n');
    assert.match(text, /investigation +INSPECTING/);
    assert.match(text, /execution +EXECUTING/);
    assert.match(text, /validation +VALIDATING +\S+ +running/, 'the open phase is running, not ended');
    assert.match(text, /#1 Read {2}a\.ts/);
    assert.match(text, /#2 Edit {2}a\.ts/);
    assert.match(text, /approval: Bash refused/);
    assert.match(text, /test passed: npm test/);
    assert.match(text, /a sub-agent's calls, are recorded only for the providers that send them/, 'it never claims a sub-agent ran');
    assert.doesNotMatch(text, /sub-agent made/);
    assert.doesNotMatch(text, /%/, 'no invented percentage');

    const tool = toolLines(store.get(r.id)!, store.events(r.id, 0, 1000), 2)!.join('\n');
    assert.match(tool, /tool #2: Edit/);
    assert.match(tool, /changed file: a\.ts/);
    assert.match(tool, /result and duration: not recorded for this call/);
    assert.match(tool, /output: not recorded for this call/);
    assert.match(tool, /environment: claude on \S+/);
    assert.match(tool, /working directory: not recorded for this run/);
    assert.match(tool, /made: a\.ts/);
    assert.doesNotMatch(tool, /retry|tried again/);
    assert.equal(toolLines(store.get(r.id)!, store.events(r.id, 0, 1000), 9), undefined);

    const out: string[] = [];
    assert.equal(await runsCommand(['tool', r.id, '9'], { out: (t) => out.push(t), store }), 2);
    assert.equal(await runsCommand(['timeline', r.id], { out: (t) => out.push(t), store }), 0);
    assert.match(out.join('\n'), /usage: onecrew runs tool/);
    store.finish(r.id, true, 'done', false);
    assert.match(timelineLines(store.get(r.id)!, store.events(r.id, 0, 1000)).join('\n'), /completion +COMPLETED/);
  } finally { done(); }
});

test("a turn in a git repository records what it changed, keeps the person's work apart, and the detail reads back", async () => {
  const home = mkdtempSync(join(tmpdir(), 'runs-chg-'));
  const root = join(home, 'ws');
  mkdirSync(root);
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['-C', root, 'config', 'user.email', 't@example.com']);
  execFileSync('git', ['-C', root, 'config', 'user.name', 't']);
  writeFileSync(join(root, 'seed.ts'), 'export const a = 1;\n');
  execFileSync('git', ['-C', root, 'add', '.']);
  execFileSync('git', ['-C', root, 'commit', '-q', '-m', 'seed']);
  // The person's own uncommitted work, present before the run: never counted as the run's.
  writeFileSync(join(root, 'mine.ts'), 'const mine = true;\n');
  const script = "require('fs').writeFileSync('made.ts','export const b = 2;\\n');const o=(x)=>console.log(JSON.stringify(x));o({type:'system',session_id:'abc'});o({type:'result',session_id:'abc'})";
  const fake = join(home, 'fake.cjs');
  writeFileSync(fake, script);
  const command = join(home, process.platform === 'win32' ? 'fake.cmd' : 'fake.sh');
  writeFileSync(command, process.platform === 'win32' ? `@node "${fake}"\r\n` : `#!/bin/sh\nexec node "${fake}"\n`, { mode: 0o755 });
  const panes = new PaneStore(root, home);
  const s = panes.create('claude', '');
  panes.put(s.id, 'make b');
  const runs = new RunStore(root, home);
  const env = { ...process.env, ONECREW_AGENT_CLAUDE_COMMAND: command, ONECREW_HOME: home };
  try {
    assert.equal(await runTurn(root, s.id, () => undefined, env, panes), 0);
    const [r] = runs.list();
    assert.equal(r!.state, 'COMPLETED');
    assert.deepEqual(r!.changes, { files: 1, added: 1, removed: 0 }, 'the record carries the counts');
    const said = panes.transcript(s.id).join('\n');
    assert.match(said, /changes: 1 file\(s\) changed/);
    assert.match(said, /detail: onecrew runs changes /);
    const out: string[] = [];
    assert.equal(await runsCommand(['changes', r!.id], { out: (t) => out.push(t), store: runs }), 0);
    const text = out.join('\n');
    assert.match(text, /added\s+made\.ts\s+\+1 -0/);
    assert.match(text, /Your own uncommitted changes, left alone and not counted: mine\.ts/);
    assert.equal(await runsCommand(['changes', 'nope'], { out: (t) => out.push(t), store: runs }), 1);
    // One file's before and after, from the patch the run kept.
    const one: string[] = [];
    assert.equal(await runsCommand(['changes', r!.id, '--file', 'made.ts'], { out: (t) => one.push(t), store: runs }), 0);
    assert.match(one.join('\n'), /^diff --git a\/made\.ts b\/made\.ts[\s\S]*\n\+export const b = 2;$/);
    const other: string[] = [];
    assert.equal(await runsCommand(['changes', r!.id, '--file', 'seed.ts'], { out: (t) => other.push(t), store: runs }), 1);
    assert.match(other.join('\n'), /did not change seed\.ts/);
    // The web's session tab carries the same lines the terminal printed.
    const [board] = sessionBoard(panes, [], () => '');
    assert.equal(board!.runs[0]!.changes!.join('\n'), text);
    // The web opens one file's diff, the same text the terminal printed for that file.
    assert.deepEqual(board!.runs[0]!.files, ['made.ts']);
    const api = runsEndpoint(runs);
    const web = api(new URLSearchParams({ id: r!.id, file: 'made.ts' })) as { run: string; file: string; diff: string };
    assert.deepEqual([web.run, web.file, web.diff.trimEnd()], [r!.id, 'made.ts', one.join('\n')]);
    assert.deepEqual(api(new URLSearchParams({ id: r!.id, file: 'seed.ts' })), { run: r!.id, file: 'seed.ts', diff: null });
    assert.throws(() => api(new URLSearchParams({ id: 'nope', file: 'made.ts' })), /no run nope/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the agent\'s task list becomes the run\'s plan: active task, remaining ones, what changed, and a link to a work item', async () => {
  const { store, done } = fresh();
  try {
    const r = make(store, process.pid);
    const rec = new RunRecorder(store, r.id, () => undefined);
    rec.start();
    assert.match(planLines(store.get(r.id)!).join('\n'), /no plan recorded/, 'a simple request has no plan');
    rec.on({ kind: 'plan', tasks: [{ title: 'read the code', status: 'in_progress' }, { title: 'fix it', status: 'pending' }] });
    rec.on({ kind: 'plan', tasks: [{ title: 'read the code', status: 'completed' }, { title: 'fix it', status: 'in_progress' }, { title: 'add a test', status: 'pending' }] });
    rec.on({ kind: 'plan', tasks: [{ title: 'ignored: a sub-agent\'s list', status: 'pending' }], sub: true });
    const text = planLines(store.get(r.id)!).join('\n');
    assert.match(text, /1 of 3 tasks done/);
    assert.match(text, /active: fix it/);
    assert.match(text, /\[x\] read the code/);
    assert.match(text, /\[ \] add a test/);
    assert.doesNotMatch(text, /sub-agent/);
    const changes = store.events(r.id).filter((e) => e.type === 'plan').map((e) => e.data.changed);
    assert.match(String(changes[1]), /'read the code' is now completed/);
    assert.match(String(changes[1]), /added 'add a test'/);

    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), store, hasItem: (id: string) => id === 'W-7' };
    assert.equal(await runsCommand(['link', r.id, 'W-9'], io), 1, 'an unknown item is refused');
    assert.equal(await runsCommand(['link', r.id, 'W-7'], io), 0);
    assert.equal(store.get(r.id)!.item, 'W-7');
    assert.equal(await runsCommand(['plan', r.id], io), 0);
    assert.match(out.join('\n'), /work item W-7/);
    assert.deepEqual(readLine('claude', '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"TodoWrite","id":"t1","input":{"todos":[{"content":"a","status":"in_progress"},{"content":"b","status":"weird"}]}}]}}')
      .filter((e) => e.kind === 'plan').map((e) => (e as { tasks: unknown }).tasks), [[{ title: 'a', status: 'in_progress' }, { title: 'b', status: 'pending' }]]);
  } finally { done(); }
});

test('the Agents tab rows say where a session\'s latest run is, its plan, what it asked and what it changed', () => {
  const { store, done } = fresh();
  try {
    assert.deepEqual(sideRunLines(undefined), ['  no run recorded yet']);
    assert.equal(store.latest('s1'), undefined);
    const old = make(store);
    store.cancel(old.id);
    const quick = Array.from({ length: 50 }, () => make(store).id);
    assert.deepEqual([...quick].sort(), quick, 'runs started in the same millisecond keep their order');
    const r = make(store, process.pid);
    const rec = new RunRecorder(store, r.id, () => undefined);
    rec.start();
    rec.on({ kind: 'plan', tasks: [{ title: 'fix it', status: 'in_progress' }, { title: 'test it', status: 'pending' }] });
    rec.on({ kind: 'tool', name: 'Edit', detail: 'a.ts' });
    store.note(r.id, 'approval', { tool: 'Edit', decision: 'requested' });
    store.note(r.id, 'approval', { tool: 'Edit', decision: 'allowed' });
    assert.equal(store.latest('s1')!.id, r.id, 'the newest run of the session, not an older one');
    assert.equal(store.latest('other'), undefined);
    const text = sideRunLines(store.latest('s1')).join('\n');
    assert.match(text, /plan 0 of 2 done/);
    assert.match(text, /now: fix it/);
    assert.match(text, /asked 1 · allowed 1 · refused 0/);
    assert.match(text, /tools 1 · changed 1 file/);
  } finally { done(); }
});

test('export: a run becomes one OpenTelemetry trace; tools are events, not spans with invented ends; nothing is sent unasked', async () => {
  const { store, home, done } = fresh();
  const { createServer } = await import('node:http');
  const seen: { url?: string; body?: string }[] = [];
  const server = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { seen.push({ url: req.url, body: b }); res.writeHead(200).end('{}'); }); });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const r = make(store, process.pid);
    const rec = new RunRecorder(store, r.id, () => undefined);
    rec.start();
    rec.on({ kind: 'tool', name: 'Read', detail: 'a.ts' });
    rec.on({ kind: 'tool', name: 'Edit', detail: 'a.ts' });
    rec.test('npm test', false);
    store.finish(r.id, false, 'tests failed', false);
    const out: string[] = [];
    assert.equal(await runsCommand(['export', r.id], { out: (t) => out.push(t), store }), 0);
    assert.equal(seen.length, 0, 'printing sends nothing');
    type Span = { traceId: string; spanId: string; parentSpanId?: string; name: string; events?: { name: string; attributes: { key: string }[] }[]; status: { code: number } };
    const spans = (JSON.parse(out.join('\n')) as { resourceSpans: { scopeSpans: { spans: Span[] }[] }[] }).resourceSpans[0]!.scopeSpans[0]!.spans;
    const root = spans.find((s) => s.name === 'onecrew.run')!;
    assert.equal(root.status.code, 2, 'a failed run is an error span');
    assert.match(root.traceId, /^[0-9a-f]{32}$/);
    assert.match(root.spanId, /^[0-9a-f]{16}$/);
    assert.ok(spans.filter((s) => s !== root).every((s) => s.parentSpanId === root.spanId && s.traceId === root.traceId));
    assert.equal(spans.filter((s) => /tool/.test(s.name)).length, 0, 'no span is made for a tool: its end was not recorded');
    assert.equal(spans.flatMap((s) => s.events ?? []).filter((e) => e.name === 'tool').length, 2);

    const file = join(home, 'trace.json');
    assert.equal(await runsCommand(['export', r.id, '--out', file], { out: (t) => out.push(t), store }), 0);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).resourceSpans.length, 1);

    const port = (server.address() as { port: number }).port;
    assert.equal(await runsCommand(['export', r.id, '--endpoint', `http://127.0.0.1:${port}`], { out: (t) => out.push(t), store }), 0);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.url, '/v1/traces');
    assert.equal(await runsCommand(['export', r.id, '--endpoint', 'ftp://example.com'], { out: (t) => out.push(t), store }), 1, 'a bad endpoint fails loudly');
    assert.equal(await runsCommand(['export', 'nope'], { out: (t) => out.push(t), store }), 1);
  } finally { server.close(); done(); }
});

test('a run shows its cached tokens, and says whether its cost was reported or not', () => {
  const { store, done } = fresh();
  try {
    const r = make(store);
    assert.match(usageLine(store.get(r.id)!), /tokens in 0 out 0 \(cached: 0 read, 0 written\) · cost not reported/);
    store.note(r.id, 'usage', { input: 100, output: 20, cacheRead: 5000, cacheWrite: 300, costUsd: 0.25 });
    const line = usageLine(store.get(r.id)!);
    assert.match(line, /tokens in 100 out 20 \(cached: 5000 read, 300 written\)/);
    assert.match(line, /cost \$0\.2500, the provider's own figure, an estimate/);
  } finally { done(); }
});

test('a tool call says where it ran, what it made, and which attempt it was', () => {
  const { store, done } = fresh();
  try {
    const r = store.create({ session: 's1', provider: 'claude', account: 'work', model: 'sonnet', dir: '/repo/api', request: 'fix it' });
    const rec = new RunRecorder(store, r.id, () => undefined);
    rec.start();
    for (const [id, ok] of [['a', false], ['b', false], ['c', true]] as const) { rec.on({ kind: 'tool', name: 'Bash', detail: 'npm test', id }); rec.on({ kind: 'tool-end', id, ok }); }
    rec.on({ kind: 'tool', name: 'Bash', detail: 'npm run lint', id: 'd' });
    const show = (n: number) => toolLines(store.get(r.id)!, store.events(r.id, 0, 1000), n)!.join('\n');
    assert.match(show(3), /environment: claude on work, sonnet\nworking directory: \/repo\/api\nretry: attempt 3, after #1, #2 failed/);
    assert.match(show(1), /tried again as #2/);
    assert.match(show(3), /made: no file recorded/);
    assert.doesNotMatch(show(4), /retry|tried again/);
  } finally { done(); }
});

test('a tool call shows whether it succeeded and how long it took, matched by the provider\'s id and never guessed', () => {
  const { store, done } = fresh();
  try {
    const r = make(store, process.pid);
    const rec = new RunRecorder(store, r.id, () => undefined);
    rec.start();
    rec.on({ kind: 'tool', name: 'Bash', detail: 'npm run build', id: 'toolu_1' });
    rec.on({ kind: 'tool', name: 'Read', detail: 'a.ts', id: 'toolu_2' });
    rec.on({ kind: 'tool-end', id: 'toolu_2', ok: true });
    rec.on({ kind: 'tool-end', id: 'toolu_1', ok: false });
    rec.on({ kind: 'tool-end', id: 'toolu_unknown', ok: true });
    const events = store.events(r.id, 0, 1000);
    const run = store.get(r.id)!;
    assert.match(toolLines(run, events, 1)!.join('\n'), /result: FAILED · duration/);
    assert.match(toolLines(run, events, 2)!.join('\n'), /result: succeeded · duration/);
    const text = timelineLines(run, events).join('\n');
    assert.match(text, /#1 Bash {2}npm run build.* FAILED/);
    assert.match(text, /#2 Read {2}a\.ts.* ok/);
    assert.doesNotMatch(text, /toolu_unknown/);
  } finally { done(); }
});

test('the Claude stream gives each tool call its id and each result its outcome', () => {
  const use = readLine('claude', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_9', name: 'Bash', input: { command: 'ls' } }] } }));
  assert.deepEqual(use.filter((e) => e.kind === 'tool'), [{ kind: 'tool', name: 'Bash', detail: 'ls', sub: false, id: 'toolu_9' }]);
  const res = readLine('claude', JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_9', is_error: true }] } }));
  assert.deepEqual(res.filter((e) => e.kind === 'tool-end'), [{ kind: 'tool-end', id: 'toolu_9', ok: false }]);
});

test('a sub-agent\'s calls are kept under the call that started it, and a tool\'s output is kept bounded and without secrets', () => {
  // The Claude stream marks a sub-agent's call with the id of the Task call that started it, and sends each result.
  const task = readLine('claude', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_t', name: 'Task', input: { description: 'look around' } }] } }));
  const inner = readLine('claude', JSON.stringify({ type: 'assistant', parent_tool_use_id: 'toolu_t', message: { content: [{ type: 'tool_use', id: 'toolu_s', name: 'Grep', input: { pattern: 'todo' } }] } }));
  assert.deepEqual(inner.filter((e) => e.kind === 'tool'), [{ kind: 'tool', name: 'Grep', detail: 'todo', sub: true, id: 'toolu_s', parent: 'toolu_t' }]);
  const innerEnd = readLine('claude', JSON.stringify({ type: 'user', parent_tool_use_id: 'toolu_t', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_s', content: [{ type: 'text', text: 'a.ts:3 todo' }] }] } }));
  const secret = `ghp_${'a'.repeat(36)}`;
  const taskEnd = readLine('claude', JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_t', content: `found one\ntoken ${secret}\n${'x'.repeat(5000)}` }] } }));
  const { store, done } = fresh();
  try {
    const r = make(store, process.pid);
    const rec = new RunRecorder(store, r.id, () => undefined);
    rec.start();
    for (const e of [...task, ...inner, ...innerEnd, ...taskEnd]) rec.on(e);
    const run = store.get(r.id)!;
    assert.equal(run.toolCalls, 1, 'the run counts its own calls; the sub-agent\'s are its own');
    const events = store.events(r.id, 0, 1000);
    const text = timelineLines(run, events).join('\n');
    assert.match(text, /#1 Task {2}look around.* ok {2}\(its sub-agent made 1 call\)/);
    assert.doesNotMatch(text, /#2 Grep/, 'folded under its parent by default');
    const parent = toolLines(run, events, 1)!.join('\n');
    assert.match(parent, /its sub-agent's calls \(1\):\n {2}#2 Grep {2}todo {2}ok/);
    assert.match(parent, /output \(secrets removed, at most 2000 characters\):\n {2}found one/);
    assert.ok(!parent.includes(secret), 'a credential in a tool\'s output is not stored');
    assert.ok(parent.length < 2600, 'the output is bounded');
    const child = toolLines(run, events, 2)!.join('\n');
    assert.match(child, /made by the sub-agent of tool #1/);
    assert.match(child, /output \(secrets removed, at most 2000 characters\):\n {2}a\.ts:3 todo/);
    // A sub-agent call whose starting call is not in the record still shows as a sub-agent's, never as the run's own.
    rec.on({ kind: 'tool', name: 'Read', detail: 'b.ts', sub: true, id: 'toolu_x', parent: 'toolu_gone' });
    assert.match(timelineLines(store.get(r.id)!, store.events(r.id, 0, 1000)).join('\n'), /#3 sub-agent: Read {2}b\.ts/);
    assert.match(toolLines(store.get(r.id)!, store.events(r.id, 0, 1000), 3)!.join('\n'), /made by a sub-agent whose starting call was not recorded/);
  } finally { done(); }
});

test('the runs endpoint counts runs by group and filters by group and words, and refuses an unknown group', () => {
  const { store, done } = fresh();
  try {
    const a = make(store);
    const b = store.create({ session: 's2', provider: 'codex', account: 'b', request: 'write the docs', pid: undefined });
    const c = make(store);
    store.move(a.id, 'EXECUTING', 'editing');
    store.move(b.id, 'WAITING_FOR_APPROVAL', 'asking about Bash');
    store.finish(c.id, false, 'broke', false);
    const ask = runsEndpoint(store);
    const all = ask(new URLSearchParams()) as { summary: Record<string, number>; runs: { id: string }[] };
    assert.deepEqual(all.summary, { active: 1, approval: 1, blocked: 0, completed: 0, failed: 1 });
    assert.equal(all.runs.length, 3);
    const waiting = ask(new URLSearchParams('state=approval')) as { summary: Record<string, number>; runs: { id: string }[] };
    assert.deepEqual(waiting.runs.map((r) => r.id), [b.id]);
    assert.equal(waiting.summary.failed, 1, 'the counts stay whole while the list is filtered');
    assert.deepEqual((ask(new URLSearchParams('q=docs codex')) as { runs: { id: string }[] }).runs.map((r) => r.id), [b.id]);
    assert.deepEqual((ask(new URLSearchParams('q=nothing-like-this')) as { runs: unknown[] }).runs, []);
    assert.throws(() => ask(new URLSearchParams('state=bogus')), /unknown state "bogus"/);
  } finally { done(); }
});

test('the status page has a group filter and a search box for runs, and its script is valid', async () => {
  const { store, done } = fresh();
  const host = new WebHost({ endpoints: { runs: runsEndpoint(store) }, streams: { runs: runsStream(store) } });
  const started = await host.start();
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual' });
    await login.arrayBuffer();
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const page = await (await fetch(`${base}/status`, { headers: { cookie } })).text();
    assert.match(page, /id="runbar"/);
    assert.match(page, /id="sessions"/);
    assert.match(page, /fetch\('\/api\/automations'\)/, 'the page lists the automations');
    assert.match(page, /fetch\('\/api\/sessions'\)/, 'the page lists the agent sessions');
    assert.match(page, /fetch\('\/api\/notices'\)/, 'the page shows what the jobs told the person');
    assert.match(page, /fetch\('\/api\/jobusage'\)/, 'the page shows what each job ran and cost');
    assert.match(page, /fetch\('\/api\/jobaudit'\)/, 'the page shows what each job run changed');
    assert.match(page, /q\.set\('state', g\)/);
    assert.match(page, /awaiting approval/);
    for (const script of page.match(/<script>[\s\S]*?<\/script>/g) ?? []) assert.doesNotThrow(() => new Function(script.replace(/<\/?script>/g, '')), 'the page script parses');
  } finally { await host.stop(); done(); }
});

test('runs list in the terminal counts by group and filters like the web endpoint does', async () => {
  const { store, done } = fresh();
  try {
    const a = make(store);
    const b = make(store);
    store.move(b.id, 'WAITING_FOR_APPROVAL', 'asking about Bash');
    const out: string[] = [];
    assert.equal(await runsCommand(['list', '--state', 'approval'], { out: (t) => out.push(t), store }), 0);
    assert.match(out[0]!, /1 active · 1 approval · 0 blocked · 0 completed · 0 failed/);
    assert.ok(out[0]!.includes(b.id) && !out[0]!.includes(a.id), 'only the run waiting for approval is listed');
    out.length = 0;
    assert.equal(await runsCommand(['list', '--q', 'nothing-like-this'], { out: (t) => out.push(t), store }), 0);
    assert.match(out[0]!, /no run matches/);
    out.length = 0;
    assert.equal(await runsCommand(['list', '--state', 'bogus'], { out: (t) => out.push(t), store }), 2);
    assert.match(out[0]!, /unknown state "bogus"/);
  } finally { done(); }
});

import { AgentOpsStore } from '../src/core/agentops/store.ts';

test('a run past its tool-call limit is warned first, then stopped, and a sub-agent\'s calls count', () => {
  const { store, done } = fresh();
  try {
    const r = make(store);
    const said: string[] = [];
    const rec = new RunRecorder(store, r.id, (t) => said.push(t), { toolCalls: 3, warnPercent: 50 });
    rec.start();
    rec.on({ kind: 'tool', name: 'Read', detail: 'a.ts' });
    assert.deepEqual(said, []);
    rec.on({ kind: 'tool', name: 'Read', detail: 'b.ts', sub: true });
    assert.deepEqual(said, ['warning: 2 of the 3 tool calls this run may make are used']);
    rec.on({ kind: 'tool', name: 'Read', detail: 'c.ts' });
    assert.equal(rec.stopped, undefined, 'the third call is within the limit');
    assert.equal(rec.cancelled(), false);
    rec.on({ kind: 'tool', name: 'Edit', detail: 'c.ts' });
    assert.match(rec.stopped ?? '', /tool-call limit of 3 is reached, so the run was stopped at call 4/);
    assert.equal(rec.cancelled(), true, 'the caller ends the process');
    rec.end(true);
    const s = store.get(r.id)!;
    assert.equal(s.state, 'FAILED', 'a stopped run never reads as done');
    assert.ok(s.errors.some((e) => /tool-call limit of 3/.test(String(e))), JSON.stringify(s.errors));
    // No limit: nothing is counted, warned or stopped.
    const free = new RunRecorder(store, make(store).id, () => assert.fail('no warning without a limit'));
    for (let i = 0; i < 50; i++) free.on({ kind: 'tool', name: 'Read', detail: 'x' });
    assert.equal(free.stopped, undefined);
  } finally { done(); }
});

test('a session turn past its tool-call limit ends its process at once', async () => {
  const f = turnFixture("process.stdin.resume();process.stdin.on('end',()=>{const o=(x)=>console.log(JSON.stringify(x));o({type:'system',session_id:'abc'});for(let i=0;i<6;i++)o({type:'assistant',message:{content:[{type:'tool_use',id:'t'+i,name:'Read',input:{file_path:'f'+i+'.ts'}}]}});setTimeout(()=>{},60000)})");
  const before = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = f.home;
  try {
    const ops = new AgentOpsStore();
    ops.saveSettings({ ...ops.settings(), budgets: { runToolCalls: 2 } });
    const said: string[] = [];
    const t0 = Date.now();
    assert.equal(await runTurn(f.root, f.s.id, (l) => { said.push(l); }, f.env, f.panes), 1);
    assert.ok(Date.now() - t0 < 15_000, 'the process was ended, not waited out');
    assert.ok(said.some((l) => /warning: 2 of the 2 tool calls/.test(l)), said.join('\n'));
    assert.ok(said.some((l) => /tool-call limit of 2 is reached/.test(l)), said.join('\n'));
    const [r] = f.runs.list();
    assert.equal(r!.state, 'FAILED');
  } finally {
    if (before === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = before;
    rmSync(f.home, { recursive: true, force: true });
  }
});
