// The web page's approval center: what waits for a person, and the two answers it may give.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { answerAcross, answerApproval, pendingAcross, pendingApprovals } from '../src/core/agentpane/approvals.ts';
import { askFile } from '../src/core/agentpane/permit.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { WebHost } from '../src/web/server.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'crew-approvals-'));
const waiting = (store: PaneStore, id: string, tier = 'medium') => writeFileSync(askFile(store, id), JSON.stringify({ tool: 'Bash', detail: 'npm run build', tier }));

test('a session that asked is listed with what it asked, and one that did not is not', () => {
  const store = new PaneStore(temp(), temp());
  const a = store.create('claude', 'one');
  store.create('codex', 'two');
  assert.deepEqual(pendingApprovals(store), []);
  waiting(store, a.id, 'high');
  assert.deepEqual(pendingApprovals(store), [{ session: a.id, provider: 'claude', account: 'one', tool: 'Bash', detail: 'npm run build', tier: 'high' }]);
});

test('yes and no reach the waiting session; anything else, or no question, is refused and writes nothing', () => {
  const store = new PaneStore(temp(), temp());
  const a = store.create('claude', 'one');
  assert.throws(() => answerApproval(store, a.id, 'yes'), /not waiting for an answer/);
  waiting(store, a.id);
  for (const risky of ['always', 'modify', 'cancel', 'maybe']) assert.throws(() => answerApproval(store, a.id, risky), /yes or no only/);
  waiting(store, a.id, 'high');
  assert.throws(() => answerApproval(store, a.id, 'always', true), /never for the whole session/);
  assert.throws(() => answerApproval(store, a.id, 'cancel', true), /the answers are/);
  assert.ok(!existsSync(join(store.dir, `${a.id}.answer`)), 'a refused answer leaves no file');
  waiting(store, a.id);
  assert.match(answerApproval(store, a.id, 'always', true), /always to Bash/, 'the open session shows the whole request');
  assert.match(answerApproval(store, a.id, 'no'), /no to Bash/);
  assert.equal(readFileSync(join(store.dir, `${a.id}.answer`), 'utf8'), 'no');
});

test('requests waiting in other workspaces on this computer are listed with their workspace, and answered there', () => {
  const home = temp();
  const here = new PaneStore(join(temp(), 'shop'), home);
  const there = new PaneStore(join(temp(), 'billing'), home);
  const a = here.create('claude', 'one');
  const b = there.create('codex', 'two');
  waiting(there, b.id, 'high');
  waiting(here, a.id);
  const all = pendingAcross(here);
  assert.deepEqual(all.map((x) => [x.name, x.session, x.here]), [['shop', a.id, true], ['billing', b.id, false]], 'this workspace first');
  assert.equal(all[1]!.workspace, there.root);
  assert.equal(all[1]!.tier, 'high');
  assert.match(answerAcross(here, there.root, b.id, 'no'), /^billing s\d+: no to Bash/);
  assert.equal(readFileSync(join(there.dir, `${b.id}.answer`), 'utf8'), 'no');
  assert.ok(!existsSync(join(here.dir, `${a.id}.answer`)), 'the same session number here is not touched');
  assert.throws(() => answerAcross(here, join(temp(), 'unknown'), b.id, 'yes'), /no agent sessions are known/);
  assert.throws(() => answerAcross(here, there.root, b.id, 'always'), /yes or no only/);
  // A folder whose recorded workspace does not match its own name is not followed.
  const odd = join(home, 'agentpane', 'feedfeedfeedfeed');
  mkdirSync(odd, { recursive: true });
  writeFileSync(join(odd, 'workspace'), there.root);
  assert.equal(pendingAcross(here).length, 2);
});

test('on the web a waiting request is listed, and only a confirmed yes or no gets through', async () => {
  const store = new PaneStore(temp(), temp());
  const a = store.create('claude', 'one');
  waiting(store, a.id);
  const audit: string[] = [];
  const host = new WebHost({
    endpoints: { approvals: () => ({ approvals: pendingApprovals(store) }) },
    actions: { approve: { confirm: true, run: (b) => ({ answered: answerApproval(store, String(b.session), String(b.answer)) }) } },
    audit: (e) => audit.push(`${e.action}:${e.outcome}`),
  });
  const started = await host.start();
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual', headers: { connection: 'close' } });
    await login.arrayBuffer();
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const list = (await (await fetch(`${base}/api/approvals`, { headers: { cookie, connection: 'close' } })).json()) as { approvals: { session: string }[] };
    assert.deepEqual(list.approvals.map((x) => x.session), [a.id]);
    const { csrf } = (await (await fetch(`${base}/api/session`, { headers: { cookie, connection: 'close' } })).json()) as { csrf: string };
    let n = 0;
    const post = (body: object, token = csrf) => fetch(`${base}/api/action/approve`, { method: 'POST', headers: { cookie, connection: 'close', 'content-type': 'application/json', 'x-onecrew-csrf': token, origin: base, 'idempotency-key': `test-key-${++n}` }, body: JSON.stringify(body) }).then(async (r) => { await r.arrayBuffer(); return r.status; });
    assert.equal(await post({ session: a.id, answer: 'yes' }), 409, 'without confirm nothing is answered');
    assert.equal(await post({ session: a.id, answer: 'yes', confirm: true }, 'wrong'), 403, 'without the page token nothing is answered');
    assert.ok(!existsSync(join(store.dir, `${a.id}.answer`)));
    assert.notEqual(await post({ session: a.id, answer: 'always', confirm: true }), 200, 'always is not offered on the web');
    assert.ok(!existsSync(join(store.dir, `${a.id}.answer`)));
    assert.equal(await post({ session: a.id, answer: 'yes', confirm: true }), 200);
    assert.equal(readFileSync(join(store.dir, `${a.id}.answer`), 'utf8'), 'yes');
    assert.ok(audit.includes('approve:unconfirmed') && audit.includes('approve:ok'), 'every attempt is recorded');
  } finally {
    // Stopping the server while the client's last sockets are still closing trips a libuv assertion on Windows when the runner forces its exit.
    await new Promise((r) => setTimeout(r, 100));
    await host.stop();
  }
});
