// What several windows, commands and branches write at once, and what happens to a file that is damaged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { appendEntry, ledgerFile, readLedger, verifyChain } from '../src/core/evidence/ledger.ts';
import { appendAudit, verifyAudit } from '../src/core/hub/audit.ts';
import { withLock } from '../src/core/lock.ts';
import { readRecord, updateJson, writeJsonAtomic } from '../src/core/state.ts';
import { addItem, startItem } from '../src/core/work/ops.ts';
import { parseQueue, queueText } from '../src/core/work/queue-file.ts';
import { WorkStore } from '../src/core/work/store.ts';
import { loadConfig, updateConfig } from '../src/core/workspace.ts';

const SRC = resolve(import.meta.dirname, '..', 'src').replace(/\\/g, '/');
const folder = (): string => mkdtempSync(join(tmpdir(), 'crew-together-'));
const who = { session: 'S1', agent: 'claude' };
const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};
const repository = (): string => { const root = folder(); git(root, 'init', '-q', '-b', 'main'); writeFileSync(join(root, 'a.txt'), 'a'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'a'); return root; };

/** Runs one program in several processes that all start their work at the same moment. */
async function atOnce(count: number, program: string): Promise<void> {
  const go = Date.now() + 1500;
  await Promise.all(Array.from({ length: count }, (_, i) => new Promise<void>((ok, bad) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', `const me = ${i}; const S = 'file://${SRC.startsWith('/') ? '' : '/'}${SRC}'; ${program.replace('/*GO*/', `while (Date.now() < ${go});`)}`], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = ''; p.stderr.on('data', (d: Buffer) => { err += d; });
    p.on('close', (code) => (code === 0 ? ok() : bad(new Error(err))));
  })));
}

test('commands that write at the same moment all count', async () => {
  const dir = folder(), at = JSON.stringify(dir.replace(/\\/g, '/'));
  await atOnce(3, `
    const { updateJson } = await import(S + '/core/state.ts'); const { PaneStore } = await import(S + '/core/agentpane/sessions.ts');
    const { registerWorkspace } = await import(S + '/core/workspace.ts'); const { appendEntry } = await import(S + '/core/evidence/ledger.ts'); const { appendAudit } = await import(S + '/core/hub/audit.ts');
    /*GO*/
    for (let i = 0; i < 15; i++) {
      updateJson(${at} + '/n.json', { n: 0 }, (v) => { v.n++; });
      new PaneStore(${at}, ${at} + '/home').create('claude', 'a');
      registerWorkspace(${at} + '/w' + me + '-' + i, [], ${at} + '/home', null);
      appendEntry(${at}, { kind: 'gates', base: 'b', head: 'h', change: 'c', by: 'p' + me, ok: true });
      appendAudit(${at} + '/audit.jsonl', { who: 'p' + me, what: 'w', scope: 's', outcome: 'ok' });
    }`);
  assert.equal(readRecord(join(dir, 'n.json'), { n: 0 }).n, 45);
  const { PaneStore } = await import('../src/core/agentpane/sessions.ts');
  const ids = new PaneStore(dir, join(dir, 'home')).list().map((s) => s.id);
  assert.equal(new Set(ids).size, 45, 'every session is kept and none shares a number');
  assert.equal(readRecord<{ workspaces: unknown[] }>(join(dir, 'home', 'workspaces.json'), { workspaces: [] }).workspaces.length, 45);
  assert.equal(readLedger(dir).length, 45);
  assert.deepEqual(verifyChain(readLedger(dir)), { ok: true });
  assert.deepEqual(verifyAudit(join(dir, 'audit.jsonl')), { ok: true, entries: 45 });
});

test('a lock is passed through by its holder, let go after an error, and taken over from a program that is gone', () => {
  const lock = join(folder(), 'x.lock');
  assert.equal(withLock(lock, () => withLock(lock, () => 7)), 7);
  assert.throws(() => withLock(lock, () => { throw new Error('stop'); }), /stop/);
  assert.equal(existsSync(lock), false);
  writeFileSync(lock, JSON.stringify({ pid: 2 ** 30, at: Date.now() }));
  assert.equal(withLock(lock, () => 1), 1);
  writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }));
  assert.throws(() => withLock(lock, () => 1, { waitMs: 50 }), /being changed by another process/);
});

test('damaged settings are refused and stay as they are; any other damaged file is kept beside the new one', () => {
  const file = join(folder(), 'config.json');
  const text = '{ "autoStart": ["web"], }';
  writeFileSync(file, text);
  assert.throws(() => loadConfig(file), /config\.json cannot be read, so nothing goes by it or changes it/);
  assert.throws(() => updateConfig(file, (c) => { c.autoDash = false; }), /cannot be read/);
  assert.equal(readFileSync(file, 'utf8'), text);
  writeJsonAtomic(file, { autoDash: false });
  assert.equal(readFileSync(`${file}.damaged`, 'utf8'), text);
  assert.deepEqual(updateJson(file, {}, (c: Record<string, unknown>) => ({ ...c, a: 1 })), { autoDash: false, a: 1 });
});

test('two branches that both add work are merged by git alone, with a number for every item', () => {
  const root = repository();
  const store = (at: string): WorkStore => new WorkStore(at);
  addItem(store(root), who, { title: 'Base' });
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base');
  git(root, 'checkout', '-qb', 'one'); const one = addItem(store(root), who, { title: 'From one' }); startItem(store(root), who, 'W-1');
  store(root).writeHandoff({ at: 1, session: 'S1', agent: 'claude', summary: 'one', next: [], blockers: [], decisions: [], facts: { branch: 'one', head: '', ahead: 0, behind: 0, dirty: [], lastChecks: '' } }, '# Handoff\n\nWritten one\n');
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'one');
  git(root, 'checkout', '-q', 'main'); const two = addItem(store(root), who, { title: 'From main' });
  store(root).writeHandoff({ at: 2, session: 'S2', agent: 'codex', summary: 'two', next: [], blockers: [], decisions: [], facts: { branch: 'main', head: '', ahead: 0, behind: 0, dirty: [], lastChecks: '' } }, '# Handoff\n\nWritten two\n');
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'two');
  assert.deepEqual([one.id, two.id], ['W-2', 'W-3'], 'the other branch is looked at for the next number');
  git(root, 'merge', '-q', '--no-edit', 'one');
  const q = store(root).load();
  assert.deepEqual(q.order.map((id) => q.items[id]!.title).sort(), ['Base', 'From main', 'From one']);
  assert.equal(q.items['W-1']!.status, 'in-progress', 'the change made on the branch counts');
  assert.equal(store(root).verifyJournal(), null);
  assert.equal(store(root).readHandoff()!.summary, 'two');
  assert.equal(addItem(store(root), who, { title: 'After' }).id, 'W-4');
  assert.equal(store(root).verifyJournal(), null, 'the entry after a merge names both sides');
});

test('a worktree never gives a number another worktree has given, saved or not', () => {
  const root = repository(), other = join(folder(), 'wt');
  git(root, 'worktree', 'add', '-q', other, '-b', 'side');
  assert.equal(addItem(new WorkStore(root), who, { title: 'Here' }).id, 'W-1');
  assert.equal(addItem(new WorkStore(other), who, { title: 'There' }).id, 'W-2');
  assert.equal(addItem(new WorkStore(root), who, { title: 'Here again' }).id, 'W-3');
});

test('two computers that took one number offline keep both items', () => {
  const item = (createdAt: number, title: string) => ({ id: 'W-1', title, status: 'todo' as const, priority: 2, source: 'manual' as const, dependsOn: [], labels: [], createdAt, updatedAt: createdAt });
  const text = (createdAt: number, title: string) => queueText({ version: 2, rev: 1, updatedAt: createdAt, nextId: 2, order: ['W-1'], items: { 'W-1': item(createdAt, title) } }).split('\n');
  const a = text(20, 'Later'), b = text(10, 'Earlier');
  // As git leaves it: the first line, one side's lines, the other's, the last line.
  const q = parseQueue([a[0], ...a.slice(1, -2), ...b.slice(1, -2), a.at(-2), ''].join('\n'));
  assert.deepEqual(Object.values(q.items).map((i) => `${i.id} ${i.title}`), ['W-1 Earlier', 'W-2 Later']);
  assert.equal(q.nextId, 3);
  assert.deepEqual(parseQueue(queueText(q)), q);
});

test('evidence recorded on two branches is merged by git alone and still shows an edit or a removed line', () => {
  const root = repository();
  const add = (by: string): unknown => appendEntry(root, { kind: 'gates', base: 'b', head: 'h', change: 'c', by, ok: true });
  add('base'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base');
  git(root, 'checkout', '-qb', 'one'); add('one'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'one');
  git(root, 'checkout', '-q', 'main'); add('two'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'two');
  git(root, 'merge', '-q', '--no-edit', 'one');
  assert.deepEqual(verifyChain(readLedger(root)), { ok: true });
  add('after');
  assert.deepEqual(verifyChain(readLedger(root)), { ok: true });
  const lines = readFileSync(ledgerFile(root), 'utf8').trim().split('\n');
  assert.equal(lines.length, 4);
  for (const gone of [0, 1, 2]) {
    writeFileSync(ledgerFile(root), `${lines.filter((_, i) => i !== gone).join('\n')}\n`);
    assert.equal(verifyChain(readLedger(root)).ok, false, `line ${gone + 1} is missed when it is gone`);
  }
  writeFileSync(ledgerFile(root), `${lines.join('\n').replace('"by":"one"', '"by":"eve"')}\n`);
  assert.equal(verifyChain(readLedger(root)).ok, false);
});

test('the trail of a long audit is added to from its end', () => {
  const file = join(folder(), 'hub', 'audit.jsonl');
  mkdirSync(join(file, '..'), { recursive: true });
  for (let i = 0; i < 30; i++) appendAudit(file, { who: 'a', what: 'b', scope: 'é'.repeat(100), outcome: 'ok', detail: 'ü'.repeat(300) });
  assert.deepEqual(verifyAudit(file), { ok: true, entries: 30 });
});
