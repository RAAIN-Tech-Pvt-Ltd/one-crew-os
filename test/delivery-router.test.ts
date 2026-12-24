import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deliverCommand, send } from '../src/core/delivery/cli.ts';
import { checkConfig, deliver, flush, quietUntil, readLog, render, route, saveConfig, type Config, type Message, type Seams, type Target } from '../src/core/delivery/router.ts';

const dirs = (): { root: string; dir: string } => ({ root: mkdtempSync(join(tmpdir(), 'crew-deliver-')), dir: mkdtempSync(join(tmpdir(), 'crew-deliver-state-')) });
const msg = (o: Partial<Message> = {}): Message => ({ key: 'k1', source: 'qa', kind: 'finding', severity: 'high', title: 'Checkout test fails', scopes: ['project:web', 'product:shop', 'department:eng', 'company'], item: 'I-0001', ...o });
const seams = (open = true, fail = 0): Seams & { sent: { target: string; text: string }[] } => {
  let left = fail;
  const sent: { target: string; text: string }[] = [];
  return { sent, send: (t: Target, text: string) => { if (left-- > 0) throw new Error('network down'); sent.push({ target: t.name, text }); }, isOpen: () => open };
};
const cfg = (rules: Config['rules']): Config => ({ version: 1, targets: [{ name: 'me', kind: 'desktop' }, { name: 'ops', kind: 'file', path: 'ops.log' }, { name: 'team', kind: 'pager' as Target['kind'], secretEnv: 'PAGER_TOKEN' }], rules });

test('rules route by scope, severity, kind and source, one message per target', () => {
  const c = cfg([{ target: 'me', minSeverity: 'high' }, { target: 'me', kinds: ['question'] }, { target: 'ops', scope: 'product:shop', kinds: ['finding'] }, { target: 'team', scope: 'product:other' }, { target: 'ops', source: 'cto' }]);
  assert.deepEqual(route(c, msg()).map((r) => r.target), ['me', 'ops']);
  assert.deepEqual(route(c, msg({ severity: 'low' })).map((r) => r.target), ['ops']);
  assert.deepEqual(route(c, msg({ severity: 'low', kind: 'question', scopes: ['company'] })).map((r) => r.target), ['me']);
});

test('a message carries a title, the source and the Inbox item, and is not sent twice', () => {
  const { root, dir } = dirs();
  const s = seams();
  const c = cfg([{ target: 'me' }]);
  assert.deepEqual(deliver(root, dir, msg(), s, 1000, c), ['me']);
  assert.deepEqual(deliver(root, dir, msg(), s, 2000, c), []);
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0]!.text, '[high] Checkout test fails (from qa, Inbox I-0001)');
  assert.deepEqual(deliver(root, dir, msg({ version: '2' }), s, 3000, c), ['me']);
  assert.deepEqual(readLog(dir).map((e) => e.outcome), ['sent', 'skipped', 'sent']);
  assert.equal(render(msg({ item: undefined, link: 'https://example.test/i/1' })), '[high] Checkout test fails (from qa) https://example.test/i/1');
});

test('a failed send is retried with backoff and then given up; a kind that is not built fails at once', () => {
  const { root, dir } = dirs();
  const s = seams(true, 2);
  const c = cfg([{ target: 'me' }, { target: 'team' }]);
  deliver(root, dir, msg(), s, 0, c);
  assert.equal(s.sent.length, 0);
  assert.equal(flush(root, dir, s, 30_000, c).sent, 0);
  assert.equal(flush(root, dir, s, 60_000, c).sent, 0);
  assert.equal(flush(root, dir, s, 60_000 + 5 * 60_000, c).sent, 1);
  const log = readLog(dir);
  assert.deepEqual(log.map((e) => `${e.target}:${e.outcome}`), ['me:retry', 'team:failed', 'me:retry', 'me:sent']);
  assert.match(log[1]!.reason!, /pager targets are not built yet/);
});

test('quiet hours hold a message until they end, and a digest sends what waited as one message', () => {
  const { root, dir } = dirs();
  const night = new Date(2026, 11, 13, 23, 30).getTime();
  assert.equal(quietUntil('22:00-07:00', night), new Date(2026, 11, 14, 7, 0).getTime());
  assert.equal(quietUntil('22:00-07:00', new Date(2026, 11, 13, 12, 0).getTime()), undefined);
  const s = seams();
  deliver(root, dir, msg(), s, night, cfg([{ target: 'me', quiet: '22:00-07:00' }]));
  assert.equal(s.sent.length, 0);
  assert.equal(flush(root, dir, s, night + 60_000, cfg([{ target: 'me' }])).sent, 0);
  flush(root, dir, s, new Date(2026, 11, 14, 7, 1).getTime(), cfg([{ target: 'me' }]));
  assert.equal(s.sent.length, 1);

  const d2 = dirs();
  const s2 = seams();
  const noon = new Date(2026, 11, 13, 12, 10).getTime();
  const c = cfg([{ target: 'ops', digest: 'hourly' }]);
  deliver(d2.root, d2.dir, msg({ key: 'a' }), s2, noon, c);
  deliver(d2.root, d2.dir, msg({ key: 'b', title: 'Second' }), s2, noon + 1000, c);
  flush(d2.root, d2.dir, s2, new Date(2026, 11, 13, 13, 0).getTime(), c);
  assert.equal(s2.sent.length, 1);
  assert.match(s2.sent[0]!.text, /^2 messages from OneCrew OS:\n- \[high\] Checkout test fails.*\n- \[high\] Second/);
});

test('a held message whose Inbox item was answered is dropped, so every surface agrees', () => {
  const { root, dir } = dirs();
  const night = new Date(2026, 11, 13, 23, 0).getTime();
  deliver(root, dir, msg(), seams(), night, cfg([{ target: 'me', quiet: '22:00-07:00' }]));
  const s = seams(false);
  assert.deepEqual(flush(root, dir, s, night + 12 * 3_600_000, cfg([{ target: 'me' }])), { sent: 0, dropped: 1, waiting: 0, closed: 0 });
  assert.match(readLog(dir).at(-1)!.reason!, /Inbox I-0001 was answered or read/);
});

test('the config refuses secrets, addresses and unknown names; the command adds, tests and logs', () => {
  assert.match(checkConfig({ version: 1, targets: [{ name: 'x', kind: 'file', path: 'https://hooks.example/abc' }], rules: [] }).join('\n'), /looks like a secret or an address/);
  assert.match(checkConfig({ version: 1, targets: [{ name: 'x', kind: 'slack', secretEnv: 'xoxb-123' }], rules: [] }).join('\n'), /names an environment variable/);
  assert.match(checkConfig(cfg([{ target: 'nobody' }])).join('\n'), /no target 'nobody'/);
  const { root } = dirs();
  const home = mkdtempSync(join(tmpdir(), 'crew-deliver-home-'));
  const out: string[] = [];
  // The real seams: the file target writes the same line a person would read.
  const run = (a: string[]): number => deliverCommand(a, root, (l) => out.push(l), { home, now: 5000 }) as number;
  assert.equal(run(['target', 'add', 'ops', '--kind', 'file', '--path', '../outside.log']), 1);
  assert.equal(run(['target', 'add', 'ops', '--kind', 'file', '--path', 'ops.log']), 0);
  assert.equal(run(['rule', 'add', '--target', 'ops', '--min-severity', 'medium', '--kind', 'finding', '--quiet', '22:00-07:00']), 0);
  assert.match(out.join('\n'), /rule 1: to ops, medium and above, finding, quiet 22:00-07:00/);
  assert.equal(run(['test', 'ops']), 0);
  assert.match(readFileSync(join(root, 'ops.log'), 'utf8'), /\[info\] Test message from OneCrew OS \(from deliver test\)/);
  out.length = 0;
  assert.equal(run(['log']), 0);
  assert.match(out.join('\n'), /sent\s+ops/);
  assert.throws(() => saveConfig(root, { version: 1, targets: [], rules: [{ target: 'ghost' }] }), /no target 'ghost'/);
});

test('a job or role hands its message over with the workspace scope; without rules nothing is written', () => {
  const { root } = dirs();
  const home = mkdtempSync(join(tmpdir(), 'crew-deliver-home-'));
  assert.deepEqual(send(root, { key: 'job:x:1', source: 'nightly', kind: 'job-failed', severity: 'high', title: 'nightly: failed' }, { home }), []);
  saveConfig(root, { version: 1, targets: [{ name: 'ops', kind: 'file', path: 'ops.log' }], rules: [{ target: 'ops', scope: 'project:workspace', kinds: ['job-failed'] }] });
  assert.deepEqual(send(root, { key: 'job:x:1', source: 'nightly', kind: 'job-failed', severity: 'high', title: 'nightly: failed' }, { home }), ['ops']);
  assert.deepEqual(send(root, { key: 'job:x:2', source: 'nightly', kind: 'job-finished', severity: 'info', title: 'nightly: finished' }, { home }), []);
  assert.match(readFileSync(join(root, 'ops.log'), 'utf8'), /\[high\] nightly: failed \(from nightly\)/);
});

// Issue 279: escalated and decided messages.
test('a rule that lists only finding gets neither escalated nor decided, and a kind that does not exist is refused with the rule named', () => {
  const c = cfg([{ target: 'ops', kinds: ['finding'] }, { target: 'me', kinds: ['escalated', 'decided'] }]);
  assert.deepEqual(route(c, msg({ kind: 'escalated' })).map((r) => r.target), ['me']);
  assert.deepEqual(route(c, msg({ kind: 'decided' })).map((r) => r.target), ['me']);
  assert.deepEqual(route(c, msg()).map((r) => r.target), ['ops']);
  const bad = checkConfig(cfg([{ target: 'ops', kinds: ['finding'] }, { target: 'me', kinds: ['escalate' as never] }])).join('\n');
  assert.match(bad, /rule 2: 'escalate' is not a message kind \(finding, question, briefing, job-failed, job-finished, escalated, decided\)/);
  assert.doesNotMatch(bad, /rule 1/);
});

test('a post waiting for approval cannot be routed: no rule can name it, so it reaches approvers only', () => {
  const problems = checkConfig(cfg([{ target: 'ops', kinds: ['post-approval'] as unknown as Message['kind'][] }]));
  assert.match(JSON.stringify(problems), /post-approval/);
});
