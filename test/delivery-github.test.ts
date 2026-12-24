import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee } from '../src/core/company/people.ts';
import { pullAnswers } from '../src/core/delivery/answers.ts';
import { deliverCommand, deliveryDir, realSeams } from '../src/core/delivery/cli.ts';
import { messageMarker } from '../src/core/delivery/github.ts';
import { checkConfig, deliver, flush, opened, readLog, saveConfig, type Message } from '../src/core/delivery/router.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';
import type { Pack } from '../src/core/roles/pack.ts';
import { answerItem, storeAt, type Where } from '../src/core/roles/service.ts';
import { recordRun } from '../src/core/roles/store.ts';

// A GitHub issue as a delivery target, and answering an Inbox item from it (issue 260).

interface FakeIssue { number: number; title: string; body: string; state: string; comments: { id: number; body: string; user: { id: number; login: string; type?: string } }[] }
/** An in-memory GitHub: issues, comments, search by body text. Records every write. */
function fakeGitHub(): GitHubApi & { issues: FakeIssue[]; writes: string[]; comment: (n: number, body: string, user: { id: number; login: string; type?: string }) => void } {
  const issues: FakeIssue[] = [];
  const writes: string[] = [];
  let ids = 1000;
  const at = (path: string): FakeIssue => issues.find((i) => i.number === Number(/issues\/(\d+)/.exec(path)![1]))!;
  return {
    issues, writes,
    comment(n, body, user) { issues.find((i) => i.number === n)!.comments.push({ id: ++ids, body, user }); },
    call(method, path, body) {
      const b = body as Record<string, string> | undefined;
      if (method === 'GET' && path.startsWith('search/issues')) {
        const q = decodeURIComponent(path.split('q=')[1]!);
        const key = /"onecrew-message:([^"]+)"/.exec(q)![1]!;
        return { items: issues.filter((i) => i.body.includes(`onecrew-message:${key}`)).map((i) => ({ number: i.number, state: i.state, body: i.body })) };
      }
      if (method === 'GET' && path.endsWith('/comments?per_page=100')) return at(path).comments;
      if (method === 'GET') { const i = at(path); return { number: i.number, state: i.state, body: i.body }; }
      writes.push(`${method} ${path}`);
      if (method === 'POST' && /issues$/.test(path)) { const i = { number: issues.length + 1, title: b!.title!, body: b!.body!, state: 'open', comments: [] }; issues.push(i); return { number: i.number }; }
      if (method === 'POST' && path.endsWith('/comments')) { at(path).comments.push({ id: ++ids, body: b!.body!, user: { id: 1, login: 'onecrew-bot', type: 'Bot' } }); return {}; }
      if (method === 'PATCH') { at(path).state = b!.state!; return {}; }
      throw new Error(`unexpected ${method} ${path}`);
    },
  };
}

const where = (): Where => ({ root: mkdtempSync(join(tmpdir(), 'crew-ghissue-root-')), home: mkdtempSync(join(tmpdir(), 'crew-ghissue-home-')) });
const pack = (name: string) => ({ name, outputs: ['inbox'] as Pack['outputs'], autonomy: { inbox: 'act' } as Pack['autonomy'], runner: 'builtin:x', reportsTo: [] as string[] });
/** A workspace with a github-issue target, one open Inbox item from the CFO role, and that item's message. */
function setup(o: { registry?: boolean; owners?: boolean } = {}) {
  const w = where();
  if (o.owners !== false) {
    mkdirSync(join(w.root, '.onecrew', 'company'), { recursive: true });
    writeFileSync(join(w.root, '.onecrew', 'company', 'authority.json'), JSON.stringify({ version: 1, actions: { 'role-cfo': ['company_owner'] } }));
  }
  if (o.registry !== false) {
    addEmployee(w.root, { id: 'dana', githubId: 101, login: 'dana', email: 'dana@acme.test', department: 'finance', position: 'CFO', authority: 'company_owner' });
    addEmployee(w.root, { id: 'lee', githubId: 102, login: 'lee', email: 'lee@acme.test', department: 'engineering', position: 'Engineer', authority: 'employee', manager: 'dana' });
  }
  saveConfig(w.root, { version: 1, targets: [{ name: 'issues', kind: 'github-issue', repo: 'acme/ops' }], rules: [{ target: 'issues' }] });
  recordRun(storeAt(w), pack('cfo'), { findings: [{ subject: 'cash', kind: 'runway', title: 'Runway is under six months', severity: 'high', evidence: [{ source: 'ledger', ref: 'Nov' }] }] }, { roles: ['cfo'], now: 1 });
  const item = storeAt(w).items()[0]!.id;
  const gh = fakeGitHub();
  const dir = deliveryDir(w.root, w.home);
  const seams = realSeams(w.root, w.home, gh);
  const m: Message = { key: `finding:${item}`, source: 'cfo', kind: 'finding', severity: 'high', title: 'Runway is under six months', scopes: ['company'], item };
  return { w, item, gh, dir, seams, m };
}

test('a github-issue target needs a repository, and is a kind that sends', () => {
  assert.deepEqual(checkConfig({ version: 1, targets: [{ name: 'i', kind: 'github-issue' }], rules: [] }), ['target i: a github-issue target needs --repo owner/name']);
  assert.deepEqual(checkConfig({ version: 1, targets: [{ name: 'i', kind: 'github-issue', repo: 'acme/ops' }], rules: [] }), []);
});

test('each message is one issue: a new version comments on it, the same version is not sent again', () => {
  const { w, gh, dir, seams, m } = setup();
  deliver(w.root, dir, m, seams, 10);
  deliver(w.root, dir, m, seams, 20);
  deliver(w.root, dir, { ...m, version: '2', title: 'Runway is under five months' }, seams, 30);
  assert.equal(gh.issues.length, 1);
  const issue = gh.issues[0]!;
  assert.equal(issue.title, '[high] Runway is under six months');
  assert.ok(issue.body.includes(messageMarker(m.key)));
  assert.match(issue.body, /reply here with `\/approve`/);
  assert.doesNotMatch(issue.body, /ledger|Nov/, 'no evidence leaves the Inbox');
  assert.equal(issue.comments.length, 1);
  assert.match(issue.comments[0]!.body, /^Updated: \[high\] Runway is under five months/);
  assert.deepEqual(opened(dir).map((o) => o.ref), ['acme/ops#1']);
});

test('an answer in the Inbox closes the issue on the next flush; an issue a person closed is not reopened', async () => {
  const { w, item, gh, dir, seams, m } = setup();
  deliver(w.root, dir, m, seams, 10);
  assert.equal(flush(w.root, dir, seams, 20).closed, 0);
  await answerItem(w, item, 'done', { as: { id: 'dana' } });
  assert.equal(flush(w.root, dir, seams, 30).closed, 1);
  assert.equal(gh.issues[0]!.state, 'closed');
  assert.match(gh.issues[0]!.comments.at(-1)!.body, /was answered or read in OneCrew OS/);
  assert.deepEqual(opened(dir), []);
  assert.ok(readLog(dir).some((e) => e.outcome === 'closed'));
  deliver(w.root, dir, { ...m, version: '3' }, seams, 40);
  assert.equal(gh.issues.length, 1);
  assert.equal(gh.issues[0]!.state, 'closed');
  assert.deepEqual(opened(dir), [], 'nothing waits on an issue a person closed');
});

test('a reply from a registered owner answers the item, and the issue then closes', async () => {
  const { w, item, gh, dir, seams, m } = setup();
  deliver(w.root, dir, m, seams, 10);
  gh.comment(1, '/reject the forecast already covers this', { id: 101, login: 'dana' });
  const r = await pullAnswers(w.root, dir, gh, { home: w.home! });
  assert.deepEqual(r, { answered: 1, refused: 0, read: 1 });
  const it = storeAt(w).items().find((i) => i.id === item)!;
  assert.deepEqual([it.status, it.by, it.authority], ['rejected', 'dana', 'company_owner']);
  assert.match(gh.issues[0]!.comments.at(-1)!.body, /^Taken: reject by dana/);
  // A reply already read is not taken, or answered, twice.
  const said = gh.issues[0]!.comments.length;
  assert.deepEqual(await pullAnswers(w.root, dir, gh, { home: w.home! }), { answered: 0, refused: 0, read: 1 });
  assert.equal(gh.issues[0]!.comments.length, said);
  flush(w.root, dir, seams, 20);
  assert.equal(gh.issues[0]!.state, 'closed');
  assert.deepEqual(await pullAnswers(w.root, dir, gh, { home: w.home! }), { answered: 0, refused: 0, read: 0 });
});

test('a reply is not taken from someone outside the registry, without the owner profile, without a reason, or with no registry', async () => {
  const { w, item, gh, dir, seams, m } = setup();
  deliver(w.root, dir, m, seams, 10);
  gh.comment(1, '/approve', { id: 999, login: 'stranger' });
  gh.comment(1, '/done', { id: 102, login: 'lee' });
  gh.comment(1, '/reject', { id: 101, login: 'dana' });
  gh.comment(1, 'looks fine to me', { id: 101, login: 'dana' });
  const r = await pullAnswers(w.root, dir, gh, { home: w.home! });
  assert.deepEqual(r, { answered: 0, refused: 3, read: 1 });
  const said = gh.issues[0]!.comments.filter((c) => c.user.type === 'Bot').map((c) => c.body);
  assert.match(said[0]!, /@stranger: not taken\. This GitHub account is not an active employee/);
  assert.match(said[1]!, /@lee: not taken\. cfo matters are answered by company_owner; lee is employee/);
  assert.match(said[2]!, /@dana: not taken\. `\/reject` needs a reason/);
  assert.equal(storeAt(w).items().find((i) => i.id === item)!.status, 'open');

  const bare = setup({ registry: false, owners: false });
  deliver(bare.w.root, bare.dir, bare.m, bare.seams, 10);
  bare.gh.comment(1, '/done', { id: 101, login: 'dana' });
  assert.equal((await pullAnswers(bare.w.root, bare.dir, bare.gh, { home: bare.w.home! })).refused, 1);
  assert.match(bare.gh.issues[0]!.comments.at(-1)!.body, /no employee registry, so a reply here cannot be verified/);
  assert.equal(storeAt(bare.w).items()[0]!.status, 'open');
});

test('onecrew deliver adds a github-issue target with its repository and reads answers', async () => {
  const { w, gh, dir, seams, m } = setup();
  const out: string[] = [];
  assert.equal(await deliverCommand(['target', 'add', 'board', '--kind', 'github-issue', '--repo', 'acme/web'], w.root, (t) => out.push(t), { home: w.home!, api: gh }), 0, out.join('\n'));
  assert.equal(await deliverCommand(['target', 'add', 'bad', '--kind', 'github-issue'], w.root, (t) => out.push(t), { home: w.home!, api: gh }), 1);
  assert.match(out.at(-1)!, /needs --repo owner\/name/);
  await deliverCommand(['targets'], w.root, (t) => out.push(t), { home: w.home!, api: gh });
  assert.ok(out.includes('board  github-issue  acme/web'));
  deliver(w.root, dir, m, seams, 10);
  gh.comment(1, '/done', { id: 101, login: 'dana' });
  assert.equal(await deliverCommand(['answers'], w.root, (t) => out.push(t), { home: w.home!, api: gh }), 0);
  assert.equal(out.at(-1), '1 issue read: 1 answer taken, 0 not taken. onecrew deliver flush closes the answered ones.');
  assert.equal(await deliverCommand(['flush'], w.root, (t) => out.push(t), { home: w.home!, api: gh }), 0);
  assert.match(out.at(-1)!, /closed 1/);
});
