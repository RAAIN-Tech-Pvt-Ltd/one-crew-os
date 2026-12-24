/** Approving a post: who may, exactly what, and what happens without it (#385). */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { verifyAudit } from '../src/core/hub/audit.ts';
import { answerItem, inboxEntries } from '../src/core/roles/service.ts';
import { RoleStore } from '../src/core/roles/store.ts';
import { approvePost, askForChange, editPost, nextVersion, publishable, rejectPost } from '../src/core/social/approval.ts';
import { socialCommand } from '../src/core/social/cli.ts';
import { tick } from '../src/core/social/tick.ts';
import { latest } from '../src/core/social/types.ts';
import { answer, at, people, social } from './fixtures/social.ts';

/** A written post waiting for its approval, in a company with people unless `alone`. People are added after it is written: as someone, documents are searched only in a repository on GitHub. */
async function waiting(o: Parameters<typeof social>[0] & { alone?: boolean; settings?: object } = {}) {
  const { alone, settings, ...rest } = o;
  const s = social(rest);
  await tick(s.deps);
  if (!alone) people(s.root);
  if (settings) { mkdirSync(join(s.root, '.onecrew'), { recursive: true }); writeFileSync(join(s.root, '.onecrew', 'social.json'), JSON.stringify({ version: 1, ...settings })); }
  const items = () => new RoleStore(s.root, s.home).items().filter((i) => i.post);
  return { ...s, items, hash: () => latest(s.store.post('P-1'))!.hash, by: (id: string) => ({ who: { id }, via: 'test' }) };
}
const refused = (f: () => unknown, why: RegExp): void => { assert.throws(f, (e: Error) => { assert.match(e.message, /^refused/); assert.match(e.message, why); return true; }); };

test('only a person with the authority approves; the rest are refused and it is on record', async (t) => {
  const s = await waiting();
  t.after(() => s.store.close());
  refused(() => approvePost(s.deps, 'P-1', s.by('sam')), /sam is employee/);
  refused(() => approvePost(s.deps, 'P-1', s.by('audrey')), /audrey is auditor/);
  refused(() => approvePost(s.deps, 'P-1', s.by('nobody')), /not an active employee/);
  refused(() => approvePost(s.deps, 'P-1', { via: 'test' }), /say who you are/);
  assert.equal(s.store.post('P-1').state, 'waiting');
  assert.equal(approvePost(s.deps, 'P-1', s.by('maya')).state, 'approved');
  assert.deepEqual(s.store.post('P-1').approvals.map((a) => [a.by, a.authority, a.hash]), [['maya', 'department_lead', s.hash()]]);
  assert.equal(publishable(s.deps, 'P-1').n, 1);
  const trail = readFileSync(s.store.trail, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { who: string; outcome: string });
  assert.deepEqual(trail.map((e) => [e.who, e.outcome]), [['sam', 'refused'], ['audrey', 'refused'], ['nobody', 'refused'], ['unknown', 'refused'], ['maya', 'ok']]);
  assert.equal(verifyAudit(s.store.trail).ok, true);
  writeFileSync(s.store.trail, readFileSync(s.store.trail, 'utf8').replace('"sam"', '"eve"'));
  assert.equal(verifyAudit(s.store.trail).ok, false, 'a changed entry shows');
});

test('a department\'s post is approved by its own lead or the company owner', async (t) => {
  const s = await waiting({ plan: { scope: 'department:Marketing' } });
  t.after(() => s.store.close());
  refused(() => approvePost(s.deps, 'P-1', s.by('eng')), /belongs to Engineering/);
  assert.equal(approvePost(s.deps, 'P-1', s.by('maya')).state, 'approved');
});

test('editing an approved post makes it unapproved, and it is asked for again', async (t) => {
  const s = await waiting();
  t.after(() => s.store.close());
  approvePost(s.deps, 'P-1', s.by('olive'));
  const old = s.hash();
  assert.equal(s.items()[0]!.status, 'done');
  const p = await editPost(s.deps, 'P-1', 'sam', 'x:acme', { text: 'Exports are quick now.' });
  assert.deepEqual([p.state, p.approvals, p.versions.length, latest(p)!.by], ['waiting', [], 2, 'sam']);
  assert.throws(() => publishable(s.deps, 'P-1'), /it is waiting, not approved/);
  assert.deepEqual(s.items().map((i) => i.status), ['open'], 'the same item, open again');
  refused(() => approvePost(s.deps, 'P-1', { ...s.by('olive'), hash: old }), /changed since you saw it/);
  assert.equal(approvePost(s.deps, 'P-1', { ...s.by('olive'), hash: s.hash() }).state, 'approved');
  const long = await editPost(s.deps, 'P-1', 'sam', 'x:acme', { text: 'a'.repeat(281) });
  assert.equal(long.state, 'blocked', 'a person\'s words are checked too');
});

test('the publisher refuses anything that differs from what was approved', async (t) => {
  const accounts = ['x:acme'];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const s = await waiting({ files: { 'media/a.png': png }, plan: { accounts, media: { assets: ['media/a.png'] } }, replies: [answer(accounts, 'Exports are fast.')] });
  t.after(() => s.store.close());
  const file = join(s.store.mediaDir, latest(s.store.post('P-1'))!.variants[0]!.media[0]!.file);
  approvePost(s.deps, 'P-1', s.by('olive'));
  assert.equal(publishable(s.deps, 'P-1').n, 1);

  writeFileSync(file, Buffer.concat([png, Buffer.from('x')]));
  refused(() => publishable(s.deps, 'P-1'), /media\/a\.png differs from the approved file/);
  writeFileSync(file, png);
  s.store.changePost('P-1', (p) => ({ ...p, versions: p.versions.map((v) => ({ ...v, variants: v.variants.map((x) => ({ ...x, text: 'Something else.' })) })) }), s.now());
  refused(() => publishable(s.deps, 'P-1'), /its words differ from the approved ones/);
  s.store.changePost('P-1', (p) => ({ ...p, versions: [nextVersion({ ...p, versions: [] }, 'eve', 0, latest(p)!.variants, [])] }), s.now());
  refused(() => publishable(s.deps, 'P-1'), /fewer than 1 approval/);
});

test('with two approvers, two people other than the plan\'s owner say yes', async (t) => {
  const s = await waiting({ plan: { owner: 'maya' }, settings: { approvers: 2 } });
  t.after(() => s.store.close());
  refused(() => approvePost(s.deps, 'P-1', s.by('maya')), /maya owns its plan/);
  assert.equal(approvePost(s.deps, 'P-1', s.by('olive')).state, 'waiting');
  refused(() => approvePost(s.deps, 'P-1', s.by('olive')), /already approved this version/);
  refused(() => publishable(s.deps, 'P-1'), /waiting, not approved/);
  assert.equal(approvePost(s.deps, 'P-1', s.by('eng')).state, 'approved');
  assert.equal(publishable(s.deps, 'P-1').n, 1);
  const alone = await waiting({ alone: true, settings: { approvers: 2 } });
  refused(() => approvePost(alone.deps, 'P-1', { via: 'test' }), /cannot be told apart/);
  alone.store.close();
});

test('a post nobody approved by its time moves to the plan\'s next free date, or is skipped', async (t) => {
  const weekly = await waiting({ alone: true, plan: { at: 'weekly sun 09:00' } });
  const once = await waiting({ alone: true });
  const skip = await waiting({ alone: true, plan: { at: 'weekly sun 09:00', late: 'skip' } });
  t.after(() => { for (const s of [weekly, once, skip]) s.store.close(); });
  for (const s of [weekly, once, skip]) s.set('2027-01-10 09:15');
  assert.deepEqual((await tick(weekly.deps)).moved, ['P-1']);
  assert.deepEqual([weekly.store.post('P-1').slot, weekly.store.post('P-1').state], [at('2027-01-17 09:00'), 'waiting']);
  weekly.set('2027-01-16 10:00');
  assert.deepEqual((await tick(weekly.deps)).planned, [], 'the date is taken');
  for (const s of [once, skip]) {
    assert.deepEqual((await tick(s.deps)).skipped, ['P-1']);
    assert.deepEqual([s.store.post('P-1').state, s.items()[0]!.status], ['skipped', 'read']);
    refused(() => approvePost(s.deps, 'P-1', { via: 'test' }), /is skipped/);
  }
});

test('the Inbox shows the whole post, and its answers approve, change or reject it', async (t) => {
  const s = await waiting({ replies: [answer(['x:acme', 'linkedin:acme'], 'First.'), answer(['x:acme', 'linkedin:acme'], 'Second.')], alone: true });
  t.after(() => s.store.close());
  const w = { root: s.root, home: s.home };
  const entry = () => inboxEntries(w, true).find((e) => e.post)!;
  assert.match(entry().wouldWrite.join('\n'), /would publish at .* to x:acme, linkedin:acme: The new export\n\nx:acme\nFirst\.\n/);
  await assert.rejects(answerItem(w, entry().id, 'done', { now: s.now() }), /asks for an approval/);
  assert.equal((await answerItem(w, entry().id, 'return', { reason: 'say it warmer', now: s.now() })).status, 'read');
  assert.deepEqual((await tick(s.deps)).written, ['P-1']);
  assert.match(s.prompts[1]!, /A person asked to change it: say it warmer/);
  assert.equal(entry().status, 'open');
  const done = await answerItem(w, entry().id, 'approve', { now: s.now() });
  assert.deepEqual([done.status, done.by, s.store.post('P-1').state], ['done', 'the person at this computer', 'approved']);
  rejectPost(s.deps, 'P-1', 'bad week for it', { via: 'test' });
  assert.deepEqual([s.store.post('P-1').state, entry().status], ['rejected', 'rejected']);
  assert.throws(() => askForChange(s.deps, 'P-1', 'x', { via: 'test' }), /is rejected/);
});

test('in the terminal a person sees all of it before approving, and an agent cannot approve', async (t) => {
  const s = await waiting({ alone: true });
  t.after(() => s.store.close());
  const run = async (env: NodeJS.ProcessEnv, ...args: string[]) => { const out: string[] = []; const code = await socialCommand(args, s.root, { out: (l) => out.push(l), now: s.now, home: s.home, env }); return { code, text: out.join('\n') }; };
  assert.match((await run({ CLAUDECODE: '1' }, 'approve', 'P-1', '--version', '1', '--yes')).text, /a person answers/);
  const shown = await run({}, 'approve', 'P-1');
  assert.match(shown.text, /Exports now finish in seconds\./);
  assert.match(shown.text, /onecrew social approve P-1 --version 1 --yes$/);
  assert.equal(s.store.post('P-1').state, 'waiting');
  assert.match((await run({}, 'approve', 'P-1', '--yes')).text, /which version you read/);
  await run({}, 'edit', 'P-1', '--account', 'x:acme', '--text', 'Shorter.');
  assert.match((await run({}, 'approve', 'P-1', '--version', '1', '--yes')).text, /changed since you saw it/);
  assert.match((await run({}, 'approve', 'P-1', '--version', '2', '--yes')).text, /is approved and goes out 2027-01-10 09:00/);
});
