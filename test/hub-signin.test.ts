import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee, resolve, setStatus } from '../src/core/company/people.ts';
import { addRepo, addUnit } from '../src/core/company/scopes.ts';
import { readAudit } from '../src/core/hub/audit.ts';
import { hubCommand, mySessionFile } from '../src/core/hub/cli.ts';
import { writeReport, buildReport } from '../src/core/hub/report.ts';
import { checkSession, createSession, endSessionsOf, RateLimit, sameOrigin, sessionCookie, sessionsFile } from '../src/core/hub/sessions.ts';
import { companyRecord } from '../src/core/company/home.ts';
import { CONFIRM, sessionRule, setSessionRule, STAY } from '../src/core/hub/session-rule.ts';
import { employeeFor, startDeviceFlow, waitForToken, type Http } from '../src/core/hub/signin.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-hubsign-${p}-`));
const TOKEN = ['gho', '_', 'x'.repeat(36)].join('');
const CLIENT = 'Iv1.abc123def456';

function company(): string {
  const root = tmp('company');
  for (const [id, gid, authority] of [['owner', 1, 'company_owner'], ['dev', 3, 'employee'], ['sam', 4, 'employee']] as const) addEmployee(root, { id, githubId: gid, login: id, email: `${id}@acme.test`, department: 'eng', position: 'x', authority });
  addUnit(root, 'department', 'eng', {}); addUnit(root, 'product', 'shop', { parent: 'eng' }); addUnit(root, 'project', 'shop-api', { parent: 'shop', lead: 'dev' });
  addRepo(root, 'shop-api', 'acme/shop-api');
  return root;
}

/** A stand-in for GitHub: a device code, then the token answers in order, then the user with this id. */
function github(answers: Record<string, unknown>[], userId = 3): Http & { calls: { url: string; headers: Record<string, string>; body?: string }[] } {
  const calls: { url: string; headers: Record<string, string>; body?: string }[] = [];
  const queue = [...answers];
  const http = (async (url, init) => {
    calls.push({ url, headers: init.headers, ...(typeof init.body === 'string' ? { body: init.body } : {}) });
    const reply = (status: number, body: unknown) => ({ status, json: async () => body });
    if (url.endsWith('/login/device/code')) return reply(200, { device_code: 'dev-code', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 });
    if (url.endsWith('/login/oauth/access_token')) return reply(200, queue.shift() ?? { error: 'expired_token' });
    if (url === 'https://api.github.com/user') return init.headers.authorization === `Bearer ${TOKEN}` ? reply(200, { id: userId, login: `user${userId}` }) : reply(401, {});
    return reply(404, {});
  }) as Http & { calls: typeof calls };
  http.calls = calls;
  return http;
}

test('the device flow waits as GitHub asks, slows down when told, and stops on a refusal or an expired code', async () => {
  const slept: number[] = [];
  const sleep = async (ms: number): Promise<void> => { slept.push(ms); };
  const gh = github([{ error: 'authorization_pending' }, { error: 'authorization_pending' }, { error: 'slow_down', interval: 10 }, { access_token: TOKEN }]);
  const code = await startDeviceFlow(CLIENT, gh);
  assert.deepEqual({ user: code.userCode, uri: code.verificationUri }, { user: 'ABCD-1234', uri: 'https://github.com/login/device' });
  assert.match(gh.calls[0]!.body!, /client_id=Iv1\.abc123def456&scope=$/, 'no scope is asked for');
  assert.equal(await waitForToken(CLIENT, code, gh, sleep), TOKEN);
  assert.deepEqual(slept, [5000, 5000, 5000, 10000]);
  await assert.rejects(waitForToken(CLIENT, code, github([{ error: 'access_denied' }]), sleep), /declined on GitHub/);
  await assert.rejects(waitForToken(CLIENT, code, github([{ error: 'expired_token' }]), sleep), /expired/);
  await assert.rejects(waitForToken(CLIENT, { ...code, expiresIn: 10 }, github([{ error: 'authorization_pending' }, { error: 'authorization_pending' }, { access_token: TOKEN }]), sleep), /expired/, 'it gives up when the code runs out');
  const bad = (async () => ({ status: 200, json: async () => ({ device_code: 'x', user_code: 'y', verification_uri: 'https://evil.test/login' }) })) as Http;
  assert.equal((await startDeviceFlow(CLIENT, bad)).verificationUri, 'https://github.com/login/device', 'only a github.com address is shown to the person');
});

test('only an active employee, matched by GitHub numeric id, signs in', async () => {
  const root = company();
  assert.equal((await employeeFor(root, TOKEN, github([], 3))).employee.id, 'dev');
  await assert.rejects(employeeFor(root, TOKEN, github([], 99)), /not an active employee/);
  setStatus(root, 'sam', 'offboarding');
  await assert.rejects(employeeFor(root, TOKEN, github([], 4)), /not an active employee/, 'someone being offboarded cannot start a new session');
  await assert.rejects(employeeFor(root, 'wrong', github([], 3)), /did not say who/);
});

test('sessions end after a week without use, after 30 days, and at once when the person is offboarded; only a hash is kept', () => {
  const root = company(); const file = join(tmp('home'), 'hub', 'sessions.json');
  const dev = resolve(root, 3)!;
  const t0 = Date.UTC(2026, 11, 16, 8), { idle: SESSION_IDLE_MS, max: SESSION_MAX_MS } = STAY.week;
  const id = createSession(file, dev, t0);
  assert.equal(readFileSync(file, 'utf8').includes(id), false, 'the id itself is never stored');
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(checkSession(file, root, id, t0 + SESSION_IDLE_MS - 1)?.employee.id, 'dev');
  let t = t0 + SESSION_IDLE_MS - 1;
  while (t + SESSION_IDLE_MS - 1 < t0 + SESSION_MAX_MS) { t += SESSION_IDLE_MS - 1; if (t < t0 + SESSION_MAX_MS) assert.ok(checkSession(file, root, id, t)); }
  assert.equal(checkSession(file, root, id, t0 + SESSION_MAX_MS), undefined, 'thirty days is the most, however active');
  const idle = createSession(file, dev, t0);
  assert.equal(checkSession(file, root, idle, t0 + SESSION_IDLE_MS), undefined);
  const live = createSession(file, dev, t0);
  setStatus(root, 'dev', 'offboarding');
  assert.equal(checkSession(file, root, live, t0 + 1000), undefined, 'offboarding ends the session at once');
  setStatus(root, 'dev', 'active');
  assert.equal(checkSession(file, root, live, t0 + 2000), undefined, 'and it stays ended when the person comes back');
  assert.equal(checkSession(file, root, 'made-up', t0), undefined);
  const owner = resolve(root, 1)!;
  createSession(file, owner, t0); createSession(file, owner, t0);
  assert.equal(endSessionsOf(file, 'owner'), 2);
});

test('the company chooses how long people stay signed in, and a shorter choice counts for who is signed in already', () => {
  const root = company(), file = join(tmp('home'), 'hub', 'sessions.json'), dev = resolve(root, 3)!, t0 = Date.UTC(2026, 11, 16, 8);
  assert.deepEqual([sessionRule(root).stay, sessionRule(root).terminal], ['week', 'day']);
  const id = createSession(file, dev, t0), twoDays = t0 + 2 * STAY.day.idle;
  assert.ok(checkSession(file, root, id, twoDays - 2 * 60_000));
  setSessionRule(root, { stay: 'day' });
  assert.ok(checkSession(file, root, id, twoDays), 'used a moment ago');
  assert.equal(checkSession(file, root, id, twoDays + STAY.day.idle), undefined);
  assert.throws(() => setSessionRule(root, { stay: 'forever' }), /day, week, month/);
  const kept = companyRecord(root, 'hub.json');
  writeFileSync(kept, JSON.stringify({ version: 1, stay: 'forever', terminal: 'toString' }));
  assert.deepEqual([sessionRule(root).idle, sessionRule(root).fresh], [STAY.day.idle, CONFIRM.hour.fresh], 'a value nobody could choose is the strictest one');
});

test('the cookie, the origin check and the sign-in limit', () => {
  assert.match(sessionCookie('abc', STAY.week.max), /^__Host-onecrew-hub=abc; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
  assert.equal(sameOrigin({ origin: 'https://hub.acme.test' }, 'https://hub.acme.test'), true);
  assert.equal(sameOrigin({ origin: 'https://evil.test' }, 'https://hub.acme.test'), false);
  assert.equal(sameOrigin({ referer: 'https://hub.acme.test/inbox' }, 'https://hub.acme.test'), true);
  assert.equal(sameOrigin({}, 'https://hub.acme.test'), false, 'a write with neither header is refused');
  const rl = new RateLimit(5, 60_000);
  for (let i = 0; i < 5; i++) assert.equal(rl.allow('10.0.0.9', i), true);
  assert.equal(rl.allow('10.0.0.9', 10), false);
  assert.equal(rl.allow('10.0.0.8', 10), true, 'per address');
  assert.equal(rl.allow('10.0.0.9', 60_001), true, 'the window slides');
});

test('signing in at the hub, viewing as yourself, ending sessions, and the audit trail', async () => {
  const root = company(); const home = tmp('home'); const said: string[] = [];
  const say = (t: string): void => { said.push(t); };
  assert.equal(await hubCommand(['signin'], root, say, home), 1);
  assert.match(said.pop()!, /No sign-in app yet/);
  assert.equal(await hubCommand(['client-id', CLIENT], root, say, home), 1, 'changing the sign-in app needs a registered person');
  assert.equal(await hubCommand(['client-id', CLIENT, '--as', 'owner'], root, say, home), 0);

  const folder = tmp('reports');
  writeReport(folder, buildReport({ reporter: 'ana', workspace: 'shop-api', repo: 'acme/shop-api', projects: [], runs: [] }));
  assert.equal(await hubCommand(['view', folder, '--as', 'owner'], root, say, home), 1);
  assert.match(said.pop()!, /signs people in with GitHub; run onecrew hub signin/, '--as is not enough once sign-in is set up');

  const sleep = async (): Promise<void> => undefined;
  assert.equal(await hubCommand(['signin'], root, say, home, { http: github([{ error: 'authorization_pending' }, { access_token: TOKEN }], 3), sleep }), 0);
  assert.match(said.join('\n'), /Open https:\/\/github\.com\/login\/device and type ABCD-1234[\s\S]*Signed in to the hub as dev \(GitHub user3\)/);
  if (process.platform !== 'win32') assert.equal(statSync(mySessionFile(home)).mode & 0o777, 0o600);
  for (const f of [mySessionFile(home), sessionsFile(home), join(home, 'hub', 'audit.jsonl')]) assert.equal(readFileSync(f, 'utf8').includes(TOKEN), false, `${f} must not hold the GitHub token`);

  said.length = 0;
  assert.equal(await hubCommand(['view', folder, '--as', 'owner'], root, say, home), 0);
  assert.match(said[0]!, /^dev sees project:shop-api/, 'the signed-in person, not the --as claim');
  assert.equal(await hubCommand(['sessions', '--end', 'owner'], root, say, home), 1);
  assert.match(said.pop()!, /takes a company owner/);

  assert.equal(await hubCommand(['signout'], root, say, home), 0);
  assert.equal(await hubCommand(['signin'], root, say, home, { http: github([{ access_token: TOKEN }], 1), sleep }), 0);
  assert.equal(await hubCommand(['sessions', '--end', 'dev'], root, say, home), 0);
  assert.match(said.pop()!, /Ended 0 session\(s\) of dev/, 'dev signed out already');
  assert.equal(await hubCommand(['signin'], root, say, home, { http: github([{ error: 'access_denied' }], 1), sleep }), 1);

  const trail = readAudit(join(home, 'hub', 'audit.jsonl')).map((e) => `${e.who} ${e.what} ${e.outcome}`);
  assert.deepEqual(trail, ['owner hub setting ok', 'owner hub view refused', 'dev sign-in ok', 'dev hub view ok', 'dev end sessions refused', 'owner sign-in ok', 'owner end sessions ok', 'unknown sign-in refused']);
});

test('GitHub not answering for a moment ends neither the wait for an approval nor the sign-in after it', async () => {
  const flaky = (steps: (object | number | 'lost')[]): Http => async () => {
    const x = steps.shift()!;
    if (x === 'lost') throw new TypeError('fetch failed');
    return typeof x === 'number' ? { status: x, json: async () => { throw new SyntaxError('Unexpected token <'); } } : { status: 200, json: async () => x };
  };
  const waits: number[] = [], code = { deviceCode: 'd', userCode: 'u', verificationUri: 'https://github.com/login/device', interval: 5, expiresIn: 900 };
  assert.equal(await waitForToken(CLIENT, code, flaky(['lost', 502, { error: 'authorization_pending' }, { access_token: 'gho_x' }]), async (ms) => { waits.push(ms / 1000); }), 'gho_x');
  assert.deepEqual(waits, [5, 10, 15, 15]);
  await assert.rejects(startDeviceFlow(CLIENT, flaky([502])), /GitHub did not answer; check the connection/);
  await assert.rejects(employeeFor('/nowhere', 't', flaky(['lost', 'lost'])), /GitHub did not answer; sign in again/);
});
