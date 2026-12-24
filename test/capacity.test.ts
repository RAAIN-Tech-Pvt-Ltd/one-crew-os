import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { envFor, missingKey, validateAccount } from '../src/core/capacity/accounts.ts';
import type { Account } from '../src/core/capacity/accounts.ts';
import { buildPacket, decideContinuation, SecretInHandoff } from '../src/core/capacity/continuation.ts';
import type { Interrupted, WorkFacts } from '../src/core/capacity/continuation.ts';
import { classifyFailure, parseResetTime } from '../src/core/capacity/failure.ts';
import { pickAccount, planWarmups } from '../src/core/capacity/planner.ts';
import type { AccountCapacity } from '../src/core/capacity/planner.ts';
import { bestAnchorMinute, deriveWindow, parseStatuslineRateLimits, readWindow, SESSION_WINDOW_MS } from '../src/core/capacity/window.ts';

const H = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);

const acct = (id: string, over: Partial<Account> = {}): Account => ({
  id, provider: 'claude', label: id, auth: 'cli-login', configDir: `/home/u/.${id}`, priority: 5, enabled: true, ...over,
});
const cap = (id: string, session?: { used: number; resetsInH: number }, weekly?: { used: number; resetsInH: number }, over: Partial<Account> = {}): AccountCapacity => ({
  account: acct(id, over),
  session: session && { kind: 'session', source: 'provider', usedPercent: session.used, resetsAt: NOW + session.resetsInH * H },
  weekly: weekly && { kind: 'weekly', source: 'provider', usedPercent: weekly.used, resetsAt: NOW + weekly.resetsInH * H },
});

test('status line rate limits become provider windows in milliseconds', () => {
  const windows = parseStatuslineRateLimits({
    rate_limits: { five_hour: { used_percentage: 42.5, resets_at: 1_800_000_000 }, seven_day: { used_percentage: 120, resets_at: 1_800_500_000 } },
  });
  assert.equal(windows.length, 2);
  assert.deepEqual(windows[0], { kind: 'session', source: 'provider', usedPercent: 42.5, resetsAt: 1_800_000_000_000 });
  assert.equal(windows[1]?.usedPercent, 100, 'clamped');
  assert.deepEqual(parseStatuslineRateLimits({}), [], 'absent means unknown, not unused');
  assert.deepEqual(parseStatuslineRateLimits(null), []);
});

test('a window whose reset passed reads as unstarted, and 100 percent reads as exhausted', () => {
  assert.equal(readWindow(undefined, NOW).phase, 'unstarted');
  assert.equal(readWindow({ kind: 'session', source: 'provider', resetsAt: NOW - 1 }, NOW).phase, 'unstarted');
  assert.equal(readWindow({ kind: 'session', source: 'provider', usedPercent: 100, resetsAt: NOW + H }, NOW).phase, 'exhausted');
  assert.equal(readWindow({ kind: 'session', source: 'provider', usedPercent: 10, resetsAt: NOW + H }, NOW).msToReset, H);
});

test('a derived window opens at the first activity after the last one ended and is marked estimated', () => {
  const w = deriveWindow([NOW - 7 * H, NOW - 6.5 * H, NOW - 2 * H, NOW - 1 * H], NOW);
  assert.equal(w?.source, 'estimated');
  assert.equal(w?.startedAt, NOW - 2 * H);
  assert.equal(w?.resetsAt, NOW - 2 * H + SESSION_WINDOW_MS);
  assert.equal(deriveWindow([NOW - 9 * H], NOW), undefined, 'the only window already ended');
  assert.equal(deriveWindow([], NOW), undefined);
});

test('the best anchor puts the most resets inside the working day', () => {
  const nine = 9 * 60;
  const six = 18 * 60;
  const naive = bestAnchorMinute(nine, nine); // zero-length day: nothing to gain
  assert.deepEqual(naive.resets, []);
  const day = bestAnchorMinute(nine, six);
  assert.ok(day.start <= nine && day.start >= nine - 300);
  assert.ok(day.resets.length >= 2, `got ${day.resets.length}`);
  for (const r of day.resets) assert.ok(r >= nine && r < six);
});

test('the account whose window expires first is spent first', () => {
  const pick = pickAccount([cap('a', { used: 10, resetsInH: 4 }), cap('b', { used: 10, resetsInH: 1 })], NOW);
  assert.equal(pick.action, 'run');
  assert.equal(pick.action === 'run' && pick.accountId, 'b');
});

test('an open window is used before starting a new one on another account', () => {
  const pick = pickAccount([cap('fresh'), cap('open', { used: 30, resetsInH: 3 })], NOW);
  assert.equal(pick.action === 'run' && pick.accountId, 'open');
});

test('exhausted and reserve-breaking accounts are skipped; with none left the answer is the earliest reset', () => {
  const accounts = [cap('a', { used: 100, resetsInH: 2 }), cap('b', { used: 97, resetsInH: 1 })];
  const pick = pickAccount(accounts, NOW);
  assert.equal(pick.action, 'wait');
  assert.equal(pick.action === 'wait' && pick.accountId, 'b');
  assert.equal(pick.action === 'wait' && pick.until, NOW + H);
});

test('a configured reserve makes an over-reserve account a wait, not none', () => {
  const accounts = [cap('a', { used: 60, resetsInH: 2 })];
  assert.equal(pickAccount(accounts, NOW).action, 'run', 'the default reserve of 95 leaves room');
  const pick = pickAccount(accounts, NOW, { reservePercent: 50 });
  assert.equal(pick.action, 'wait', 'past the configured reserve the account is not usable');
  assert.equal(pick.action === 'wait' && pick.accountId, 'a');
  assert.equal(pick.action === 'wait' && pick.until, NOW + 2 * H, 'its reset is named, not "no known reset time"');
});

test('a weekly limit beats a session reset when choosing when to wait', () => {
  const pick = pickAccount([cap('a', { used: 100, resetsInH: 1 }, { used: 100, resetsInH: 30 })], NOW);
  assert.equal(pick.action === 'wait' && pick.until, NOW + 30 * H);
});

test('disabled, excluded, wrong-provider and model-mismatched accounts are never picked', () => {
  const accounts = [
    cap('off', undefined, undefined, { enabled: false }),
    cap('gem', undefined, undefined, { provider: 'gemini', configDir: undefined }),
    cap('opus-less', undefined, undefined, { models: ['sonnet'] }),
  ];
  assert.equal(pickAccount(accounts, NOW, { providers: ['claude'], model: 'opus' }).action, 'none');
  assert.equal(pickAccount([cap('x')], NOW, { exclude: ['x'] }).action, 'none');
});

test('warm-up is refused unless enabled and the terms are acknowledged', () => {
  const base = { workStartMin: 540, workEndMin: 1080 };
  assert.equal(planWarmups([acct('a')], { ...base, enabled: false, termsAcknowledged: true }).warmups.length, 0);
  assert.match(planWarmups([acct('a')], { ...base, enabled: true, termsAcknowledged: false }).blocked ?? '', /terms/);
  const ok = planWarmups([acct('a'), acct('b', { enabled: false })], { ...base, enabled: true, termsAcknowledged: true });
  assert.equal(ok.warmups.length, 1);
  assert.ok((ok.warmups[0]?.atMin ?? 9999) <= 540);
});

test('account validation rejects secrets and unknown config-dir support, and env selects the login', () => {
  assert.deepEqual(validateAccount(acct('good')), []);
  assert.ok(validateAccount(acct('k', { auth: 'api-key', configDir: undefined, secretRef: 'sk-abcdefghijklmnopqrstuvwxyz' })).some((p) => /secret/.test(p)));
  assert.ok(validateAccount(acct('g', { provider: 'other' })).some((p) => /configuration-directory/.test(p)));
  assert.ok(validateAccount(acct('Bad Id')).some((p) => /id must/.test(p)));
  assert.deepEqual(envFor(acct('a'), { PATH: '/bin' }), { PATH: '/bin', CLAUDE_CONFIG_DIR: '/home/u/.a' });
  assert.deepEqual(envFor(acct('c', { provider: 'codex', configDir: '/c' }), {}), { CODEX_HOME: '/c' });
});

test('an opencode sign-in folder carries its state folder with the platform separator', () => {
  const env = envFor(acct('o', { provider: 'opencode', configDir: '/home/u/.opencode-work' }), {});
  assert.deepEqual(env, { XDG_DATA_HOME: '/home/u/.opencode-work', XDG_STATE_HOME: join('/home/u/.opencode-work', 'state') });
  if (process.platform === 'win32') assert.ok(env.XDG_STATE_HOME!.includes('\\') && !env.XDG_STATE_HOME!.includes('/'), 'a Windows path, not a forward-slash join');
});

test('a key account hands its key to the provider, and a sign-in folder is never billed to a stray key', () => {
  const base = { ANTHROPIC_API_KEY: 'stray', ANTHROPIC_AUTH_TOKEN: 'stray-too', WORK_KEY: 'the-work-key', PATH: '/bin' };
  const keyed = acct('k', { auth: 'api-key', configDir: undefined, secretRef: 'WORK_KEY' });
  assert.deepEqual(envFor(keyed, base), { ANTHROPIC_API_KEY: 'the-work-key', WORK_KEY: 'the-work-key', PATH: '/bin' });
  assert.deepEqual(envFor(acct('a'), base), { WORK_KEY: 'the-work-key', PATH: '/bin', CLAUDE_CONFIG_DIR: '/home/u/.a' });
  assert.equal(missingKey(keyed, base), null);
  assert.match(missingKey(keyed, {}) ?? '', /WORK_KEY, which is not set/);
});

test('failure text is classified, and an absolute reset time is read when given', () => {
  assert.equal(classifyFailure('Claude usage limit reached. Your limit will reset at 3pm', NOW).kind, 'session-limit');
  assert.equal(classifyFailure('You have hit the weekly limit', NOW).kind, 'weekly-limit');
  assert.equal(classifyFailure('429 Too Many Requests', NOW).kind, 'rate-limit');
  assert.equal(classifyFailure('API error 529 overloaded', NOW).switchHelps, false);
  assert.equal(classifyFailure('Not logged in. Please run /login', NOW).switchHelps, true);
  assert.equal(classifyFailure('something strange', NOW).kind, 'unknown');
  assert.equal(parseResetTime('resets 2026-11-27T20:00:00Z', NOW), Date.UTC(2026, 10, 27, 20));
  const t = parseResetTime('limit resets at 3pm', NOW);
  assert.ok(t !== undefined && t > NOW && new Date(t).getHours() === 15);
  assert.equal(parseResetTime('no time here', NOW), undefined);
});

const facts = (over: Partial<WorkFacts> = {}): WorkFacts => ({
  itemId: 'P2-SES-04', title: 'Agent handoff', goal: 'Add the handoff packet.', branch: 'onecrew/p2-ses-04', worktree: '/w/p2-ses-04',
  changedFiles: ['src/a.ts'], checks: [{ command: 'npm test', exitCode: 1, at: NOW }], notes: ['left off at the parser'], openQuestions: [], ...over,
});
const stopped = (over: Partial<Interrupted> = {}): Interrupted => ({
  accountId: 'a', provider: 'claude', providerSessionId: 'sess-1', canResume: true,
  failure: { kind: 'session-limit', switchHelps: true }, ...over,
});

test('the packet carries measured facts, labels earlier text untrusted, and caps its size', () => {
  const p = buildPacket(facts({ notes: ['x'.repeat(30_000)] }), stopped(), NOW);
  assert.match(p, /Worktree: \/w\/p2-ses-04/);
  assert.match(p, /`npm test` exited 1/);
  assert.match(p, /UNTRUSTED/);
  assert.ok(p.length < 12_100);
});

test('a secret anywhere in the inputs stops the handoff', () => {
  assert.throws(() => buildPacket(facts({ notes: ['token: abcdef123456789'] }), stopped(), NOW), SecretInHandoff);
  assert.throws(() => buildPacket(facts({ goal: 'use sk-abcdefghijklmnopqrstuvwxyz' }), stopped(), NOW), SecretInHandoff);
});

test('after a limit the work continues on another account with the packet, in the same worktree', () => {
  const d = decideContinuation(facts(), stopped(), [cap('a', { used: 100, resetsInH: 3 }), cap('b', { used: 5, resetsInH: 4 })], NOW);
  assert.equal(d.action, 'start-new');
  assert.equal(d.action === 'start-new' && d.accountId, 'b');
  assert.equal(d.action === 'start-new' && d.sameProvider, true);
});

test('the same session is resumed when its own account has room again', () => {
  const d = decideContinuation(facts(), stopped(), [cap('a', { used: 5, resetsInH: 4 }), cap('b', { used: 5, resetsInH: 1 })], NOW);
  assert.equal(d.action, 'resume-same');
  assert.equal(d.action === 'resume-same' && d.providerSessionId, 'sess-1');
});

test('with every account at its limit the answer is to wait, with the time', () => {
  const d = decideContinuation(facts(), stopped(), [cap('a', { used: 100, resetsInH: 3 }), cap('b', { used: 100, resetsInH: 2 })], NOW);
  assert.equal(d.action, 'wait');
  assert.equal(d.action === 'wait' && d.until, NOW + 2 * H);
});

test('an unknown failure stops for a person instead of retrying', () => {
  const d = decideContinuation(facts(), stopped({ failure: { kind: 'unknown', switchHelps: false } }), [cap('b')], NOW);
  assert.equal(d.action, 'stop');
});

test('a different provider can take over when it is the only one with room', () => {
  const d = decideContinuation(
    facts(), stopped(),
    [cap('a', { used: 100, resetsInH: 3 }), cap('c', undefined, undefined, { provider: 'codex', configDir: '/c' })], NOW,
  );
  assert.equal(d.action === 'start-new' && d.sameProvider, false);
});

test('with only one account, a limit means waiting for its reset, not giving up', () => {
  const until = NOW + 3 * H;
  const only = [cap('a', { used: 100, resetsInH: 3 })];
  const next = decideContinuation(facts(), stopped(), only, NOW);
  assert.deepEqual([next.action, next.action === 'wait' && next.until], ['wait', until]);
});
