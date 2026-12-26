import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto';
import { test } from 'node:test';
import { addEmployee, setStatus } from '../src/core/company/people.ts';
import { addRepo, addUnit, setCurrentScope } from '../src/core/company/scopes.ts';
import { wideFor } from '../src/core/hub/wide.ts';
import { readAudit, auditFile, phoneAuditFile, verifyAudit } from '../src/core/hub/audit.ts';
import { pairCode, pairedPhones, pendingChanges, pendingDecisions, settleChangeOnHub, remoteSession, remoteSignin, revokePhone, sendInbox, sendReport, setHubAddress, settleOnHub } from '../src/core/hub/client.ts';
import { buildInboxSummary, sanitizeInbox, type InboxSummary } from '../src/core/hub/inbox.ts';
import { readSchedule } from '../src/core/schedule/run.ts';
import { readSettings } from '../src/core/roles/pack.ts';
import { applyChanges } from '../src/core/hub/changes.ts';
import { switchRole } from '../src/core/roles/service.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';
import { answerItem, inboxEntries } from '../src/core/roles/service.ts';
import { parsePack } from '../src/core/roles/pack.ts';
import { recordRun, RoleStore } from '../src/core/roles/store.ts';
import { hubCommand } from '../src/core/hub/cli.ts';
import { addItem, blockItem, dropItem, noteItem, startItem } from '../src/core/work/ops.ts';
import { storeFor } from '../src/core/work/brief.ts';
import { workspacePaths } from '../src/core/paths.ts';
import { buildReport, type HubReport } from '../src/core/hub/report.ts';
import { createHubHandler, listenerProblems, MANIFEST, PHONE_COOKIE, PUSH_CSP, PUSH_JS, reloadCertificate, serveHub, SW_JS } from '../src/core/hub/server.ts';
import { checkSubscription, encryptFor, MAX_SOURCE, MAX_TITLE, pushFile, pushKeys, pushKeysFile, pushPayload, subscribe, subscriptionsOf } from '../src/core/hub/push.ts';
import { serviceUnit } from '../src/core/hub/service.ts';
import { connect as tlsConnect } from 'node:tls';
import { COOKIE_NAME } from '../src/core/hub/sessions.ts';
import { setClientId, type Http } from '../src/core/hub/signin.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-hubsrv-${p}-`));
const TOKEN = ['gho', '_', 'y'.repeat(36)].join('');
const CLIENT = 'Iv1.abc123def456';

function company(): string {
  const root = tmp('company');
  for (const [id, gid, authority] of [['owner', 1, 'company_owner'], ['dev', 3, 'employee'], ['sam', 4, 'employee']] as const) addEmployee(root, { id, githubId: gid, login: id, email: `${id}@acme.test`, department: 'eng', position: 'x', authority });
  addUnit(root, 'department', 'eng', {}); addUnit(root, 'product', 'shop', { parent: 'eng' });
  addUnit(root, 'project', 'shop-api', { parent: 'shop', lead: 'dev' }); addUnit(root, 'project', 'payroll', { parent: 'shop', lead: 'sam' });
  addRepo(root, 'shop-api', 'acme/shop-api'); addRepo(root, 'payroll', 'acme/payroll');
  setClientId(root, CLIENT, 'owner');
  return root;
}

/** GitHub stand-in: each sign-in answers pending once, then a token for whoever `who()` names. */
function github(who: () => number): Http & { tokenCalls: number; pushes: { url: string; headers: Record<string, string>; body: Buffer }[]; pushStatus: number } {
  let pending = true;
  const http = (async (url, init) => {
    const reply = (status: number, body: unknown) => ({ status, json: async () => body });
    // A phone maker's push service: each notification is kept, answered with pushStatus.
    if (url.startsWith('https://fcm.googleapis.com/')) { http.pushes.push({ url, headers: init.headers, body: Buffer.from(init.body as Uint8Array) }); return reply(http.pushStatus, {}); }
    if (url.endsWith('/login/device/code')) { pending = true; return reply(200, { device_code: 'dc', user_code: 'WXYZ-9876', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 }); }
    if (url.endsWith('/login/oauth/access_token')) { http.tokenCalls++; if (pending) { pending = false; return reply(200, { error: 'authorization_pending' }); } return reply(200, { access_token: TOKEN }); }
    if (url === 'https://api.github.com/user') return init.headers.authorization === `Bearer ${TOKEN}` ? reply(200, { id: who(), login: `u${who()}` }) : reply(401, {});
    return reply(404, {});
  }) as Http & { tokenCalls: number; pushes: { url: string; headers: Record<string, string>; body: Buffer }[]; pushStatus: number };
  http.tokenCalls = 0; http.pushes = []; http.pushStatus = 201;
  return http;
}

const report = (repo: string, extra: Partial<Parameters<typeof buildReport>[0]> = {}): HubReport => buildReport({ reporter: 'laptop', workspace: repo.split('/')[1]!, repo, now: Date.UTC(2026, 11, 16), projects: [{ name: 'api', kind: 'scripts' }], runs: [], ...extra });

async function hub(): Promise<{ root: string; home: string; folder: string; origin: string; server: Server; clock: { t: number }; who: { id: number }; gh: ReturnType<typeof github> }> {
  const root = company(); const home = tmp('home'); const folder = tmp('reports');
  const clock = { t: Date.UTC(2026, 11, 16, 9) };
  const who = { id: 3 };
  const gh = github(() => who.id);
  let handler: ReturnType<typeof createHubHandler> | undefined;
  const server = createServer((req, res) => void handler!(req, res));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  handler = createHubHandler({ root, folder, home, origin, http: gh, now: () => clock.t });
  return { root, home, folder, origin, server, clock, who, gh };
}

const cookieOf = (res: Response, name: string): string | undefined => res.headers.getSetCookie().map((c) => c.split(';')[0]!).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);

test('the listener refuses to start without TLS files outside the repository, a private key, an owner and a sign-in app; with them it serves TLS only', async (t) => {
  const root = company(); const certs = tmp('certs');
  const cert = join(certs, 'cert.pem'); const key = join(certs, 'key.pem');
  const ok = { root, host: '127.0.0.1', port: 0, cert, key, origin: 'https://hub.acme.test' };
  assert.match(listenerProblems({ ...ok, origin: 'http://hub.acme.test' }).join(' '), /https address/);
  assert.match(listenerProblems({ ...ok, cert: '' }).join(' '), /--cert is needed/);
  const gen = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { encoding: 'utf8' });
  if (gen.status !== 0) { t.skip('openssl is not available'); return; }
  chmodSync(key, 0o644);
  if (process.platform !== 'win32') assert.match(listenerProblems(ok).join(' '), /can be read by others/);
  chmodSync(key, 0o600);
  assert.deepEqual(listenerProblems(ok), []);
  assert.match(listenerProblems({ ...ok, key: join(root, 'key.pem'), cert: join(root, 'cert.pem') }).join(' '), /does not exist/);
  const inRepo = { ...ok, cert: join(root, '.onecrew', 'company', 'hub.json') };
  assert.match(listenerProblems(inRepo).join(' '), /inside the company's repository/);
  const lonely = tmp('nobody');
  addEmployee(lonely, { id: 'dev', githubId: 3, login: 'dev', email: 'dev@acme.test', department: 'eng', position: 'x', authority: 'employee' });
  const p = listenerProblems({ ...ok, root: lonely });
  assert.match(p.join(' '), /no active company owner/);
  assert.match(p.join(' '), /no GitHub sign-in app/);
  const lines: string[] = [];
  assert.equal(await hubCommand(['serve', tmp('r'), '--origin', 'http://x.test'], lonely, (l) => lines.push(l), tmp('h')), 1);
  assert.match(lines.join('\n'), /Refused to start the hub/);

  const server = await serveHub({ ...ok, folder: tmp('reports'), home: tmp('home'), origin: 'https://127.0.0.1' });
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  const tls = await new Promise<{ status: number; headers: Record<string, unknown> }>((done, fail) => {
    const r = httpsRequest({ host: '127.0.0.1', port, path: '/', ca: readFileSync(cert), headers: { host: '127.0.0.1' } }, (res) => { res.resume(); done({ status: res.statusCode!, headers: res.headers }); });
    r.on('error', fail); r.end();
  });
  assert.equal(tls.status, 200);
  assert.match(String(tls.headers['strict-transport-security']), /max-age=31536000/);
  assert.match(String(tls.headers['content-security-policy']), /frame-ancestors 'none'/);
  const plain = await new Promise<string>((done) => {
    const r = httpRequest({ host: '127.0.0.1', port, path: '/' }, (res) => { res.resume(); done(`answered ${res.statusCode}`); });
    r.on('error', () => done('refused')); r.setTimeout(3000, () => { r.destroy(); done('refused'); }); r.end();
  });
  assert.notEqual(plain, 'answered 200', 'plain HTTP never gets the hub');
});

test('a browser signs in with GitHub through a cookie; posts from another site, a wrong host and a terminal path are refused', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  const go = (path: string, init: RequestInit = {}) => fetch(`${h.origin}${path}`, { redirect: 'manual', ...init });
  const first = await go('/');
  assert.match(await first.text(), /Sign in with GitHub/);

  const cross = await go('/signin', { method: 'POST', headers: { origin: 'https://evil.test' } });
  assert.equal(cross.status, 403, 'a form from another site is refused');
  const start = await go('/signin', { method: 'POST', headers: { origin: h.origin } });
  assert.match(await start.text(), /WXYZ-9876/);
  const flow = cookieOf(start, '__Host-onecrew-hub-flow')!;
  assert.ok(flow);
  const poll = (cookie = flow) => go('/signin/poll', { method: 'POST', headers: { origin: h.origin, cookie: `__Host-onecrew-hub-flow=${cookie}` } });
  assert.match(await (await poll()).text(), /Not approved yet/);
  assert.equal(h.gh.tokenCalls, 0, 'GitHub is not asked before the interval it set');
  h.clock.t += 5000;
  assert.match(await (await poll()).text(), /Not approved yet/);
  assert.equal(h.gh.tokenCalls, 1);
  h.clock.t += 5000;
  const done = await poll();
  assert.equal(done.status, 303);
  const set = done.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE_NAME}=`))!;
  for (const part of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(set.includes(part), `the session cookie has ${part}`);
  const session = cookieOf(done, COOKIE_NAME)!;
  assert.equal((await poll()).status, 403, 'a finished sign-in cannot be used twice');

  writeReportVia(h.folder, report('acme/shop-api')); writeReportVia(h.folder, report('acme/payroll'));
  const view = await (await go('/', { headers: { cookie: `${COOKIE_NAME}=${session}` } })).text();
  assert.match(view, /Signed in as dev/);
  assert.match(view, /acme\/shop-api/);
  assert.doesNotMatch(view, /acme\/payroll/, 'another project shows only in the totals');
  assert.match(view, /Elsewhere in the company: 1 workspace/);

  for (const path of ['/terminal', '/ws', '/files', '/run']) assert.equal((await go(path, { headers: { cookie: `${COOKIE_NAME}=${session}` } })).status, 404, `${path} does not exist on the hub`);
  assert.equal((await go('/api/view', { headers: { cookie: `${COOKIE_NAME}=${session}` } })).status, 401, 'the API takes no cookie');
  assert.equal((await go('/audit', { headers: { cookie: `${COOKIE_NAME}=${session}` } })).status, 403, 'an employee does not read the audit trail');
  const wrongHost = await new Promise<number>((ok) => { const u = new URL(h.origin); const r = httpRequest({ host: u.hostname, port: u.port, path: '/', headers: { host: 'evil.test' } }, (res) => { res.resume(); ok(res.statusCode!); }); r.end(); });
  assert.equal(wrongHost, 421, 'a request for another host name is refused');

  const out = await go('/signout', { method: 'POST', headers: { origin: h.origin, cookie: `${COOKIE_NAME}=${session}` } });
  assert.equal(out.status, 303);
  assert.match(await (await go('/', { headers: { cookie: `${COOKIE_NAME}=${session}` } })).text(), /Sign in with GitHub/, 'the session ended');
  const audit = readAudit(auditFile(h.home)).map((e) => `${e.who} ${e.what} ${e.outcome}`);
  for (const line of ['unknown cross-site post refused', 'dev sign-in ok', 'dev hub view ok', 'dev audit read refused', 'dev sign-out ok']) assert.ok(audit.includes(line), `audited: ${line}`);
  assert.equal(verifyAudit(auditFile(h.home)).ok, true);
});

test('an auditor signs in and reads the audit trail; an employee is refused it', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  addEmployee(h.root, { id: 'ava', githubId: 5, login: 'ava', email: 'ava@acme.test', department: 'eng', position: 'Internal auditor', authority: 'auditor' });
  h.who.id = 5;
  const go = (path: string, init: RequestInit = {}) => fetch(`${h.origin}${path}`, { redirect: 'manual', ...init });
  const start = await go('/signin', { method: 'POST', headers: { origin: h.origin } });
  const flow = cookieOf(start, '__Host-onecrew-hub-flow')!;
  const poll = () => go('/signin/poll', { method: 'POST', headers: { origin: h.origin, cookie: `__Host-onecrew-hub-flow=${flow}` } });
  await (await poll()).text(); h.clock.t += 5000; await (await poll()).text(); h.clock.t += 5000;
  const session = cookieOf(await poll(), COOKIE_NAME)!;
  assert.ok(session);
  const cookie = { headers: { cookie: `${COOKIE_NAME}=${session}` } };
  assert.match(await (await go('/', cookie)).text(), /Signed in as ava[\s\S]*<a href="\/audit">Audit trail<\/a>/);
  const trail = await go('/audit', cookie);
  assert.equal(trail.status, 200);
  assert.match(await trail.text(), /Audit trail[\s\S]*Whole: \d+ entries[\s\S]*ava/);
  const audit = readAudit(auditFile(h.home)).map((e) => `${e.who} ${e.what} ${e.outcome}`);
  assert.ok(audit.includes('ava audit read ok'));
});

const writeReportVia = (folder: string, r: HubReport): void => writeFileSync(join(folder, `x-${r.workspace}.onecrew-hub.json`), JSON.stringify(r));

/** The client calls https://hub.test; this sends those calls to the test listener. */
const toLocal = (origin: string): Http => (url, init) => fetch(url.replace('https://hub.test', origin), { method: init.method, headers: init.headers, ...(init.body ? { body: init.body } : {}) });

test('a reporting machine signs in through the hub and sends reports only for its own scopes; offboarding ends it', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  const client = tmp('client');
  const lines: string[] = [];
  const http = toLocal(h.origin);
  const advance = async (): Promise<void> => { h.clock.t += 6000; };
  await assert.rejects(sendReport('https://hub.test', report('acme/shop-api'), client, http), /sign in to https:\/\/hub.test first/);
  await assert.rejects(sendReport('http://hub.test', report('acme/shop-api'), client, http), /https only/);
  assert.equal(await remoteSignin('https://hub.test', client, (l) => lines.push(l), http, advance), 'dev');
  assert.match(lines[0]!, /WXYZ-9876/);
  const kept = join(client, 'hub', 'remote', readdirSync(join(client, 'hub', 'remote'))[0]!);
  if (process.platform !== 'win32') assert.equal(statSync(kept).mode & 0o777, 0o600, 'the hub session is readable by this account alone');

  const sent = await sendReport('https://hub.test', report('acme/shop-api'), client, http);
  assert.deepEqual(sent, { filed: 'dev-laptop', scope: 'project:shop-api' });
  assert.ok(existsSync(join(h.folder, 'dev-laptop--shop-api.onecrew-hub.json')), 'filed under the person who sent it');
  await assert.rejects(sendReport('https://hub.test', report('acme/payroll'), client, http), /outside your scopes/);
  await assert.rejects(sendReport('https://hub.test', { ...report('acme/shop-api'), workspace: '../etc' }, client, http), /not read/);

  const session = remoteSession(client, 'https://hub.test')!;
  const api = await (await fetch(`${h.origin}/api/view`, { headers: { authorization: `Bearer ${session}` } })).json() as { who: string; records: unknown[] };
  assert.equal(api.who, 'dev'); assert.equal(api.records.length, 1);
  assert.equal((await fetch(`${h.origin}/`, { headers: { authorization: `Bearer ${session}` } }).then((r) => r.text())).includes('Sign in with GitHub'), true, 'pages take no bearer token');

  setStatus(h.root, 'dev', 'offboarding');
  await assert.rejects(sendReport('https://hub.test', report('acme/shop-api'), client, http), /session on https:\/\/hub.test ended/);
  assert.equal(remoteSession(client, 'https://hub.test'), undefined, 'the dead session is dropped');

  h.who.id = 99;
  await assert.rejects(remoteSignin('https://hub.test', client, () => undefined, http, advance), /not an active employee/);
  const audit = readAudit(auditFile(h.home)).map((e) => `${e.who} ${e.what} ${e.outcome}`);
  for (const line of ['dev hub report ok', 'dev hub report refused', 'unknown sign-in refused']) assert.ok(audit.includes(line), `audited: ${line}`);
});

test('sign-in attempts are limited per address', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) codes.push((await fetch(`${h.origin}/api/signin`, { method: 'POST' })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
});

const makeCert = (dir: string, name: string): { cert: string; key: string } | undefined => {
  const cert = join(dir, `${name}.pem`); const key = join(dir, `${name}.key`);
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', `/CN=${name}`, '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { encoding: 'utf8' });
  if (r.status !== 0) return undefined;
  chmodSync(key, 0o600);
  return { cert, key };
};
const peerName = (port: number): Promise<string> => new Promise((ok, fail) => { const s = tlsConnect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => { ok(String(s.getPeerCertificate().subject.CN)); s.end(); }); s.on('error', fail); });

test('a renewed certificate loads into the running hub, after the same checks; a loose key is refused and the old one stays', async (t) => {
  const root = company(); const dir = tmp('certs');
  const a = makeCert(dir, 'first'); const b = makeCert(dir, 'renewed');
  if (!a || !b) { t.skip('openssl is not available'); return; }
  const o = { root, host: '127.0.0.1', port: 0, origin: 'https://127.0.0.1', ...a };
  const server = await serveHub({ ...o, folder: tmp('reports'), home: tmp('home') });
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  assert.equal(await peerName(port), 'first');
  chmodSync(b.key, 0o644);
  if (process.platform !== 'win32') { assert.match(reloadCertificate(server, { ...o, ...b }).join(' '), /can be read by others/); assert.equal(await peerName(port), 'first', 'the old certificate stays'); }
  chmodSync(b.key, 0o600);
  assert.deepEqual(reloadCertificate(server, { ...o, ...b }), []);
  assert.equal(await peerName(port), 'renewed');
});

test('the service unit runs the hub as one account, writes only its data and reports, and refuses a value that could change the line', async () => {
  const base = { root: '/srv/acme-company', folder: '/srv/hub-reports', home: '/var/lib/onecrew-hub', user: 'onecrew-hub', host: '0.0.0.0', port: 443, cert: '/etc/onecrew-hub/cert.pem', key: '/etc/onecrew-hub/key.pem', origin: 'https://hub.acme.test', node: '/usr/bin/node', bin: '/opt/onecrew/bin/onecrew.js' };
  const unit = serviceUnit(base);
  assert.match(unit, /^User=onecrew-hub$/m);
  assert.match(unit, /^ExecStart="\/usr\/bin\/node" "\/opt\/onecrew\/bin\/onecrew.js" hub serve "\/srv\/hub-reports" --origin "https:\/\/hub.acme.test" --cert "\/etc\/onecrew-hub\/cert.pem" --key "\/etc\/onecrew-hub\/key.pem" --host "0.0.0.0" --port 443$/m);
  assert.match(unit, /^Environment="ONECREW_HOME=\/var\/lib\/onecrew-hub"$/m);
  for (const line of ['ProtectSystem=strict', 'NoNewPrivileges=true', 'AmbientCapabilities=CAP_NET_BIND_SERVICE', 'UMask=0077', 'ReadWritePaths="/var/lib/onecrew-hub" "/srv/hub-reports"', 'ExecReload=/bin/kill -HUP $MAINPID']) assert.ok(unit.includes(line), `the unit has ${line}`);
  assert.doesNotMatch(unit, /^User=root$/m);
  assert.throws(() => serviceUnit({ ...base, user: 'root; rm' }), /not an account name/);
  assert.throws(() => serviceUnit({ ...base, folder: '/srv/x"\nExecStartPre=/bin/sh' }), /cannot carry/);
  assert.throws(() => serviceUnit({ ...base, cert: '/etc/%h/cert.pem' }), /cannot carry/);
  const lines: string[] = [];
  assert.equal(await hubCommand(['service', tmp('r'), '--user', 'onecrew-hub', '--origin', 'https://hub.acme.test'], company(), (l) => lines.push(l), tmp('h')), 1);
  assert.match(lines.join('\n'), /service would refuse to start[\s\S]*--cert is needed/);
});

const INBOX_PACK = `---
name: fixture-role
title: Fixture role
description: A role used by the tests.
sources: [repository, issues]
outputs: [inbox, github-issue]
cadence: weekdays 09:00
autonomy:
  inbox: act
  github-issue: propose
budget:
  run: 0.5
  month: 10
model: medium
---
Find the planted problem.
`;

/** A workspace whose Inbox holds one review item with a detail and evidence, and one briefing. */
function inboxWorkspace(): { root: string; home: string } {
  const root = tmp('ws'); const home = tmp('wshome');
  mkdirSync(join(root, '.onecrew', 'roles', 'fixture-role'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'roles', 'fixture-role', 'SKILL.md'), INBOX_PACK);
  writeFileSync(join(root, '.onecrew', 'roles.json'), JSON.stringify({ connections: ['github-issue', 'issues'], enabled: [] }));
  const r = parsePack(INBOX_PACK, 'repository');
  if ('errors' in r) throw new Error(r.errors.join('; '));
  recordRun(new RoleStore(root, home), r.pack, {
    findings: [{ subject: 'app', kind: 'broken', title: 'The app is broken', detail: 'PRIVATE-DETAIL stack trace from the build', severity: 'high', evidence: [{ source: 'issues', ref: 'evidence-ref-77' }], proposal: { output: 'github-issue', repo: 'o/r', title: 'fix: the app starts again' } }],
    brief: ['Two issues wait for a review.'],
  });
  return { root, home };
}

test('an Inbox summary carries titles, states and what approving would write, never a finding detail, evidence or a secret', () => {
  const w = inboxWorkspace();
  const s = buildInboxSummary(w, 'shop', Date.UTC(2026, 11, 16));
  const text = JSON.stringify(s);
  const review = s.items.find((i) => i.kind === 'review')!;
  assert.equal(review.severity, 'high');
  assert.equal(review.wouldWrite, 'Creates an issue in o/r: fix: the app starts again', 'one line: where and under what title');
  assert.ok(s.briefings.length >= 1 && s.roles.some((r) => r.name === 'fixture-role'));
  for (const kept of ['PRIVATE-DETAIL', 'evidence-ref-77', '"evidence"', '"detail"']) assert.ok(!text.includes(kept), `the summary leaves out ${kept}`);

  const raw = { ...s, items: [{ ...review, title: `deploy key ${TOKEN}`, evidence: [{ ref: 'x' }], severity: 'apocalyptic', kind: 'shell' }], extra: 'dropped' };
  const clean = sanitizeInbox(raw);
  assert.equal(clean.items[0]!.title, '(withheld: it looked like it carried a secret)');
  assert.equal(clean.items[0]!.severity, 'info');
  assert.equal(clean.items[0]!.kind, 'notify');
  assert.ok(!JSON.stringify(clean).includes('evidence') && !('extra' in clean));
  const extra = sanitizeInbox({ ...s, projects: [{ name: 'web', state: 'running', since: 1, command: 'node x --flag', dir: '/home/x', exitCode: 'x' }], work: [{ id: 'T-1', title: 'a', status: 'done', priority: 9, due: 'soon', heldBy: 'a b', notes: ['n'], waitsOn: ['../x', 'T-2'] }] });
  assert.deepEqual(extra.projects, [{ name: 'web', state: 'running', since: 1 }], 'a project keeps its name, state and time only');
  assert.deepEqual(extra.work, [{ id: 'T-1', title: 'a', status: 'todo', priority: 3, waitsOn: ['T-2'] }], 'a work item keeps its known fields in their known shapes');
  assert.deepEqual(sanitizeInbox({ ...s, projects: undefined, work: undefined }).work, [], 'an older summary has no work');
  assert.throws(() => sanitizeInbox({ ...s, workspace: '../etc' }), /plain name/);
  assert.throws(() => sanitizeInbox({ ...s, version: 2 }), /version 1/);
});

test('the hub keeps each person\'s Inbox for them alone, and the shared-folder report never carries it', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  const http = toLocal(h.origin);
  const advance = async (): Promise<void> => { h.clock.t += 6000; };
  const w = inboxWorkspace();
  const summary = buildInboxSummary(w, 'shop', h.clock.t);
  const dev = tmp('dev'); const sam = tmp('sam');
  await assert.rejects(sendInbox('https://hub.test', summary, dev, http), /sign in to https:\/\/hub.test first/);
  assert.equal(await remoteSignin('https://hub.test', dev, () => undefined, http, advance), 'dev');
  h.who.id = 4;
  assert.equal(await remoteSignin('https://hub.test', sam, () => undefined, http, advance), 'sam');

  assert.deepEqual(await sendInbox('https://hub.test', summary, dev, http), { kept: 'shop', items: summary.items.length });
  const kept = join(h.home, 'hub', 'inbox', 'dev', 'shop.json');
  assert.ok(existsSync(kept));
  if (process.platform !== 'win32') assert.equal(statSync(kept).mode & 0o777, 0o600, 'readable by the hub account alone');
  const read = async (home: string) => (await (await fetch(`${h.origin}/api/inbox`, { headers: { authorization: `Bearer ${remoteSession(home, 'https://hub.test')}` } })).json()) as { who: string; workspaces: { workspace: string }[] };
  assert.deepEqual((await read(dev)).workspaces.map((x) => x.workspace), ['shop']);
  assert.deepEqual(await read(sam), { who: 'sam', workspaces: [] }, 'another person never sees it, whatever their scopes');
  assert.equal((await fetch(`${h.origin}/api/inbox`)).status, 401);
  await assert.rejects(sendInbox('https://hub.test', { ...summary, workspace: '../etc' }, dev, http), /not read/);
  const audit = readAudit(auditFile(h.home)).map((e) => `${e.who} ${e.what} ${e.outcome}`);
  for (const line of ['dev inbox sync ok', 'dev inbox sync refused', 'sam inbox read ok']) assert.ok(audit.includes(line), `audited: ${line}`);
  assert.ok(verifyAudit(auditFile(h.home)).ok);

  // The command: a hub address sends the report and the Inbox; --no-inbox leaves the Inbox out; a folder never gets it.
  h.who.id = 1;
  const owner = tmp('owner');
  assert.equal(await remoteSignin('https://hub.test', owner, () => undefined, http, advance), 'owner');
  const ws = inboxWorkspace();
  const ownerHome = owner;
  // The workspace's role store lives in its own data home; the command reads it from the same home as the session.
  cpSync(ws.home, ownerHome, { recursive: true });
  const lines: string[] = [];
  assert.equal(await hubCommand(['report', '--to', 'https://hub.test', '--no-inbox'], ws.root, (l) => lines.push(l), ownerHome, { http }), 0);
  assert.ok(!existsSync(join(h.home, 'hub', 'inbox', 'owner')), '--no-inbox sends no Inbox');
  assert.equal(await hubCommand(['report', '--to', 'https://hub.test'], ws.root, (l) => lines.push(l), ownerHome, { http }), 0);
  assert.match(lines.join('\n'), /Inbox summary for .* is on the hub for you alone: \d+ item/);
  assert.equal(readdirSync(join(h.home, 'hub', 'inbox', 'owner')).length, 1);
  const folder = tmp('shared');
  assert.equal(await hubCommand(['report', '--to', folder], ws.root, () => undefined, ownerHome), 0);
  const written = readdirSync(folder).map((f) => readFileSync(join(folder, f), 'utf8')).join('');
  for (const kept of ['The app is broken', 'fixture-role', 'items']) assert.ok(!written.includes(kept), `the folder report leaves out ${kept}`);
});

test('a phone pairs once with a five-minute code, reads only its person\'s Inbox, and ends with a revoke, its own sign-out or offboarding', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  const http = toLocal(h.origin);
  const advance = async (): Promise<void> => { h.clock.t += 6000; };
  const dev = tmp('dev');
  await assert.rejects(pairCode('https://hub.test', dev, http), /sign in to https:\/\/hub.test first/);
  assert.equal(await hubCommand(['pair', '--hub', 'https://hub.test'], h.root, () => undefined, dev, { http }), 1);
  assert.equal(await remoteSignin('https://hub.test', dev, () => undefined, http, advance), 'dev');
  await sendInbox('https://hub.test', buildInboxSummary(inboxWorkspace(), 'shop', h.clock.t), dev, http);

  const api = (path: string, init: { method?: string; token?: string; body?: unknown } = {}) => fetch(`${h.origin}${path}`, { method: init.method ?? 'GET', headers: { 'content-type': 'application/json', ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) }, ...(init.body ? { body: JSON.stringify(init.body) } : {}) });
  const claimOf = async (code: string, name = 'Ramesh phone <b>') => api('/api/pair/claim', { method: 'POST', body: { code, name } });

  const said: string[] = [];
  assert.equal(await hubCommand(['pair', '--hub', 'https://hub.test'], h.root, (l) => said.push(l), dev, { http }), 0);
  const code = /type (\S+) within/.exec(said.join('\n'))![1]!;
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  h.clock.t += 5 * 60_000;
  assert.equal((await claimOf(code)).status, 403, 'a code older than five minutes is refused');
  const fresh = (await pairCode('https://hub.test', dev, http)).code;
  const ok = await claimOf(fresh.toLowerCase().replace('-', ' '));
  assert.equal(ok.status, 200);
  const paired = await ok.json() as { token: string; device: string; name: string; employee: string; expiresIn: number };
  assert.equal(paired.employee, 'dev');
  assert.equal(paired.name, 'Ramesh phone b', 'the name keeps letters, digits and a few marks');
  assert.equal(paired.expiresIn, 30 * 24 * 3600);
  assert.equal((await claimOf(fresh)).status, 403, 'a code works once');
  assert.ok(!readFileSync(join(h.home, 'hub', 'devices.json'), 'utf8').includes(paired.token), 'the hub keeps only a hash of the token');
  if (process.platform !== 'win32') assert.equal(statSync(join(h.home, 'hub', 'devices.json')).mode & 0o777, 0o600);

  const inbox = await (await api('/api/inbox', { token: paired.token })).json() as { who: string; workspaces: { workspace: string }[] };
  assert.equal(inbox.who, 'dev'); assert.deepEqual(inbox.workspaces.map((w) => w.workspace), ['shop']);
  for (const [method, path] of [['GET', '/api/view'], ['POST', '/api/reports'], ['POST', '/api/inbox'], ['POST', '/api/pair'], ['GET', '/api/devices'], ['POST', '/api/devices/revoke']] as const) {
    assert.equal((await api(path, { method, token: paired.token, body: method === 'POST' ? {} : undefined })).status, 403, `a phone is refused ${method} ${path}`);
  }
  // The phone's pages: its cookie opens its own Inbox and nothing else.
  const page = (path: string, cookie: string) => fetch(`${h.origin}${path}`, { redirect: 'manual', headers: { cookie } });
  const phoneCookie = `${PHONE_COOKIE}=${paired.token}`;
  assert.match(await (await page('/inbox', phoneCookie)).text(), /The app is broken/);
  assert.match(await (await page('/', phoneCookie)).text(), /Sign in with GitHub/, 'the phone cookie does not open the company view');
  assert.equal((await page('/audit', phoneCookie)).status, 303);
  assert.equal((await page('/inbox', `${COOKIE_NAME}=${remoteSession(dev, 'https://hub.test')}`)).headers.get('location'), '/pair', 'a computer session is not a phone');
  const formCode = (await pairCode('https://hub.test', dev, http)).code;
  const cross = await fetch(`${h.origin}/pair`, { method: 'POST', redirect: 'manual', headers: { origin: 'https://evil.test', 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${formCode}` });
  assert.equal(cross.status, 403, 'a pairing form from another site is refused');
  const viaPage = await fetch(`${h.origin}/pair`, { method: 'POST', redirect: 'manual', headers: { origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${formCode}&name=tablet` });
  assert.equal(viaPage.headers.get('location'), '/inbox');
  const set = viaPage.headers.getSetCookie().find((c) => c.startsWith(`${PHONE_COOKIE}=`))!;
  for (const part of ['Secure', 'HttpOnly', 'SameSite=Strict', `Max-Age=${30 * 24 * 3600}`]) assert.ok(set.includes(part), `the phone cookie has ${part}`);

  const lines: string[] = [];
  assert.equal(await hubCommand(['devices', '--hub', 'https://hub.test'], h.root, (l) => lines.push(l), dev, { http }), 0);
  assert.equal(lines.filter((l) => l.startsWith('p-')).length, 2);
  assert.match(lines.join('\n'), /Ramesh phone b/);
  assert.equal(await hubCommand(['devices', '--hub', 'https://hub.test', '--revoke', paired.device], h.root, (l) => lines.push(l), dev, { http }), 0);
  assert.equal((await api('/api/inbox', { token: paired.token })).status, 401, 'a revoked phone is out at once');

  // Someone else cannot revoke dev's phone; the tablet signs itself out; offboarding ends a phone.
  h.who.id = 4;
  const sam = tmp('sam');
  await remoteSignin('https://hub.test', sam, () => undefined, http, advance);
  const tablet = (await pairedPhones('https://hub.test', dev, http))[0]!;
  await assert.rejects(revokePhone('https://hub.test', sam, tablet.id, http), /takes a company owner or system administrator/);
  assert.equal(await hubCommand(['devices', '--hub', 'https://hub.test', '--revoke', tablet.id], h.root, () => undefined, sam, { http }), 1);
  const tabletToken = set.split(';')[0]!.slice(PHONE_COOKIE.length + 1);
  assert.equal((await api('/api/signout', { method: 'POST', token: tabletToken })).status, 200);
  assert.equal((await api('/api/inbox', { token: tabletToken })).status, 401);
  const third = (await (await claimOf((await pairCode('https://hub.test', dev, http)).code)).json() as { token: string }).token;
  setStatus(h.root, 'dev', 'offboarding');
  assert.equal((await api('/api/inbox', { token: third })).status, 401, 'offboarding ends the phone');

  const audit = readAudit(auditFile(h.home)).map((e) => `${e.who} ${e.what} ${e.outcome}`);
  for (const line of ['dev phone pairing code ok', 'dev phone paired ok', 'unknown phone paired refused', 'dev phone request refused', 'dev phone revoked ok', 'sam phone revoked refused', 'dev phone signed out ok']) assert.ok(audit.includes(line), `audited: ${line}`);

  // Each computer keeps its own trail too: the codes it asked for and the phones it revoked, or tried to.
  const mine = readAudit(phoneAuditFile(dev));
  assert.equal(mine.filter((e) => e.what === 'pairing code' && e.outcome === 'ok').length, 1, 'only the code asked for in the terminal');
  assert.match(mine.find((e) => e.what === 'pairing code' && e.outcome === 'ok')!.detail!, /valid 5 minutes/);
  assert.ok(mine.some((e) => e.what === 'pairing code' && e.outcome === 'failed'), 'the code asked for before signing in is recorded as failed');
  assert.ok(mine.some((e) => e.what === 'phone revoked' && e.outcome === 'ok' && e.detail === paired.device && e.scope === 'https://hub.test'));
  assert.ok(readAudit(phoneAuditFile(sam)).some((e) => e.what === 'phone revoked' && e.outcome === 'failed' && /company owner/.test(e.detail ?? '')));
  assert.ok(!readFileSync(phoneAuditFile(dev), 'utf8').match(/[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}/), 'a pairing code never goes in the trail');
  assert.equal(verifyAudit(phoneAuditFile(dev)).ok, true);
  if (process.platform !== 'win32') assert.equal(statSync(phoneAuditFile(dev)).mode & 0o777, 0o600);
});

test('wrong pairing codes are limited per address, and pairing pauses for everyone after too many', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  const claim = () => fetch(`${h.origin}/api/pair/claim`, { method: 'POST', body: JSON.stringify({ code: 'AAAA-AAAA' }) });
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) codes.push((await claim()).status);
  assert.deepEqual(codes, [403, 403, 403, 403, 403, 429]);
  for (let round = 0; round < 6; round++) { h.clock.t += 61_000; for (let i = 0; i < 5; i++) await claim(); }
  h.clock.t += 61_000;
  const paused = await claim();
  assert.equal(paused.status, 429);
  assert.match(((await paused.json()) as { error: string }).error, /paused after too many wrong codes/);
  h.clock.t += 10 * 60_000;
  assert.equal((await claim()).status, 403, 'the pause ends');
});

const fakeIssues = (): GitHubApi & { filed: number } => {
  const api = {
    filed: 0,
    call(method: string, path: string) {
      if (path.startsWith('search/issues')) return { items: [] };
      if (method === 'POST' && /\/issues$/.test(path)) { api.filed++; return { number: 42, state: 'open', html_url: 'https://github.test/o/r/issues/42' }; }
      return {};
    },
  };
  return api as GitHubApi & { filed: number };
};

test('an answer given on the phone waits on the hub, and the computer applies it as that person only if the item is unchanged', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  const http = toLocal(h.origin);
  const advance = async (): Promise<void> => { h.clock.t += 6000; };
  h.who.id = 1;
  const computer = tmp('computer');
  assert.equal(await remoteSignin('https://hub.test', computer, () => undefined, http, advance), 'owner');
  const ws = inboxWorkspace();
  cpSync(ws.home, computer, { recursive: true });
  const w = { root: ws.root, home: computer };
  const gh = fakeIssues();
  const report = async (): Promise<string[]> => { const lines: string[] = []; assert.equal(await hubCommand(['report', '--to', 'https://hub.test'], ws.root, (l) => lines.push(l), computer, { http, api: gh }), 0); return lines; };
  await report();

  const api = (path: string, init: { method?: string; token?: string; body?: unknown } = {}) => fetch(`${h.origin}${path}`, { method: init.method ?? 'GET', headers: { 'content-type': 'application/json', ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) }, ...(init.body ? { body: JSON.stringify(init.body) } : {}) });
  const { code } = await pairCode('https://hub.test', computer, http);
  const phone = ((await (await api('/api/pair/claim', { method: 'POST', body: { code } })).json()) as { token: string }).token;
  const inbox = ((await (await api('/api/inbox', { token: phone })).json()) as { workspaces: InboxSummary[] }).workspaces[0]!;
  const review = inbox.items.find((i) => i.kind === 'review')!;
  const note = inbox.items.find((i) => i.kind === 'notify')!;
  const answer = (body: Record<string, unknown>) => api('/api/decisions', { method: 'POST', token: phone, body: { workspace: inbox.workspace, ...body } });

  assert.equal((await answer({ item: review.id, version: review.version - 1, action: 'approve' })).status, 409, 'an answer on an older version is refused');
  assert.equal((await answer({ item: note.id, version: note.version, action: 'approve' })).status, 409, 'only a review item is approved');
  assert.equal((await answer({ item: review.id, version: review.version, action: 'reject' })).status, 409, 'a rejection says why');
  assert.equal((await answer({ item: review.id, version: review.version, action: 'merge' })).status, 409);
  assert.equal((await answer({ item: review.id, version: review.version, action: 'approve' })).status, 200);
  assert.equal((await answer({ item: review.id, version: review.version, action: 'approve' })).status, 409, 'one pending answer per item');
  assert.equal((await answer({ item: note.id, version: note.version, action: 'done' })).status, 200);
  assert.equal((await api('/api/decisions/settle', { method: 'POST', token: phone, body: { id: 'x', outcome: 'applied' } })).status, 403, 'a phone cannot say its own answer was carried out');
  assert.equal(gh.filed, 0, 'nothing is applied on the hub');

  // The briefing changes on the computer before it reports: that answer is stale and is not applied.
  answerItem(w, note.id, 'done', { now: h.clock.t + 1 }).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 50));
  const lines = await report();
  assert.equal(gh.filed, 1, 'the approval filed its issue once, on the computer');
  assert.ok(lines.some((l) => l.includes(`${review.id} applied`)), lines.join('\n'));
  assert.ok(lines.some((l) => l.includes(`${note.id} stale`)), lines.join('\n'));
  assert.equal(inboxEntries(w, true).find((i) => i.id === review.id)!.status, 'done');
  assert.equal(inboxEntries(w, true).find((i) => i.id === review.id)!.by, 'owner', 'applied as the person who answered');
  const mine = ((await (await api('/api/decisions', { token: phone })).json()) as { decisions: { item: string; state: string }[] }).decisions;
  assert.deepEqual(mine.map((d) => `${d.item} ${d.state}`).sort(), [`${note.id} stale`, `${review.id} applied`].sort());
  const after = ((await (await api('/api/inbox', { token: phone })).json()) as { workspaces: InboxSummary[] }).workspaces[0]!;
  assert.ok(!after.items.some((i) => i.id === review.id && i.status === 'open'), 'the phone no longer sees it as open');
  assert.equal((await report()).filter((l) => l.startsWith('From your phone')).length, 0, 'a settled answer is not applied again');

  // A new finding, answered on the phone, then changed by its role while still open: the answer is stale, not applied.
  const pack = (parsePack(INBOX_PACK, 'repository') as { pack: Parameters<typeof recordRun>[1] }).pack;
  const leak = { subject: 'db', kind: 'exposed', title: 'The database port is open', severity: 'medium' as const, evidence: [{ source: 'issues', ref: 'x' }], proposal: { output: 'github-issue' as const, repo: 'o/r', title: 'fix: close the port' } };
  recordRun(new RoleStore(ws.root, computer), pack, { findings: [leak] }, { now: Date.now() + 1000 });
  await report();
  const fresh = ((await (await api('/api/inbox', { token: phone })).json()) as { workspaces: InboxSummary[] }).workspaces[0]!.items.find((i) => i.title === 'The database port is open')!;
  assert.equal((await answer({ item: fresh.id, version: fresh.version, action: 'reject', reason: 'we close it this week' })).status, 200);
  recordRun(new RoleStore(ws.root, computer), pack, { findings: [{ ...leak, severity: 'critical' }] }, { now: Date.now() + 9000 });
  const changed = await report();
  assert.ok(changed.some((l) => l.includes(`${fresh.id} stale`)), changed.join('\n'));
  assert.equal(inboxEntries(w).find((i) => i.id === fresh.id)!.status, 'open', 'the rejection was not applied to the changed item');
  const staleId = ((await (await api('/api/decisions', { token: phone })).json()) as { decisions: { id: string; item: string }[] }).decisions.find((d) => d.item === fresh.id)!.id;
  await assert.rejects(settleOnHub('https://hub.test', computer, staleId, 'applied', 'again', http), /already stale/, 'a settled answer stays as it was');

  // Someone else sees none of it; the phone's pages ask before approving and refuse a form from another site.
  h.who.id = 4;
  const sam = tmp('sam');
  await remoteSignin('https://hub.test', sam, () => undefined, http, advance);
  assert.deepEqual((await pendingDecisions('https://hub.test', sam, inbox.workspace, http)).decisions, []);
  const cookie = `${PHONE_COOKIE}=${phone}`;
  const html = await (await fetch(`${h.origin}/inbox`, { headers: { cookie } })).text();
  assert.match(html, /done by your computer/);
  assert.match(html, /changed before your computer got to it/);
  const cross = await fetch(`${h.origin}/inbox/decide`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: 'https://evil.test', 'content-type': 'application/x-www-form-urlencoded' }, body: `workspace=${inbox.workspace}&item=${review.id}&version=1&action=approve` });
  assert.equal(cross.status, 403);
  const audit = readAudit(auditFile(h.home)).map((e) => `${e.who} ${e.what} ${e.outcome}`);
  for (const line of ['owner decision recorded ok', 'owner decision recorded refused', 'owner decision settled ok', 'owner phone request refused']) assert.ok(audit.includes(line), `audited: ${line}`);

  // The computer's own trail: each answer it carried out or found stale, as the person, from that phone; never their reason.
  const trail = readAudit(phoneAuditFile(computer)).filter((e) => e.what === 'phone answer');
  assert.deepEqual(trail.map((e) => `${e.who} ${e.outcome} ${e.scope}`).sort(), [`owner ok ${inbox.workspace}`, `owner refused ${inbox.workspace}`, `owner refused ${inbox.workspace}`]);
  const approved = trail.find((e) => e.outcome === 'ok')!;
  assert.match(approved.detail!, new RegExp(`approve ${review.id}: applied`));
  assert.ok(trail.some((e) => e.detail!.includes(`done ${note.id}: stale`)));
  assert.ok(trail.some((e) => e.detail!.includes(`reject ${fresh.id}: stale`)));
  assert.match(approved.from!, /^https:\/\/hub\.test p-/, 'it names the hub and the phone');
  assert.doesNotMatch(readFileSync(phoneAuditFile(computer), 'utf8'), /we close it this week/);
  const view: string[] = [];
  assert.equal(await hubCommand(['audit', '--phone', '--verify'], ws.root, (l) => view.push(l), computer), 0);
  assert.equal(await hubCommand(['audit', '--phone'], ws.root, (l) => view.push(l), computer), 0);
  assert.match(view.join('\n'), /The audit trail is whole: \d+ entries/);
  assert.match(view.join('\n'), new RegExp(`owner\\s+phone answer\\s+ok\\s+${inbox.workspace}`));
});

test('the phone page shows what approving writes before it keeps the answer', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  const http = toLocal(h.origin);
  h.who.id = 1;
  const computer = tmp('computer');
  await remoteSignin('https://hub.test', computer, () => undefined, http, async () => { h.clock.t += 6000; });
  const summary = buildInboxSummary(inboxWorkspace(), 'shop', h.clock.t);
  await sendInbox('https://hub.test', summary, computer, http);
  const { code } = await pairCode('https://hub.test', computer, http);
  const paired = await fetch(`${h.origin}/pair`, { method: 'POST', redirect: 'manual', headers: { origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` });
  const cookie = paired.headers.getSetCookie().find((c) => c.startsWith(`${PHONE_COOKIE}=`))!.split(';')[0]!;
  const review = summary.items.find((i) => i.kind === 'review')!;
  const list = await (await fetch(`${h.origin}/inbox`, { headers: { cookie } })).text();
  assert.match(list, /Approve…/);
  assert.doesNotMatch(list, /name="action" value="approve"/, 'the list itself has no one-tap approve');
  const confirm = await (await fetch(`${h.origin}/inbox/confirm?workspace=shop&item=${review.id}`, { headers: { cookie } })).text();
  assert.match(confirm, /Creates an issue in o\/r: fix: the app starts again/);
  const kept = await fetch(`${h.origin}/inbox/decide`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: `workspace=shop&item=${review.id}&version=${review.version}&action=approve` });
  assert.equal(kept.headers.get('location'), '/inbox');
  assert.match(await (await fetch(`${h.origin}/inbox`, { headers: { cookie } })).text(), /Answered; waiting for your computer/);
  const sent = await fetch(`${h.origin}/inbox/decide`, { method: 'POST', headers: { cookie, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: `workspace=shop&item=${review.id}&version=${review.version}&action=reject&reason=no` });
  assert.equal(sent.status, 409);
  assert.match(await sent.text(), /already answered/);
});

/** The Inbox workspace with a second role that lacks a connection, and a schedule with a check, a command and a role job. */
function controlsWorkspace(): { root: string; home: string } {
  const ws = inboxWorkspace();
  mkdirSync(join(ws.root, '.onecrew', 'roles', 'ci-watcher'), { recursive: true });
  writeFileSync(join(ws.root, '.onecrew', 'roles', 'ci-watcher', 'SKILL.md'), INBOX_PACK.replace('name: fixture-role', 'name: ci-watcher').replace('title: Fixture role', 'title: CI watcher').replace('sources: [repository, issues]', 'sources: [ci]'));
  writeFileSync(join(ws.root, '.onecrew', 'schedule.json'), JSON.stringify({ version: 1, jobs: [
    { id: 'nightly-audit', check: 'audit', at: 'daily 02:00' },
    { id: 'backup', check: 'command', run: 'scripts/backup.sh --key PRIVATE-ARG', at: 'every 6h', paused: true },
    { id: 'role-old', check: 'role', role: 'fixture-role', at: 'weekdays 09:00' },
  ] }));
  return ws;
}

test('the phone switches roles and changes automations; the computer makes each change only if it still stands as the phone saw it', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  const http = toLocal(h.origin);
  const advance = async (): Promise<void> => { h.clock.t += 6000; };
  h.who.id = 1;
  const computer = tmp('computer');
  await remoteSignin('https://hub.test', computer, () => undefined, http, advance);
  const ws = controlsWorkspace();
  cpSync(ws.home, computer, { recursive: true });
  const w = { root: ws.root, home: computer };
  const report = async (): Promise<string[]> => { const lines: string[] = []; await hubCommand(['report', '--to', 'https://hub.test'], ws.root, (l) => lines.push(l), computer, { http, api: fakeIssues() }); return lines; };
  await report();

  const api = (path: string, init: { method?: string; token?: string; body?: unknown } = {}) => fetch(`${h.origin}${path}`, { method: init.method ?? 'GET', headers: { 'content-type': 'application/json', ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) }, ...(init.body ? { body: JSON.stringify(init.body) } : {}) });
  const { code } = await pairCode('https://hub.test', computer, http);
  const phone = ((await (await api('/api/pair/claim', { method: 'POST', body: { code } })).json()) as { token: string }).token;
  const raw = await (await api('/api/inbox', { token: phone })).text();
  assert.doesNotMatch(raw, /PRIVATE-ARG|backup\.sh/, 'a job\'s command never reaches the hub');
  const seen = (JSON.parse(raw) as { workspaces: InboxSummary[] }).workspaces[0]!;
  assert.deepEqual(seen.jobs.map((j) => `${j.id} ${j.kind} ${j.at} ${j.paused}`), ['nightly-audit audit daily 02:00 false', 'backup command every 6h true', 'role-old role weekdays 09:00 false']);
  assert.deepEqual(seen.roles.filter((r) => ['ci-watcher', 'fixture-role'].includes(r.name)).map((r) => `${r.name} ${r.state}`).sort(), ['ci-watcher needs', 'fixture-role off']);
  const ask = (body: Record<string, unknown>) => api('/api/changes', { method: 'POST', token: phone, body: { workspace: seen.workspace, ...body } });
  const refused = async (body: Record<string, unknown>, why: RegExp): Promise<void> => { const r = await ask(body); assert.equal(r.status, 409, JSON.stringify(body)); assert.match(((await r.json()) as { error: string }).error, why); };

  await refused({ action: 'role-on', target: 'ci-watcher' }, /connect it on your computer/);
  await refused({ action: 'role-off', target: 'fixture-role' }, /not on/);
  await refused({ action: 'role-on', target: 'nobody' }, /not in this workspace/);
  await refused({ action: 'job-pause', target: 'role-old' }, /belongs to a role/);
  await refused({ action: 'job-resume', target: 'nightly-audit' }, /not paused/);
  await refused({ action: 'job-pause', target: 'backup' }, /already paused/);
  await refused({ action: 'job-time', target: 'nightly-audit', at: 'whenever' }, /not one the schedule takes/);
  await refused({ action: 'job-time', target: 'nightly-audit', at: 'daily 02:00' }, /already runs/);
  await refused({ action: 'job-add', target: 'x' }, /the change is one of/);
  assert.equal((await ask({ action: 'role-on', target: 'fixture-role' })).status, 200);
  await refused({ action: 'role-off', target: 'fixture-role' }, /not on/);
  assert.equal((await ask({ action: 'job-time', target: 'nightly-audit', at: 'weekdays 07:30' })).status, 200);
  await refused({ action: 'job-pause', target: 'nightly-audit' }, /already changed that/);
  assert.equal((await ask({ action: 'job-resume', target: 'backup' })).status, 200);
  assert.equal((await api('/api/changes/settle', { method: 'POST', token: phone, body: { id: 'x', outcome: 'applied' } })).status, 403, 'a phone cannot say its own change was made');
  assert.equal(readSettings(ws.root).enabled.length, 0, 'nothing changes until the computer reports');

  // The backup job is moved on the computer before it reports: that change is stale and is not made.
  const file = readSchedule(ws.root);
  writeFileSync(join(ws.root, '.onecrew', 'schedule.json'), JSON.stringify({ ...file, jobs: file.jobs.map((j) => (j.id === 'backup' ? { ...j, at: 'every 12h' } : j)) }));
  const lines = await report();
  assert.ok(lines.some((l) => l.startsWith('From your phone: fixture-role applied: fixture-role is on')), lines.join('\n'));
  assert.ok(lines.some((l) => l.includes('nightly-audit applied: nightly-audit now runs weekdays 07:30')), lines.join('\n'));
  assert.ok(lines.some((l) => l.includes('backup stale')), lines.join('\n'));
  assert.deepEqual(readSettings(ws.root).enabled, ['fixture-role']);
  const jobs = readSchedule(ws.root).jobs;
  assert.equal(jobs.find((j) => j.id === 'nightly-audit')!.at, 'weekdays 07:30');
  assert.equal(jobs.find((j) => j.id === 'backup')!.paused, true, 'the stale resume was not made');
  assert.ok(jobs.some((j) => j.id === 'role-fixture-role'), 'switching the role on scheduled its job, as the terminal does');
  const after = ((await (await api('/api/inbox', { token: phone })).json()) as { workspaces: InboxSummary[] }).workspaces[0]!;
  assert.equal(after.roles.find((r) => r.name === 'fixture-role')!.state, 'on', 'the phone sees the role on after the report');
  assert.match(await (await fetch(`${h.origin}/inbox/roles`, { headers: { cookie: `${PHONE_COOKIE}=${phone}` } })).text(), /role-fixture-role<\/td><td>role<\/td><td>weekdays 09:00<\/td><td><small>Set by its role/, 'a role\'s own job is changed through the role');
  assert.equal((await report()).filter((l) => l.startsWith('From your phone')).length, 0, 'a settled change is not made again');

  // A change the phone saw, then made on the computer first: stale. Switching off and resuming work the same way.
  assert.equal((await ask({ action: 'role-off', target: 'fixture-role' })).status, 200);
  const backup = after.jobs.find((j) => j.id === 'backup')!;
  assert.equal((await ask({ action: 'job-resume', target: backup.id })).status, 200);
  const off = await report();
  assert.ok(off.some((l) => l.includes('fixture-role applied: fixture-role is off')), off.join('\n'));
  assert.ok(off.some((l) => l.includes('backup applied: backup resumed')), off.join('\n'));
  assert.equal(readSchedule(ws.root).jobs.find((j) => j.id === 'backup')!.paused, undefined);
  assert.ok(!readSchedule(ws.root).jobs.some((j) => j.id === 'role-fixture-role'));
  const settled = ((await (await api('/api/changes', { token: phone })).json()) as { changes: { id: string; state: string }[] }).changes.find((c) => c.state === 'applied')!;
  await assert.rejects(settleChangeOnHub('https://hub.test', computer, settled.id, 'stale', 'again', http), /already applied/, 'a settled change stays as it was');

  // The role is switched on at the computer after the phone asked for it: stale, and left as the computer has it.
  assert.equal((await ask({ action: 'role-on', target: 'fixture-role' })).status, 200);
  switchRole(w, 'fixture-role', true);
  const raced = await report();
  assert.ok(raced.some((l) => l.includes('fixture-role stale: the role changed since you saw it (now on)')), raced.join('\n'));

  // The computer checks again on its own: a role's job, or a change it does not know, is refused even if the hub let it through.
  assert.deepEqual(applyChanges(w, [{ id: 'c-1', action: 'job-pause', target: 'role-fixture-role', seen: 'weekdays 09:00|running' }, { id: 'c-2', action: 'job-remove' as never, target: 'backup', seen: '' }]).map((c) => `${c.id} ${c.outcome}`), ['c-1 refused', 'c-2 refused']);

  // Someone else sees none of it; the pages ask before switching a role on, and refuse a form from another site.
  h.who.id = 4;
  const sam = tmp('sam');
  await remoteSignin('https://hub.test', sam, () => undefined, http, advance);
  assert.deepEqual((await pendingChanges('https://hub.test', sam, seen.workspace, http)).changes, []);
  const cookie = `${PHONE_COOKIE}=${phone}`;
  const html = await (await fetch(`${h.origin}/inbox/roles`, { headers: { cookie } })).text();
  assert.match(html, /Switch on…/);
  assert.doesNotMatch(html, /name="action" value="role-on"/, 'the list itself has no one-tap switch on');
  assert.match(html, /Needs a connection; connect it on your computer/);
  assert.match(html, /changed before your computer got to it/);
  const confirm = await (await fetch(`${h.origin}/inbox/role?workspace=${seen.workspace}&role=ceo`, { headers: { cookie } })).text();
  assert.match(confirm, /runs weekly fri 16:00, and each run can spend from its budget/);
  assert.equal((await fetch(`${h.origin}/inbox/role?workspace=${seen.workspace}&role=ci-watcher`, { redirect: 'manual', headers: { cookie } })).headers.get('location'), '/inbox/roles', 'no switch-on page for a role that needs a connection');
  const kept = await fetch(`${h.origin}/inbox/change`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: `workspace=${seen.workspace}&action=job-time&target=nightly-audit&at=daily+03%3A00` });
  assert.equal(kept.headers.get('location'), '/inbox/roles');
  assert.match(await (await fetch(`${h.origin}/inbox/roles`, { headers: { cookie } })).text(), /Changed; waiting for your computer/);
  const cross = await fetch(`${h.origin}/inbox/change`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: 'https://evil.test', 'content-type': 'application/x-www-form-urlencoded' }, body: `workspace=${seen.workspace}&action=role-on&target=fixture-role` });
  assert.equal(cross.status, 403);
  const audit = readAudit(auditFile(h.home)).map((e) => `${e.who} ${e.what} ${e.outcome}`);
  for (const line of ['owner change recorded ok', 'owner change recorded refused', 'owner change settled ok', 'owner phone request refused']) assert.ok(audit.includes(line), `audited: ${line}`);
  const mine = readAudit(phoneAuditFile(computer)).filter((e) => e.what === 'phone change').map((e) => `${e.who} ${e.outcome} ${e.detail?.replace(/^c-\S+ /, '')}`);
  assert.ok(mine.includes('owner ok job-time nightly-audit weekdays 07:30: applied, nightly-audit now runs weekdays 07:30'), mine.join('\n'));
  assert.ok(mine.some((l) => l.startsWith('owner refused job-resume backup: stale')), mine.join('\n'));
  assert.ok(mine.some((l) => l.startsWith('owner refused role-on fixture-role: stale')), mine.join('\n'));
  assert.equal(mine.length, 6, 'one entry for each change the computer settled');
  assert.equal(verifyAudit(phoneAuditFile(computer)).ok, true);
  void w;
});

test('the phone has seven pages, Inbox, Reports, Roles, Projects, Work, Connections and Runs, each fitted to a narrow screen and without run output', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  const http = toLocal(h.origin);
  h.who.id = 1;
  const computer = tmp('computer');
  await remoteSignin('https://hub.test', computer, () => undefined, http, async () => { h.clock.t += 6000; });
  const ws = controlsWorkspace();
  new RoleStore(ws.root, ws.home).log({ at: Date.UTC(2026, 11, 15, 9), role: 'fixture-role', trigger: 'schedule', outcome: 'failed', reason: 'PRIVATE-REASON quoted from the run output', findings: 0, spent: 0.37 });
  // Four projects: one running, one whose process is gone, one that ended with an error, one never started.
  for (const name of ['web', 'api', 'worker', 'docs']) { mkdirSync(join(ws.root, name)); writeFileSync(join(ws.root, name, 'package.json'), JSON.stringify({ name, scripts: { start: 'node server.js --token PRIVATE-CMD' } })); }
  const state = workspacePaths(ws.root, ws.home).state;
  mkdirSync(join(state, '..'), { recursive: true });
  const started = Date.UTC(2026, 11, 16, 8);
  writeFileSync(state, JSON.stringify({ version: 1, entries: [
    { name: 'web', kind: 'service', state: 'running', pid: process.pid, startedAt: started, command: 'node server.js --token PRIVATE-CMD', logFile: '/x/PRIVATE-LOG' },
    { name: 'worker', kind: 'service', state: 'running', pid: 2 ** 22 + 7, startedAt: started },
    { name: 'api', kind: 'service', state: 'exited', pid: null, startedAt: started, exitCode: 3 },
  ] }));
  const store = storeFor(ws.root, null);
  const human = { session: 's-1', agent: 'human' };
  const first = addItem(store, human, { title: 'Ship the login page', priority: 0, due: '2026-12-20' });
  const second = addItem(store, human, { title: 'Write the release notes', depends: [first.id] });
  const third = addItem(store, human, { title: 'Move the database' });
  startItem(store, { session: 's-2', agent: 'claude-code' }, first.id);
  noteItem(store, { session: 's-2', agent: 'claude-code' }, 'PRIVATE-NOTE the staging password changed', first.id);
  blockItem(store, human, third.id, 'waits for the new server');
  dropItem(store, human, addItem(store, human, { title: 'An idea dropped earlier' }).id, 'not needed');
  const summary = buildInboxSummary(ws, 'shop', h.clock.t);
  assert.doesNotMatch(JSON.stringify(summary), /PRIVATE-REASON/, 'a run\'s reason stays on the computer');
  assert.doesNotMatch(JSON.stringify(summary), /PRIVATE-CMD|PRIVATE-LOG|PRIVATE-NOTE|"pid"|"dir"/, 'a project\'s command, log and folder, and a work item\'s notes, stay on the computer');
  await sendInbox('https://hub.test', summary, computer, http);
  const { code } = await pairCode('https://hub.test', computer, http);
  const paired = await fetch(`${h.origin}/pair`, { method: 'POST', redirect: 'manual', headers: { origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` });
  const cookie = paired.headers.getSetCookie().find((c) => c.startsWith(`${PHONE_COOKIE}=`))!.split(';')[0]!;
  const get = async (path: string): Promise<{ res: Response; html: string }> => { const res = await fetch(`${h.origin}${path}`, { redirect: 'manual', headers: { cookie } }); return { res, html: await res.text() }; };

  const pages = [['/inbox', 'Your Inbox'], ['/inbox/briefings', 'Reports'], ['/inbox/roles', 'Roles'], ['/inbox/projects', 'Projects'], ['/inbox/work', 'Work'], ['/inbox/connections', 'Connections'], ['/inbox/runs', 'Runs']] as const;
  for (const [path, title] of pages) {
    const { res, html } = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'/, `${path} is served under the content policy`);
    assert.match(html, new RegExp(`<h1>${title}</h1>`), path);
    assert.match(html, /name="viewport"/);
    assert.match(html, /@media \(max-width:40rem\)/, `${path} fits a narrow screen`);
    for (const [other] of [...pages, ['/inbox/alerts']]) if (other !== path) assert.match(html, new RegExp(`href="${other}"`), `${path} links to ${other}`);
    assert.doesNotMatch(res.headers.get('content-security-policy') ?? '', /script-src/, `${path} runs no script`);
    assert.doesNotMatch(html, /<script|PRIVATE-DETAIL|evidence-ref-77|PRIVATE-REASON|PRIVATE-ARG|PRIVATE-CMD|PRIVATE-LOG|terminal/i, `${path} has no script, evidence, run output, command or terminal`);
    assert.match(html, /<link rel="manifest" href="\/manifest.webmanifest">/, `${path} can be added to a home screen`);
  }
  assert.match((await get('/inbox/briefings')).html, /Two issues wait for a review/);
  const connections = (await get('/inbox/connections')).html;
  assert.match(connections, /<td>github-issue<\/td><td>output<\/td><td>connected<\/td>/);
  assert.match(connections, /<td>ci<\/td><td>source<\/td><td>not connected<\/td><td>[^<]*ci-watcher/);
  assert.match(connections, /none goes through the phone/);
  const runs = (await get('/inbox/runs')).html;
  assert.match(runs, /2026-12-15 09:00 UTC<\/td><td>fixture-role<\/td><td>schedule<\/td><td>failed<\/td><td>0<\/td><td>\$0\.37/);
  assert.match(runs, /onecrew role runs/);
  const projects = (await get('/inbox/projects')).html;
  assert.match(projects, /<td>web<\/td><td>running<\/td><td>2026-12-16 08:00 UTC<\/td>/);
  assert.match(projects, /<td>worker<\/td><td>stopped unexpectedly<\/td>/, 'a saved run whose process is gone is not shown as running');
  assert.match(projects, /<td>api<\/td><td>ended with code 3<\/td>/);
  assert.match(projects, /<td>docs<\/td><td>stopped<\/td>/);
  assert.match(projects, /onecrew start/);
  assert.doesNotMatch(projects, /<form (?!method="post" action="\/inbox\/signout")/, 'the phone does not start or stop a project');
  const work = (await get('/inbox/work')).html;
  assert.match(work, new RegExp(`${first.id}: Ship the login page<br><small>due 2026-12-20</small></td><td>in-progress</td><td>0</td><td>claude-code</td>`));
  assert.match(work, new RegExp(`${second.id}: Write the release notes<br><small>waits on ${first.id}</small></td><td>todo</td><td>2</td><td>nobody</td>`));
  assert.match(work, /blocked: waits for the new server<\/small><\/td><td>blocked<\/td>/);
  assert.doesNotMatch(work, /An idea dropped earlier/, 'only open items');
  assert.ok(work.indexOf(first.id) < work.indexOf(second.id), 'in the work map\'s order');
  assert.doesNotMatch(work, /<form (?!method="post" action="\/inbox\/signout")/, 'the phone does not claim or finish an item');
  assert.equal((await get('/inbox/settings')).res.status, 404, 'no page beyond the seven');

  // A phone can keep the hub on its home screen: the manifest and icons need no sign-in and say nothing private.
  const manifest = await fetch(`${h.origin}/manifest.webmanifest`);
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get('content-type'), 'application/manifest+json');
  const m = await manifest.json() as typeof MANIFEST;
  assert.equal(m.start_url, '/inbox'); assert.equal(m.display, 'standalone');
  for (const [src, size] of [['/icon-192.png', 192], ['/icon-512.png', 512], ['/icon-180.png', 180]] as const) {
    const icon = await fetch(`${h.origin}${src}`);
    assert.equal(icon.status, 200, src); assert.equal(icon.headers.get('content-type'), 'image/png');
    const png = Buffer.from(await icon.arrayBuffer());
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size, size], `${src} is ${size} pixels square`);
    if (src !== '/icon-180.png') assert.ok(m.icons.some((i) => i.src === src && i.sizes === `${size}x${size}`), `the manifest lists ${src}`);
  }
  assert.match((await get('/inbox')).res.headers.get('content-security-policy') ?? '', /manifest-src 'self'/);
  assert.equal((await fetch(`${h.origin}/icon-64.png`)).status, 404, 'only the listed icons are served');
  const out = await fetch(`${h.origin}/inbox/runs`, { redirect: 'manual' });
  assert.equal(out.headers.get('location'), '/pair', 'without a paired phone the pages are not shown');
});

/** The phone's side of Web Push: its key pair and secret, and how it reads a notification (RFC 8291), written apart from the hub's code. */
function phoneKeys(): { sub: { endpoint: string; keys: { p256dh: string; auth: string } }; read: (body: Buffer) => string } {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
  const auth = randomBytes(16);
  const mac = (k: Buffer, d: Buffer): Buffer => createHmac('sha256', k).update(d).digest();
  const read = (body: Buffer): string => {
    const salt = body.subarray(0, 16); const idlen = body[20]!; const as = body.subarray(21, 21 + idlen); const ct = body.subarray(21 + idlen);
    assert.equal(body.readUInt32BE(16), 4096); assert.equal(idlen, 65);
    const ikm = mac(mac(auth, ecdh.computeSecret(as)), Buffer.concat([Buffer.from('WebPush: info'), Buffer.from([0]), ecdh.getPublicKey(), as, Buffer.from([1])]));
    const prk = mac(salt, ikm);
    const d = createDecipheriv('aes-128-gcm', mac(prk, Buffer.from('Content-Encoding: aes128gcm\u0000\u0001')).subarray(0, 16), mac(prk, Buffer.from('Content-Encoding: nonce\u0000\u0001')).subarray(0, 12));
    d.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    assert.equal(plain[plain.length - 1], 2, 'one record, the last');
    return plain.subarray(0, plain.length - 1).toString('utf8');
  };
  return { sub: { endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(8).toString('hex')}`, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } }, read };
}

test('a phone switches notifications on from its Alerts page, and the computer\'s push reaches it encrypted, with a title and the source only', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  const http = toLocal(h.origin);
  const computer = tmp('computer');
  await remoteSignin('https://hub.test', computer, () => undefined, http, async () => { h.clock.t += 6000; });
  const { code } = await pairCode('https://hub.test', computer, http);
  const paired = await fetch(`${h.origin}/pair`, { method: 'POST', redirect: 'manual', headers: { origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` });
  const cookie = paired.headers.getSetCookie().find((c) => c.startsWith(`${PHONE_COOKIE}=`))!.split(';')[0]!;
  const session = remoteSession(computer, 'https://hub.test')!;
  const push = async (body: unknown, bearer = session): Promise<{ status: number; body: Record<string, unknown> }> => {
    const r = await http('https://hub.test/api/push', { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() as Record<string, unknown> };
  };
  const phonePost = (path: string, body: unknown, origin: string | undefined = h.origin): Promise<Response> => fetch(`${h.origin}${path}`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
  const trail = (what: string) => readAudit(auditFile(h.home)).filter((e) => e.what === what);

  // Nobody's phone has it on yet: nothing is sent, and the computer hears that no phone is listening.
  assert.deepEqual((await push({ title: 'x', source: 'qa' })).body, { phones: 0, sent: 0 });

  // The Alerts page is the one page with a script, and only the hub's own.
  const alerts = await fetch(`${h.origin}/inbox/alerts`, { headers: { cookie } });
  assert.equal(alerts.status, 200);
  assert.equal(alerts.headers.get('content-security-policy'), PUSH_CSP);
  assert.match(PUSH_CSP, /default-src 'none'; script-src 'self'; connect-src 'self'; worker-src 'self';/);
  const page = await alerts.text();
  assert.match(page, /<script src="\/push.js"><\/script>/);
  assert.doesNotMatch(page, /<script>|<script [^>]*src="(?!\/push\.js")/, 'no inline script, no other script');
  assert.match(page, /Off on this phone/);
  assert.match(page, /title and the role or job that sent it, and nothing else/);
  const key = /data-key="([\w-]+)"/.exec(page)![1]!;
  assert.equal(key, pushKeys(h.home).publicKey);
  if (process.platform !== 'win32') assert.equal(statSync(pushKeysFile(h.home)).mode & 0o777, 0o600, 'the signing key is for the hub\'s account alone');
  for (const [path, body] of [['/sw.js', SW_JS], ['/push.js', PUSH_JS]] as const) {
    const r = await fetch(`${h.origin}${path}`);
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'text/javascript; charset=utf-8'); assert.equal(await r.text(), body);
  }
  assert.match(SW_JS, /showNotification\(title, \{ body: [^}]*'From ' \+ d\.source/, 'the notification shows the title and where it came from');
  assert.doesNotMatch(SW_JS + PUSH_JS, /innerHTML|eval\(|https?:\/\//, 'the scripts write text only and call the hub only');

  // Subscribing: a form from another site is refused, and so is an endpoint that is not a known push service.
  const phone = phoneKeys();
  assert.equal((await phonePost('/inbox/push', phone.sub, 'https://evil.test')).status, 403);
  for (const [bad, why] of [
    [{ ...phone.sub, endpoint: 'https://169.254.169.254/latest' }, /not a push service/],
    [{ ...phone.sub, endpoint: 'http://fcm.googleapis.com/fcm/send/x' }, /plain https/],
    [{ ...phone.sub, endpoint: 'https://fcm.googleapis.com:8443/fcm/send/x' }, /plain https/],
    [{ ...phone.sub, endpoint: 'https://fcm.googleapis.com.evil.test/x' }, /not a push service/],
    [{ ...phone.sub, keys: { ...phone.sub.keys, p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url') } }, /P-256/],
    [{ ...phone.sub, keys: { ...phone.sub.keys, auth: 'AAAA' } }, /16 bytes/],
  ] as const) {
    const r = await phonePost('/inbox/push', bad);
    assert.equal(r.status, 400, JSON.stringify(bad)); assert.match(String((await r.json() as { error: string }).error), why);
  }
  assert.ok(trail('push on').every((e) => e.outcome === 'refused'));
  assert.equal((await phonePost('/inbox/push', phone.sub)).status, 200);
  assert.match(await (await fetch(`${h.origin}/inbox/alerts`, { headers: { cookie } })).text(), /On\. This phone is told/);
  assert.equal(trail('push on').at(-1)!.outcome, 'ok');
  assert.match(trail('push on').at(-1)!.detail!, /via fcm\.googleapis\.com$/);

  // The computer's push: only the title and the source reach the phone, encrypted, signed by the hub.
  const sent = await push({ title: 'Checkout test\nfails', source: 'qa', severity: 'high', item: 'I-0001', link: 'https://example.test/secret' });
  assert.deepEqual(sent, { status: 200, body: { phones: 1, sent: 1 } });
  const got = h.gh.pushes.at(-1)!;
  assert.equal(got.url, phone.sub.endpoint);
  assert.equal(got.headers['content-encoding'], 'aes128gcm');
  assert.equal(got.headers.ttl, '86400');
  assert.deepEqual(JSON.parse(phone.read(got.body)), { title: 'Checkout test fails', source: 'qa' });
  assert.doesNotMatch(got.body.toString('latin1'), /Checkout|qa|I-0001/, 'the push service cannot read it');
  const [, token, k] = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(got.headers.authorization!)!;
  assert.equal(k, key);
  const [head, claims, sig] = token!.split('.');
  const pub = Buffer.from(key, 'base64url');
  const verifier = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key: verifier, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig!, 'base64url')), 'signed with the hub\'s key');
  const c = JSON.parse(Buffer.from(claims!, 'base64url').toString()) as { aud: string; exp: number; sub: string };
  assert.deepEqual([c.aud, c.sub], ['https://fcm.googleapis.com', h.origin]);
  assert.ok(c.exp > h.clock.t / 1000 && c.exp <= h.clock.t / 1000 + 24 * 3600, 'the token lasts less than a day');
  assert.equal(trail('push').at(-1)!.detail, '1 of 1 phone(s)');
  assert.doesNotMatch(JSON.stringify(readAudit(auditFile(h.home))), /Checkout/, 'the audit trail does not keep what a notification said');
  assert.equal((await push({ source: 'qa' })).status, 400, 'a notification needs a title');

  // Another person's push never reaches this phone.
  h.who.id = 4;
  const other = tmp('other');
  await remoteSignin('https://hub.test', other, () => undefined, http, async () => { h.clock.t += 6000; });
  assert.deepEqual((await push({ title: 'x' }, remoteSession(other, 'https://hub.test')!)).body, { phones: 0, sent: 0 });
  // A phone cannot send notifications itself.
  const claimed = await http('https://hub.test/api/pair/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: (await pairCode('https://hub.test', computer, http)).code }) });
  const phoneToken = String((await claimed.json() as { token: string }).token);
  assert.equal((await push({ title: 'x' }, phoneToken)).status, 403);

  // A push service that fails is tried again by the computer; one that says the phone left drops the subscription.
  h.gh.pushStatus = 500;
  assert.equal((await push({ title: 'x' })).status, 502);
  h.gh.pushStatus = 410;
  assert.deepEqual((await push({ title: 'x' })).body, { phones: 1, sent: 0 });
  assert.deepEqual((await push({ title: 'x' })).body, { phones: 0, sent: 0 }, 'the gone subscription is dropped');
  h.gh.pushStatus = 201;

  // Switching off, and revoking the phone, both end it.
  assert.equal((await phonePost('/inbox/push', phone.sub)).status, 200);
  assert.equal((await phonePost('/inbox/push/off', {})).status, 200);
  assert.deepEqual((await push({ title: 'x' })).body, { phones: 0, sent: 0 });
  assert.equal((await phonePost('/inbox/push', phone.sub)).status, 200);
  assert.equal((await push({ title: 'x' })).body.phones, 1);
  for (const d of await pairedPhones('https://hub.test', computer, http)) await revokePhone('https://hub.test', computer, d.id, http);
  assert.deepEqual((await push({ title: 'x' })).body, { phones: 0, sent: 0 }, 'a revoked phone is not told');
  assert.ok(!readFileSync(pushFile(h.home), 'utf8').includes(phone.sub.endpoint), 'and its subscription is gone from the hub');
});

test('a phone subscription is checked, kept one per phone, and a notification is cleaned to a title and a source', () => {
  const home = tmp('push');
  const phone = phoneKeys();
  const ok = checkSubscription(phone.sub);
  assert.ok(!('error' in ok));
  for (const host of ['updates.push.services.mozilla.com', 'web.push.apple.com', 'wns2-by3p.notify.windows.com']) assert.ok(!('error' in checkSubscription({ ...phone.sub, endpoint: `https://${host}/x` })), host);
  for (const v of [undefined, null, 'x', { endpoint: 42 }, { ...phone.sub, endpoint: `https://fcm.googleapis.com/${'a'.repeat(1000)}` }, { ...phone.sub, endpoint: 'https://u:p@fcm.googleapis.com/x' }]) assert.ok('error' in checkSubscription(v), JSON.stringify(v)?.slice(0, 60));
  const file = pushFile(home);
  subscribe(file, 'd1', 'dev', ok as { endpoint: string; p256dh: string; auth: string }, 1);
  subscribe(file, 'd1', 'dev', { ...(ok as { endpoint: string; p256dh: string; auth: string }), endpoint: 'https://fcm.googleapis.com/2' }, 2);
  subscribe(file, 'd2', 'sam', ok as { endpoint: string; p256dh: string; auth: string }, 3);
  assert.deepEqual(subscriptionsOf(file, 'dev', ['d1']).map((x) => x.endpoint), ['https://fcm.googleapis.com/2'], 'one per phone, the newest');
  assert.deepEqual(subscriptionsOf(file, 'sam', ['d2']).map((x) => x.device), ['d2'], 'an endpoint moves to the phone that last claimed it');
  assert.deepEqual(subscriptionsOf(file, 'dev', []), [], 'only phones still paired');
  assert.deepEqual(subscriptionsOf(file, 'dev', ['d1', 'd2']).map((x) => x.device), ['d1'], 'never another person\'s phone, even if it is named');
  subscribe(file, 'd3', 'dev', { ...(ok as { endpoint: string; p256dh: string; auth: string }), endpoint: 'https://fcm.googleapis.com/2' }, 4);
  assert.deepEqual(subscriptionsOf(file, 'dev', ['d1', 'd3']).map((x) => x.device), ['d3'], 'one endpoint is told once');
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(pushPayload(`a\u0000b\u001bc${'x'.repeat(200)}`, 's'.repeat(100)), { title: `a b c${'x'.repeat(MAX_TITLE - 5)}`, source: 's'.repeat(MAX_SOURCE) });
  assert.deepEqual(pushPayload('t', undefined), { title: 't', source: 'OneCrew OS' });
  assert.equal(pushPayload('  ', 'qa'), undefined);
  assert.equal(pushPayload(42, 'qa'), undefined);
  const keys = pushKeys(home);
  assert.deepEqual(pushKeys(home), keys, 'made once');
  assert.equal(Buffer.from(keys.publicKey, 'base64url').length, 65);
  // Two pushes of the same text never look alike to the push service.
  const a = encryptFor(Buffer.from('same'), phone.sub.keys.p256dh, phone.sub.keys.auth);
  const b = encryptFor(Buffer.from('same'), phone.sub.keys.p256dh, phone.sub.keys.auth);
  assert.notDeepEqual(a, b);
  assert.equal(phone.read(a), 'same'); assert.equal(phone.read(b), 'same');
});

test('a wider scope on a computer reads the person\'s other workspaces from the hub, placed by the hub from their repositories (#254)', async (t) => {
  const h = await hub(); t.after(() => h.server.close());
  const http = toLocal(h.origin);
  const advance = async (): Promise<void> => { h.clock.t += 6000; };
  // This computer works in shop-api, in the company the hub keeps.
  spawnSync('git', ['init', '-q'], { cwd: h.root });
  spawnSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/shop-api.git'], { cwd: h.root });
  const dev = tmp('dev');
  assert.equal(await remoteSignin('https://hub.test', dev, () => undefined, http, advance), 'dev');
  const base = buildInboxSummary(inboxWorkspace(), 'x', h.clock.t);
  assert.ok(base.spend.length >= 1, 'a summary carries each role\'s spend this month');
  for (const [workspace, repo] of [['payroll-ws', 'acme/payroll'], ['loose', undefined]] as const) {
    await sendInbox('https://hub.test', { ...base, workspace, ...(repo ? { repo } : {}) }, dev, http);
  }
  // This workspace's own summary goes with its report, carrying the repository the hub places it by.
  assert.equal(await hubCommand(['report', '--to', 'https://hub.test'], h.root, () => undefined, dev, { http }), 0);
  const raw = (await (await fetch(`${h.origin}/api/inbox`, { headers: { authorization: `Bearer ${remoteSession(dev, 'https://hub.test')}` } })).json()) as { workspaces: { workspace: string; repo?: string; chain: string[] }[] };
  assert.deepEqual(Object.fromEntries(raw.workspaces.map((x) => [x.workspace, x.chain])), {
    [basename(h.root)]: ['project:shop-api', 'product:shop', 'department:eng', 'company'],
    loose: ['company'],
    'payroll-ws': ['project:payroll', 'product:shop', 'department:eng', 'company'],
  });
  assert.equal(raw.workspaces.find((x) => x.workspace === 'payroll-ws')!.repo, 'acme/payroll');

  setHubAddress('https://hub.test', dev);
  setCurrentScope(h.root, 'product:shop', dev);
  const w = (await wideFor(h.root, dev, http))!;
  assert.deepEqual(w.workspaces.map((x) => x.workspace), ['payroll-ws'], 'this workspace comes from the computer itself, and loose sits under the company only');
  assert.equal(w.workspaces[0]!.items.length, base.items.length);
  setCurrentScope(h.root, 'company', dev);
  assert.deepEqual((await wideFor(h.root, dev, http))!.workspaces.map((x) => x.workspace), ['loose', 'payroll-ws']);
});
