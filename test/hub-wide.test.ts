// A wider scope across workspaces (#254): when the chosen scope reaches past this workspace, the terminal and the local
// web add the person's other workspaces from the hub, placed in the scope tree by the hub, read only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { switchCommand } from '../src/core/company/scopes-cli.ts';
import { addRepo, addUnit, setCurrentScope } from '../src/core/company/scopes.ts';
import { sanitizeInbox } from '../src/core/hub/inbox.ts';
import type { Http } from '../src/core/hub/signin.ts';
import { hubAddress, hubAddressFile, setHubAddress } from '../src/core/hub/client.ts';
import { wideFor, wideItems, wideSpend } from '../src/core/hub/wide.ts';
import { runRepo, type RepoIO } from '../src/core/repo/commands.ts';
import { inboxCommand, roleCommand } from '../src/core/roles/cli.ts';
import { rolePagesApi } from '../src/web/pages.ts';

const HUB = 'https://hub.acme.test';
const dir = (p: string): string => mkdtempSync(join(tmpdir(), p));

/** A workspace of project portal-web, in a company with a second project, billing, under the same product. */
function workspace(): { root: string; home: string } {
  const root = dir('crew-wide-');
  spawnSync('git', ['init', '-q'], { cwd: root });
  spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/portal-web.git'], { cwd: root });
  addUnit(root, 'department', 'eng', {});
  addUnit(root, 'product', 'portal', { parent: 'eng' });
  addUnit(root, 'project', 'portal-web', { parent: 'portal' });
  addUnit(root, 'project', 'billing', { parent: 'portal' });
  addRepo(root, 'portal-web', 'acme/portal-web');
  addRepo(root, 'billing', 'acme/billing');
  return { root, home: dir('crew-wide-home-') };
}

const signedIn = (home: string): void => {
  setHubAddress(HUB, home);
  mkdirSync(join(home, 'hub', 'remote'), { recursive: true });
  writeFileSync(join(home, 'hub', 'remote', 'hub.acme.test.session'), 'S1');
};

const BILLING = ['project:billing', 'product:portal', 'department:eng', 'company'];
const summary = (workspace: string, repo: string | undefined, chain: string[], at: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: 1, workspace, ...(repo ? { repo } : {}), at, chain,
  items: [
    { id: `${workspace}-1`, kind: 'review', role: 'security', title: `${workspace} open port`, severity: 'medium', status: 'open', version: 1, createdAt: 10 },
    { id: `${workspace}-2`, kind: 'notify', role: 'team-lead', title: `${workspace} done note`, severity: 'critical', status: 'done', version: 1, createdAt: 20 },
    { id: `${workspace}-3`, kind: 'notify', role: 'team-lead', title: `${workspace} failed write`, severity: 'high', status: 'failed', version: 1, createdAt: 5 },
  ],
  briefings: [{ id: `${workspace}-b`, role: 'team-lead', title: `${workspace} briefing`, lines: ['line one'], at: 50, read: false }],
  roles: [], jobs: [], connections: [], projects: [],
  runs: [{ at: Date.UTC(2026, 11, 16, 8), role: 'security', trigger: 'schedule', outcome: 'ok', findings: 2, spent: 0.25 }],
  spend: [{ role: 'security', month: '2026-12', spent: 1.5, budget: 10, runs: 3, ok: 2, failed: 1, refused: 0 }, { role: 'idle', month: '2026-12', spent: 0, budget: 5, runs: 0, ok: 0, failed: 0, refused: 0 }],
  work: [{ id: 'T-9', title: `${workspace} ship invoices`, status: 'in-progress', priority: 1, heldBy: 'sam', waitsOn: ['T-2'], due: '2026-12-20', blocked: 'needs keys' }],
  ...extra,
});

/** The hub's answer: the billing workspace, this workspace itself, one outside the scope, and some it must refuse. */
function hub(root: string, seen: { auth?: string; url?: string } = {}): Http {
  const own = basename(root);
  const workspaces = [
    summary('billing-ws', 'acme/billing', BILLING, '2026-12-16T08:00:00.000Z'),
    summary(own, 'acme/portal-web', ['project:portal-web', 'product:portal', 'department:eng', 'company'], '2026-12-16T07:00:00.000Z'),
    summary('sales-ws', undefined, ['company'], '2026-12-16T06:00:00.000Z'),
    { ...summary('broken', 'acme/billing', BILLING, '2026-12-16T05:00:00.000Z'), version: 2 },
    summary('twisted', 'acme/billing', ['product:portal; rm', 7] as unknown as string[], '2026-12-16T05:00:00.000Z'),
    'not a summary',
  ];
  return async (url, init) => {
    seen.url = url; seen.auth = init.headers.authorization;
    return { status: 200, json: async () => ({ who: 'dev', workspaces }) };
  };
}

test('the hub address is kept for the person, https only, and off forgets it', () => {
  const home = dir('crew-wide-addr-');
  assert.equal(hubAddress(home), undefined);
  assert.equal(setHubAddress('https://hub.acme.test/some/page', home), HUB);
  assert.equal(hubAddress(home), HUB);
  if (process.platform !== 'win32') assert.equal(statSync(hubAddressFile(home)).mode & 0o777, 0o600);
  assert.throws(() => setHubAddress('http://hub.acme.test', home), /https only/);
  assert.equal(hubAddress(home), HUB, 'a refused address changes nothing');
  writeFileSync(hubAddressFile(home), 'http://evil.test\n');
  assert.equal(hubAddress(home), undefined, 'a file edited to plain http is not used');
  setHubAddress(HUB, home);
  assert.equal(setHubAddress('off', home), undefined);
  assert.equal(existsSync(hubAddressFile(home)), false);
});

test('onecrew scope hub shows, sets and forgets the address, and says when to sign in', () => {
  const { root, home } = workspace();
  const out: string[] = [];
  assert.equal(switchCommand(['hub'], root, (l) => out.push(l), home), 0);
  assert.match(out.pop()!, /No hub is set/);
  assert.equal(switchCommand(['hub', HUB], root, (l) => out.push(l), home), 0);
  assert.match(out.pop()!, /reads other workspaces from https:\/\/hub\.acme\.test\. Sign in with onecrew hub signin --hub https:\/\/hub\.acme\.test/);
  signedIn(home);
  switchCommand(['hub', HUB], root, (l) => out.push(l), home);
  assert.doesNotMatch(out.pop()!, /Sign in/, 'no sign-in hint once signed in');
  switchCommand(['hub'], root, (l) => out.push(l), home);
  assert.match(out.pop()!, /reads other workspaces from https:\/\/hub\.acme\.test\./);
  assert.equal(switchCommand(['hub', 'http://hub.acme.test'], root, (l) => out.push(l), home), 1);
  assert.equal(switchCommand(['hub', 'off'], root, (l) => out.push(l), home), 0);
  assert.match(out.pop()!, /forgotten/);
  assert.equal(hubAddress(home), undefined);
});

test('this workspace\'s own project reads nothing from the hub', async () => {
  const { root, home } = workspace();
  signedIn(home);
  let called = false;
  assert.equal(await wideFor(root, home, async () => { called = true; throw new Error('no'); }), undefined);
  assert.equal(called, false);
});

test('a wider scope takes the other workspaces the hub placed in it, never this one, and refuses what does not check out', async () => {
  const { root, home } = workspace();
  signedIn(home);
  const seen: { auth?: string; url?: string } = {};
  setCurrentScope(root, 'product:portal', home);
  const w = (await wideFor(root, home, hub(root, seen)))!;
  assert.equal(seen.url, `${HUB}/api/inbox`);
  assert.equal(seen.auth, 'Bearer S1');
  assert.equal(w.here, true);
  assert.equal(w.from, HUB);
  assert.deepEqual(w.workspaces.map((x) => x.workspace), ['billing-ws'], 'this workspace, one outside the scope, a bad summary and a bad chain are left out');
  assert.deepEqual(w.workspaces[0]!.chain, BILLING);
  assert.equal(w.workspaces[0]!.repo, 'acme/billing');
  assert.match(w.note, /^Showing product:portal: this workspace's records; 1 other workspace\(s\) from https:\/\/hub\.acme\.test, sent at 2026-12-16 08:00 UTC\. Items from another workspace are answered there or on your phone\.$/);

  setCurrentScope(root, 'company', home);
  const all = (await wideFor(root, home, hub(root)))!;
  assert.deepEqual(all.workspaces.map((x) => x.workspace), ['billing-ws', 'sales-ws']);
  assert.match(all.note, /2 other workspace\(s\) .* sent between 2026-12-16 06:00 UTC and 2026-12-16 08:00 UTC/);

  setCurrentScope(root, 'project:billing', home);
  const out = (await wideFor(root, home, hub(root)))!;
  assert.equal(out.here, false);
  assert.match(out.note, /^Scope project:billing does not include this workspace; 1 other workspace\(s\) from .* onecrew scope \.\. goes back\.$/);
});

test('a workspace with the same folder name but another repository is not mistaken for this one', async () => {
  const { root, home } = workspace();
  signedIn(home);
  setCurrentScope(root, 'company', home);
  const twin = summary(basename(root), 'acme/billing', BILLING, '2026-12-16T08:00:00.000Z');
  const w = (await wideFor(root, home, async () => ({ status: 200, json: async () => ({ workspaces: [twin] }) })))!;
  assert.deepEqual(w.workspaces.map((x) => x.repo), ['acme/billing']);
});

test('without an address, a sign-in or a reachable hub, the note says what to do and nothing is shown', async () => {
  const { root, home } = workspace();
  setCurrentScope(root, 'project:billing', home);
  const none = (await wideFor(root, home, hub(root)))!;
  assert.deepEqual(none.workspaces, []);
  assert.equal(none.from, undefined);
  assert.match(none.note, /onecrew scope hub https:\/\/<address>, then onecrew hub signin --hub <address>\. onecrew scope \.\. goes back\.$/);
  setHubAddress(HUB, home);
  assert.match((await wideFor(root, home, hub(root)))!.note, /sign in with onecrew hub signin --hub https:\/\/hub\.acme\.test\./);
  signedIn(home);
  const down = (await wideFor(root, home, async () => { throw new Error('connect ECONNREFUSED'); }))!;
  assert.match(down.note, /https:\/\/hub\.acme\.test could not be read: connect ECONNREFUSED\./);
  assert.deepEqual(down.workspaces, []);
  const ended = (await wideFor(root, home, async () => ({ status: 401, json: async () => ({}) })))!;
  assert.match(ended.note, /your session on https:\/\/hub\.acme\.test ended/);
  assert.equal(existsSync(join(home, 'hub', 'remote', 'hub.acme.test.session')), false, 'an ended session is dropped');
  setCurrentScope(root, 'product:portal', home);
  assert.match((await wideFor(root, home, hub(root)))!.note, /^Showing product:portal: this workspace's records\. /);
});

test('a scope chain from the hub keeps only scope names', async () => {
  const { root, home } = workspace();
  signedIn(home);
  setCurrentScope(root, 'company', home);
  const odd = summary('odd', 'acme/billing', ['company', 'product:portal; rm', 'project:../x', 7] as unknown as string[], '2026-12-16T08:00:00.000Z');
  const w = (await wideFor(root, home, async () => ({ status: 200, json: async () => ({ workspaces: [odd] }) })))!;
  assert.deepEqual(w.workspaces.map((x) => x.chain), [['company']]);
});

test('items, spend and the summary fields add up across workspaces', async () => {
  const { root, home } = workspace();
  signedIn(home);
  setCurrentScope(root, 'company', home);
  const w = (await wideFor(root, home, hub(root)))!;
  assert.deepEqual(wideItems(w).map((i) => i.id), ['billing-ws-3', 'sales-ws-3', 'billing-ws-1', 'sales-ws-1'], 'open or failed, most severe first, newest first');
  assert.deepEqual(wideItems(w, true).map((i) => i.id).slice(0, 2), ['billing-ws-2', 'sales-ws-2'], '--all adds the answered ones');
  assert.deepEqual(Object.keys(wideItems(w)[0]!).sort(), ['at', 'id', 'kind', 'role', 'severity', 'status', 'title', 'workspace']);
  const s = wideSpend(w);
  assert.equal(s.rows.length, 4);
  assert.deepEqual(s.byRole, [{ role: 'security', spent: 3, runs: 6, ok: 4, failed: 2, refused: 0 }, { role: 'idle', spent: 0, runs: 0, ok: 0, failed: 0, refused: 0 }]);
  const clean = sanitizeInbox({ ...summary('x', 'not a repo', [], '2026-12-16T08:00:00.000Z'), spend: [{ role: 'r', month: 'May', spent: -1, budget: 'x', runs: 2, ok: 1, failed: 1, refused: 0, extra: 1 }, { role: '../x' }] });
  assert.equal(clean.repo, undefined);
  assert.deepEqual(clean.spend, [{ role: 'r', month: '', spent: 0, budget: 0, runs: 2, ok: 1, failed: 1, refused: 0 }]);
  assert.deepEqual(sanitizeInbox({ ...summary('x', undefined, [], '2026-12-16T08:00:00.000Z'), spend: undefined }).spend, [], 'an older summary has no spend');
});

test('the terminal Inbox, role runs, spend and work list add the other workspaces, and JSON stays this workspace\'s own', async () => {
  const { root, home } = workspace();
  signedIn(home);
  const http = hub(root);
  const run = async (f: (out: (l: string) => void) => Promise<number>): Promise<string> => { const lines: string[] = []; assert.equal(await f((l) => lines.push(l)), 0); return lines.join('\n'); };

  setCurrentScope(root, 'project:billing', home);
  const inbox = await run((out) => inboxCommand(['list'], root, out, { home, http }));
  assert.match(inbox, /^Scope project:billing does not include this workspace/);
  assert.match(inbox, /billing-ws\/billing-ws-3 +high +notify +team-lead +billing-ws failed write {2}\(failed\)/);
  assert.match(inbox, /billing-ws\/billing-ws-1 +medium +review +security +billing-ws open port$/m);
  assert.doesNotMatch(inbox, /done note|This workspace|sales-ws/);
  assert.match(await run((out) => inboxCommand(['list', '--all'], root, out, { home, http })), /billing-ws done note {2}\(done\)/);
  assert.equal(await run((out) => inboxCommand(['list', '--json'], root, out, { home, http })), '[]');
  const toRole = await run((out) => inboxCommand(['list', '--role', 'team-lead'], root, out, { home, http }));
  assert.doesNotMatch(toRole, /billing-ws\//, 'notes to one role are this workspace\'s own');
  assert.match(toRole, /Nothing waits for you in project:billing\./);

  const runs = await run((out) => roleCommand(['runs'], root, out, { home, http }));
  assert.match(runs, /2026-12-16T08:00 {2}billing-ws\/security +schedule ok +2 findings/);
  assert.doesNotMatch(runs, /This workspace|no role/, 'outside the scope, this workspace\'s own runs are not shown');
  const spend = await run((out) => roleCommand(['spend'], root, out, { home, http }));
  assert.match(spend, /billing-ws\/security +\$ +1\.50 of \$10 +3 runs: 2 ok, 1 failed, 0 held by the budget/);
  assert.doesNotMatch(spend, /idle/, 'a role that did not run is left out');
  assert.match(spend, /Across 1 workspace\(s\), by role: security \$1\.50 \(3 runs\)/);

  const io = (lines: string[], json = false): RepoIO => ({ call: (async () => []) as RepoIO['call'], out: (l) => lines.push(l), json, ask: null, who: { kind: 'human', name: 'dev' } as RepoIO['who'], cwd: root, wide: () => wideFor(root, home, http) });
  const work: string[] = [];
  assert.equal(await runRepo(['work', 'list'], io(work)), 0);
  assert.match(work.join('\n'), /billing-ws\/T-9 +in-progress P1 {2}billing-ws ship invoices {2}\(held by sam\) {2}after T-2 {2}due 2026-12-20 {2}blocked: needs keys/);
  assert.doesNotMatch(work.join('\n'), /This workspace/);
  const nobody = dir('crew-wide-nobody-');
  setCurrentScope(root, 'project:billing', nobody);
  const bare: string[] = [];
  assert.equal(await runRepo(['work', 'list'], { ...io(bare), wide: () => wideFor(root, nobody, http) }), 0);
  assert.match(bare.join('\n'), /onecrew scope hub https:\/\/<address>[\s\S]*\nnothing open in project:billing\.$/);

  setCurrentScope(root, 'product:portal', home);
  const wider = await run((out) => inboxCommand(['list'], root, out, { home, http }));
  assert.match(wider, /^Showing product:portal: this workspace's records; 1 other workspace/);
  assert.match(wider, /billing-ws\/billing-ws-1[\s\S]*This workspace:\n.*The Inbox is empty/);
  assert.match(await run((out) => roleCommand(['runs'], root, out, { home, http })), /billing-ws\/security[\s\S]*This workspace:\nno role/);
  const lines: string[] = [];
  await runRepo(['work', 'list'], io(lines));
  assert.match(lines.join('\n'), /billing-ws\/T-9[\s\S]*This workspace:\nnothing open\./);

  setCurrentScope(root, 'project:portal-web', home);
  const own = await run((out) => inboxCommand(['list'], root, out, { home, http: async () => { throw new Error('the hub is not asked'); } }));
  assert.doesNotMatch(own, /hub|billing/);
});

test('the web pages add the other workspaces under the hub, read only', async () => {
  const { root, home } = workspace();
  signedIn(home);
  const api = rolePagesApi({ root, home }, undefined, hub(root));
  setCurrentScope(root, 'project:billing', home);
  const inbox = await api.endpoints.inbox!(new URLSearchParams()) as { items: unknown[]; note: string; hub: { from: string; items: { workspace: string; id: string }[] } };
  assert.deepEqual(inbox.items, []);
  assert.match(inbox.note, /does not include this workspace/);
  assert.equal(inbox.hub.from, HUB);
  assert.deepEqual(inbox.hub.items.map((i) => `${i.workspace}/${i.id}`), ['billing-ws/billing-ws-3', 'billing-ws/billing-ws-1']);
  assert.equal((await api.endpoints.inbox!(new URLSearchParams('all=1')) as { hub: { items: unknown[] } }).hub.items.length, 3);
  assert.deepEqual((await api.endpoints.inbox!(new URLSearchParams('role=team-lead')) as { hub: { items: unknown[] } }).hub.items, []);
  const b = await api.endpoints.briefings!(new URLSearchParams()) as { briefings: unknown[]; hub: { briefings: { workspace: string; title: string }[] } };
  assert.deepEqual(b.briefings, []);
  assert.deepEqual(b.hub.briefings.map((x) => `${x.workspace}: ${x.title}`), ['billing-ws: billing-ws briefing']);
  const r = await api.endpoints.roleruns!(new URLSearchParams()) as { runs: unknown[]; spend: unknown[]; hub: { runs: { workspace: string }[]; spend: { byRole: { role: string; spent: number }[] } } };
  assert.deepEqual([r.runs, r.spend], [[], []]);
  assert.deepEqual(r.hub.runs.map((x) => x.workspace), ['billing-ws']);
  assert.equal(r.hub.spend.byRole[0]!.spent, 1.5);

  setCurrentScope(root, 'project:portal-web', home);
  const own = await api.endpoints.inbox!(new URLSearchParams()) as Record<string, unknown>;
  assert.equal('hub' in own, false);
  assert.equal('note' in own, false);
  const nobody = dir('crew-wide-nobody-');
  const unsigned = rolePagesApi({ root, home: nobody }, undefined, hub(root));
  setCurrentScope(root, 'project:billing', nobody);
  assert.match((await unsigned.endpoints.inbox!(new URLSearchParams()) as { note: string }).note, /onecrew scope hub/);
  assert.equal('hub' in (await unsigned.endpoints.inbox!(new URLSearchParams()) as Record<string, unknown>), false, 'no hub field without a hub');
  assert.ok(readFileSync(join(root, '.git', 'config'), 'utf8').includes('acme/portal-web'));
});
