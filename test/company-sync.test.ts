// What a connected computer sends the company server by itself, what waits while it cannot, and who may read it there.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { myDay, runDay } from '../src/core/company/day.ts';
import { addEmployee, resolve } from '../src/core/company/people.ts';
import { CompanyView, type Fetch } from '../src/core/host/company-view.ts';
import { carryHere, sanitizeTalk, talkBy, talksOf } from '../src/core/host/conversations.ts';
import { firstRun } from '../src/core/host/first-run.ts';
import { connected, setConversations, setSync, syncOnce, syncView } from '../src/core/host/sync.ts';
import { auditFile, readAudit } from '../src/core/hub/audit.ts';
import { hubAddressFile } from '../src/core/hub/client.ts';
import { inboxesOf } from '../src/core/hub/inbox.ts';
import { createSession, sessionsFile } from '../src/core/hub/sessions.ts';
import type { Http } from '../src/core/hub/signin.ts';
import { createHosted } from '../src/web/hosted.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-sync-${p}-`));
const ORIGIN = 'https://crew.acme.test';
const github: Http = async (url) => (url.endsWith('/users/boss') ? { status: 200, json: async () => ({ id: 1, login: 'boss', type: 'User' }) } : { status: 404, json: async () => ({}) });

async function world(t: TestContext) {
  const root = join(tmp('co'), 'company'), server = tmp('server'), home = tmp('home'), work = join(tmp('work'), 'shop');
  mkdirSync(root, { recursive: true }); mkdirSync(work, { recursive: true });
  await firstRun(root, server, { company: 'Acme', login: 'boss', email: 'boss@acme.test', clientId: 'Iv1.abc123def456' }, github);
  addEmployee(root, { id: 'dev', githubId: 3, login: 'dev', email: 'dev@acme.test', department: 'eng', position: 'x', authority: 'employee' });
  const site = createHosted({ root, home: server, folder: join(server, 'reports'), origin: ORIGIN, people: join(server, 'people'), http: github, holdMs: 0, chat: { answerer: () => undefined } });
  const s = createServer((q, r) => void site.handle(q, r));
  await new Promise<void>((ok) => { s.listen(0, '127.0.0.1', ok); });
  const port = (s.address() as AddressInfo).port;
  t.after(async () => { await site.stop(); s.closeAllConnections(); s.close(); });
  const line = { up: true };
  const raw = (path: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<{ status: number; text: () => Promise<string>; json: () => Promise<Record<string, unknown>> }> => new Promise((ok, no) => {
    if (!line.up) { no(new Error('fetch failed')); return; }
    const q = request({ port, host: '127.0.0.1', method: init.method, path, headers: { ...init.headers, host: 'crew.acme.test' } }, (r) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => ok({ status: r.statusCode!, text: async () => b, json: async () => JSON.parse(b) as Record<string, unknown> })); });
    q.on('error', no);
    q.end(init.body);
  });
  const fetch_: Fetch = (url, init) => raw(url.slice(ORIGIN.length), init);
  const http = ((url: string, init: { method: string; headers: Record<string, string>; body?: string }) => raw(url.slice(ORIGIN.length), init)) as unknown as Http;
  const signIn = (who: string): void => { const file = join(home, 'hub', 'remote', 'crew.acme.test.session'); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, createSession(sessionsFile(server), resolve(root, who)!, Date.now())); };
  signIn('boss');
  mkdirSync(dirname(hubAddressFile(home)), { recursive: true });
  writeFileSync(hubAddressFile(home), ORIGIN);
  const view = new CompanyView(home, fetch_);
  return { root, server, home, work, line, http, view, signIn, round: (now?: number) => syncOnce(work, home, { http, view, ...(now ? { now } : {}) }) };
}

test('clocking in needs no id when signed in to the company server; offline it is kept with its own time and sent once', async (t) => {
  const w = await world(t), io = { home: w.home, view: w.view, tz: 'UTC' }, start = Date.now() - 3 * 3_600_000;
  // Asking for the hours is enough for the day to be known; nothing names who it is.
  await myDay(w.work, io);
  w.line.up = false;
  const off = await runDay('clockin', [], w.work, { ...io, now: new Date(start) });
  assert.equal(off.code, 0);
  assert.match(off.lines.join(' '), /kept on this computer.*sent as soon as/);
  const again = await runDay('clockin', [], w.work, io);
  assert.equal(again.code, 1, 'twice is refused offline too');
  const day = await myDay(w.work, io);
  assert.ok(day && 'day' in day && day.day.since && day.day.unsent === 1, JSON.stringify(day));
  assert.equal((await runDay('clockout', [], w.work, { ...io, now: new Date(start + 3_600_000) })).code, 0);
  assert.equal(syncView(w.home).waiting, 2);
  w.line.up = true;
  await w.round();
  assert.equal(syncView(w.home).waiting, 0);
  await w.round();
  const sheet = (await runDay('timesheet', [], w.work, io)).lines.join('\n');
  assert.match(sheet, /1h/, sheet);
  assert.match((await runDay('clockin', [], w.work, io)).lines[0]!, /^clocked in/);
  w.line.up = false;
  assert.equal((await runDay('clockout', [], w.work, io)).code, 0, 'after clocking in online, clocking out works offline');
});

test('clock entries that wait are never sent as somebody else', async (t) => {
  const w = await world(t), io = { home: w.home, view: w.view, tz: 'UTC' };
  await myDay(w.work, io);
  w.line.up = false;
  await runDay('clockin', [], w.work, io);
  w.line.up = true;
  w.signIn('dev');
  await w.round();
  assert.equal(syncView(w.home).waiting, 1, 'it waits for the person who did it');
  w.signIn('boss');
  await w.round();
  assert.equal(syncView(w.home).waiting, 0);
});

test('work and the Inbox go by themselves when they change, and off means off', async (t) => {
  const w = await world(t);
  assert.equal(await w.round(), true);
  assert.equal(inboxesOf(w.server, 'boss').length, 1);
  assert.equal(await w.round(), false, 'nothing new, nothing sent');
  assert.equal(await w.round(Date.now() + 31 * 60_000), true, 'a quiet computer still says it is there');
  w.line.up = false;
  await assert.rejects(w.round(Date.now() + 90 * 60_000));
  assert.ok(syncView(w.home).problem);
  w.line.up = true;
  await w.round(Date.now() + 90 * 60_000);
  assert.equal(syncView(w.home).problem, undefined);
  setSync(w.home, false);
  assert.equal(await w.round(Date.now() + 900 * 60_000), false);
});

test('conversations are kept on the server for their person alone, follow what was done offline, and go when deleted', async (t) => {
  const w = await world(t), store = new PaneStore(w.work, w.home);
  const s = store.create('claude', 'claude');
  store.save({ ...s, title: 'Fix the coupon' });
  store.say(s.id, ['', 'you> Fix the coupon', 'Done: it comes off before tax.', '-- done']);
  await w.round();
  assert.deepEqual(talksOf(w.server, 'boss'), [], 'not before the person connected with a version that says so');
  connected(w.home);
  w.line.up = false;
  await assert.rejects(w.round());
  w.line.up = true;
  await w.round();
  const [kept] = talksOf(w.server, 'boss');
  assert.equal(kept?.title, 'Fix the coupon');
  assert.match(talkBy(w.server, 'boss', kept!.key).text, /comes off before tax/);
  const read = await w.view.take<{ entries: { kind: string }[] }>('GET', `read/my-conversation?key=${encodeURIComponent(kept!.key)}`);
  assert.equal(read.entries[0]?.kind, 'you');
  assert.ok(!readAudit(auditFile(w.server)).some((e) => JSON.stringify(e).includes('coupon')), 'what was said is not in the audit trail');
  w.signIn('dev');
  assert.deepEqual((await w.view.take<{ conversations: unknown[] }>('GET', 'read/my-conversations')).conversations, [], 'nobody else sees it');
  assert.notEqual((await w.view.ask('GET', `read/my-conversation?key=${encodeURIComponent(kept!.key)}`)).status, 200);
  w.signIn('boss');
  // Carried on in another folder, with the whole conversation at hand.
  const other = new PaneStore(join(w.work, 'other'), w.home), made = carryHere(other, talkBy(w.server, 'boss', kept!.key), { id: 'claude', provider: 'claude' });
  assert.match(other.transcript(made.id).join('\n'), /comes off before tax[\s\S]*brought from/);
  assert.equal(made.from, made.id);
  store.remove(s.id);
  await w.round();
  assert.deepEqual(talksOf(w.server, 'boss'), []);
  setConversations(w.home, false);
  connected(w.home);
  assert.equal(syncView(w.home).conversations, false, 'connecting again does not undo a no');
});

test('a conversation is masked, cut and checked before it is kept', () => {
  const base = { computer: 'pc', place: '0123abcd', workspace: 'shop', id: 's1', title: 't', provider: 'claude', account: 'claude', at: 1 };
  const key = `ghp_${'a1B2'.repeat(9)}`;
  assert.ok(!sanitizeTalk({ ...base, text: `the key is ${key}` }).text.includes(key));
  const long = sanitizeTalk({ ...base, text: 'line of words\n'.repeat(50_000) });
  assert.ok(long.cut && long.text.length <= 300_000 && long.text.startsWith('line'));
  for (const bad of [{ computer: '../x' }, { place: 'x' }, { id: '../../s1' }, { at: 'now' }]) assert.throws(() => sanitizeTalk({ ...base, text: '', ...bad }));
  assert.throws(() => talkBy(tmp('none'), 'boss', '../../../etc'), /no such/);
});
