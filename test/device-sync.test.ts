// Moving a person's state by file: nothing secret travels, a bad archive writes nothing, a differing setting asks, and appended records all survive.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { apply, collect, pack, plan, unpack } from '../src/core/devicesync/archive.ts';

const NOW = Date.UTC(2026, 11, 12);
const home = () => mkdtempSync(join(tmpdir(), 'crew-devsync-'));
const put = (h: string, path: string, text: string) => { const f = join(h, ...path.split('/')); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const get = (h: string, path: string) => readFileSync(join(h, ...path.split('/')), 'utf8');
const files = (h: string): string[] => readdirSync(h, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => join(d.parentPath, d.name));

function device(): string {
  const h = home();
  put(h, 'agentops/settings.json', JSON.stringify({ maxHops: 3, reservePercent: 95 }));
  put(h, 'agentops/accounts.json', JSON.stringify([{ id: 'work', provider: 'claude', plan: 'max', token: 'must-not-travel', nested: { apiKey: 'must-not-travel' } }]));
  put(h, 'agentops/ledger/box/2026-12.jsonl', '{"id":"u1","ts":1}\n{"id":"u2","ts":2}\n');
  put(h, 'schedules/ws/history.jsonl', '{"job":"lint","startedAt":1}\n');
  put(h, 'license/license.json', '{"token":"license-secret"}');
  put(h, 'agentops/queue.json', '[{"prompt":"private work"}]');
  return h;
}

test('export carries settings, accounts without secrets, ledger and history, and nothing else', () => {
  const entries = collect(device());
  assert.deepEqual(entries.map((e) => e.path), ['agentops/accounts.json', 'agentops/ledger/box/2026-12.jsonl', 'agentops/settings.json', 'schedules/ws/history.jsonl']);
  const text = pack(entries, NOW);
  assert.ok(!text.includes('must-not-travel') && !text.includes('license-secret') && !text.includes('private work'), 'no token, license or queue in the archive');
});

test('an archive that holds something shaped like a secret is not written', () => {
  const key = ['sk', 'ant', 'api03', 'A'.repeat(40)].join('-');
  assert.throws(() => pack([{ path: 'agentops/settings.json', kind: 'json', text: JSON.stringify({ note: key }) }], NOW), /archive was not written: agentops\/settings\.json: looks like a/);
});

test('import on a second device shows its plan first, --dry-run writes nothing, and the files then match', () => {
  const a = device();
  const b = home();
  const archive = unpack(pack(collect(a), NOW));
  const items = plan(b, archive);
  assert.deepEqual(items.map((i) => i.action), ['add', 'add', 'add', 'add']);
  assert.deepEqual(files(b), [], 'planning wrote nothing');
  assert.equal(apply(b, items), 4);
  assert.deepEqual(JSON.parse(get(b, 'agentops/settings.json')), JSON.parse(get(a, 'agentops/settings.json')));
  assert.equal(get(b, 'agentops/ledger/box/2026-12.jsonl'), get(a, 'agentops/ledger/box/2026-12.jsonl'));
  assert.ok(!get(b, 'agentops/accounts.json').includes('must-not-travel'));
  assert.deepEqual(plan(b, archive).map((i) => i.action), ['same', 'same', 'same', 'same'], 'a second import changes nothing');
});

test('a setting that differs asks: it is listed and left alone until the person keeps or takes', () => {
  const a = device();
  const b = home();
  put(b, 'agentops/settings.json', JSON.stringify({ maxHops: 5, extra: true }));
  const archive = unpack(pack(collect(a), NOW));
  const ask = plan(b, archive).find((i) => i.path === 'agentops/settings.json')!;
  assert.equal(ask.action, 'conflict');
  assert.deepEqual(ask.conflicts, ['maxHops']);
  apply(b, [ask]);
  assert.deepEqual(JSON.parse(get(b, 'agentops/settings.json')), { maxHops: 5, extra: true, reservePercent: 95 }, 'the new key is added, the differing one is left as it was here');
  const keep = plan(b, archive, 'keep').find((i) => i.path === 'agentops/settings.json')!;
  apply(b, [keep]);
  assert.equal(JSON.parse(get(b, 'agentops/settings.json')).maxHops, 5);
  const take = plan(b, archive, 'take').find((i) => i.path === 'agentops/settings.json')!;
  apply(b, [take]);
  assert.equal(JSON.parse(get(b, 'agentops/settings.json')).maxHops, 3);
});

test('two devices that appended usage both keep every row', () => {
  const a = device();
  const b = home();
  put(b, 'agentops/ledger/box/2026-12.jsonl', '{"id":"u2","ts":2}\n{"id":"u3","ts":3}\n');
  apply(b, plan(b, unpack(pack(collect(a), NOW))));
  assert.deepEqual(get(b, 'agentops/ledger/box/2026-12.jsonl').trim().split('\n').map((l) => (JSON.parse(l) as { id: string }).id), ['u2', 'u3', 'u1'], 'nothing removed, the missing row added once');
});

test('a corrupt, cut-off, wrong-passphrase, wrong-checksum or too-new archive is refused with the reason', () => {
  const entries = collect(device());
  const plain = pack(entries, NOW);
  const locked = pack(entries, NOW, 'correct horse');
  assert.throws(() => unpack(plain.slice(0, 40)), /damaged or cut short/);
  assert.throws(() => unpack('{"format":"other"}'), /not an onecrew archive/);
  assert.throws(() => unpack(locked), /encrypted: give its passphrase/);
  assert.throws(() => unpack(locked, 'wrong'), /passphrase is wrong/);
  assert.equal(unpack(locked, 'correct horse').entries.length, 4);
  assert.throws(() => unpack(plain.replace('"createdAt\\":', '"createdAt\\":1,\\"x\\":')), /checksum/);
  assert.throws(() => unpack(plain.replace(/"version": 1/, '"version": 9')), /version 9; this build reads up to version 1/);
  assert.ok(!locked.includes('must') && !locked.includes('ledger'), 'an encrypted archive shows none of its content');
});

test('an archive naming a file outside the allowed list, or a path that escapes the folder, is refused', () => {
  for (const bad of ['../outside.json', '/etc/passwd', 'license/license.json', 'agentops/queue.json']) {
    const text = JSON.stringify({ format: 'onecrew-sync', version: 1, encrypted: false, sha256: '', payload: '' });
    const payload = JSON.stringify({ createdAt: NOW, entries: [{ path: bad, kind: 'json', text: '{}' }] });
    const env = JSON.parse(text) as Record<string, unknown>;
    env.payload = payload;
    env.sha256 = createHash('sha256').update(payload).digest('hex');
    assert.throws(() => unpack(JSON.stringify(env)), /names a file it may not hold/, bad);
  }
});

test('the sync command exports, plans, dry-runs, applies, and keeps the passphrase out of its arguments', async () => {
  const { syncCommand } = await import('../src/core/devicesync/cli.ts');
  const a = device();
  const b = home();
  const file = join(home(), 'me.onecrew-sync');
  const out: string[] = [];
  const say = (t: string) => out.push(t);
  assert.equal(syncCommand(['export', file], a, say, NOW, {}), 0);
  assert.match(out.join('\n'), /Wrote 4 file\(s\).*not encrypted/);
  out.length = 0;
  assert.equal(syncCommand(['export', file], a, say, NOW, {}), 1, 'an existing file is not replaced silently');
  assert.equal(syncCommand(['import', file, '--dry-run'], b, say, NOW, {}), 0);
  assert.match(out.join('\n'), /add\s+agentops\/settings\.json[\s\S]*Dry run: nothing was written/);
  assert.deepEqual(files(b), []);
  assert.equal(syncCommand(['import', file], b, say, NOW, {}), 0);
  assert.equal(files(b).length, 4);
  put(b, 'agentops/settings.json', JSON.stringify({ maxHops: 9 }));
  out.length = 0;
  assert.equal(syncCommand(['import', file], b, say, NOW, {}), 3, 'a differing setting is reported with a non-zero code');
  assert.match(out.join('\n'), /conflict\s+agentops\/settings\.json: 1 setting\(s\) differ: maxHops/);
  assert.equal(syncCommand(['import', file, '--keep', '--take'], b, say, NOW, {}), 2);
  const locked = join(home(), 'locked');
  assert.equal(syncCommand(['export', locked], a, say, NOW, { ONECREW_SYNC_PASSPHRASE: 'pw' }), 0);
  out.length = 0;
  assert.equal(syncCommand(['import', locked, '--dry-run'], home(), say, NOW, {}), 1);
  assert.match(out.join('\n'), /encrypted: give its passphrase/);
});

test('a secret this device keeps is not a difference, and taking another device\'s accounts keeps this one signed in', () => {
  const account = (label: string, extra: Record<string, unknown> = {}) => ({ id: 'work', provider: 'claude', label, auth: 'api-key', priority: 1, enabled: true, ...extra });
  const here = home();
  put(here, 'agentops/accounts.json', JSON.stringify([account('Work', { secretRef: 'ANTHROPIC_KEY_WORK' })]));
  put(here, 'agentops/settings.json', JSON.stringify({ maxHops: 3, apiKey: 'kept-here' }));
  const there = home();
  put(there, 'agentops/accounts.json', JSON.stringify([account('Work', { secretRef: 'OTHER_REF' })]));
  put(there, 'agentops/settings.json', JSON.stringify({ maxHops: 3 }));
  const same = plan(here, unpack(pack(collect(there), NOW)));
  assert.deepEqual(same.map((i) => [i.path, i.action]), [['agentops/accounts.json', 'same'], ['agentops/settings.json', 'same']]);
  put(there, 'agentops/accounts.json', JSON.stringify([account('Work laptop')]));
  put(there, 'agentops/settings.json', JSON.stringify({ maxHops: 7 }));
  const items = plan(here, unpack(pack(collect(there), NOW)), 'take');
  apply(here, items);
  const accounts = JSON.parse(get(here, 'agentops/accounts.json'));
  assert.equal(accounts[0].label, 'Work laptop', 'the other device\'s value is taken');
  assert.equal(accounts[0].secretRef, 'ANTHROPIC_KEY_WORK', 'and this device\'s own reference stays');
  assert.deepEqual(JSON.parse(get(here, 'agentops/settings.json')), { maxHops: 7, apiKey: 'kept-here' });
});

test('personal rules travel, stay readable only by their owner, and a rule removed on one computer does not come back unasked', () => {
  const rule = (id: string, text: string) => ({ id, text, targets: {}, sets: [], on: true, createdAt: 1 });
  const a = home();
  put(a, 'rules.json', JSON.stringify({ version: 1, rules: [rule('r1', 'do not push today'), rule('r2', 'use the work account')], sets: [] }));
  const b = home();
  apply(b, plan(b, unpack(pack(collect(a), NOW))));
  assert.deepEqual(JSON.parse(get(b, 'rules.json')).rules.map((r: { id: string }) => r.id), ['r1', 'r2']);
  if (process.platform !== 'win32') assert.equal(statSync(join(b, 'rules.json')).mode & 0o777, 0o600);
  put(b, 'rules.json', JSON.stringify({ version: 1, rules: [rule('r2', 'use the work account')], sets: [] }));
  const items = plan(b, unpack(pack(collect(a), NOW)));
  assert.deepEqual(items.map((i) => [i.path, i.action]), [['rules.json', 'conflict']], 'r1 was removed here: it is listed, not put back');
  assert.equal(JSON.parse(get(b, 'rules.json')).rules.length, 1);
});
