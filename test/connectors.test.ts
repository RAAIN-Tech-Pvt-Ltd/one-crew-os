/** One connector contract, kept by Google Drive and Slack: a person reaches only what the tool lets them, and it is in the trail (#178). */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee, setContact } from '../src/core/company/people.ts';
import { connectorCommand } from '../src/core/connectors/cli.ts';
import { add, auditOf, changes, CLOSED, FORBIDDEN, items, places, read, type Connector, type Person, type Use } from '../src/core/connectors/connector.ts';
import { driveConnector } from '../src/core/connectors/drive.ts';
import { slackConnector } from '../src/core/connectors/slack.ts';
import { setUp } from '../src/core/drive/company-drive.ts';
import { expand } from '../src/core/drive/layout.ts';
import { StandInDrive } from '../src/core/drive/standin.ts';
import { readAudit, verifyAudit } from '../src/core/hub/audit.ts';
import { memorySecrets } from './fixtures/secrets.ts';

const NOW = Date.parse('2027-01-04T09:00:00Z');
const person = (id: string, department: string, authority: Person['authority'], slack: string): Person => ({ id, email: `${id}@acme.test`, department, authority, status: 'active', contact: { slack } });
const dana = person('dana', 'HR', 'department_lead', 'U0DANA000'), eli = person('eli', 'Engineering', 'employee', 'U0ELI0000');
const dir = (): string => mkdtempSync(join(tmpdir(), 'connect-'));

/** A Slack with a public channel, a private one with dana in it, a guest and a direct message. Every call is kept. */
function slackStandIn() {
  const calls: string[] = [], ts = (h: number): string => `${NOW / 1000 - h * 3600}.000100`;
  const channels = [{ id: 'C0GENERAL', name: 'general', members: ['U0DANA000', 'U0ELI0000'] }, { id: 'G0SALARY0', name: 'salaries', is_private: true, members: ['U0DANA000'] }, { id: 'D0DIRECT0', name: '', is_im: true, members: ['U0ELI0000'] }];
  const said: Record<string, { type: string; ts: string; user: string; text: string; subtype?: string; latest_reply?: string }[]> = {
    C0GENERAL: [{ type: 'message', ts: ts(1), user: 'U0ELI0000', text: 'The build is green' }, { type: 'message', ts: ts(2), user: 'U0ELI0000', text: 'joined', subtype: 'channel_join' }, { type: 'message', ts: ts(90), user: 'U0DANA000', text: 'Old, answered today', latest_reply: ts(3) }, { type: 'message', ts: ts(99), user: 'U0DANA000', text: 'Old' }],
    G0SALARY0: [{ type: 'message', ts: ts(1), user: 'U0DANA000', text: 'Raises for March' }],
  };
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const method = url.split('/').at(-1)!, p = init.body as URLSearchParams, c = channels.find((x) => x.id === p.get('channel'));
    calls.push(method);
    const answer = ({
      'conversations.list': () => ({ ok: true, channels: channels.filter((x) => !x.is_private && !x.is_im) }),
      'users.conversations': () => ({ ok: true, channels: channels.filter((x) => !x.is_im && x.members.includes(p.get('user')!)) }),
      'conversations.info': () => (c ? { ok: true, channel: c } : { ok: false, error: 'channel_not_found' }),
      'conversations.members': () => ({ ok: true, members: c!.members }),
      'conversations.history': () => ({ ok: true, messages: said[c!.id] ?? [] }),
      'conversations.replies': () => ({ ok: true, messages: (said[c!.id] ?? []).filter((m) => m.ts === p.get('ts')) }),
      'users.info': () => ({ ok: true, user: { id: p.get('user'), is_restricted: p.get('user') === 'U0GUEST00', deleted: p.get('user') === 'U0GONE000' } }),
      'chat.postMessage': () => ({ ok: true, ts: ts(0), body: calls.push(String(p.get('text'))) }),
    } as Record<string, () => object>)[method]!();
    return new Response(JSON.stringify(answer));
  };
  return { connector: slackConnector('xoxb-1', fetch), fetch, calls, channels };
}
async function drive() {
  const api = new StandInDrive(undefined, [{ type: 'domain', role: 'writer', domain: 'acme.test' }]), layout = expand([dana, eli]);
  const { config } = await setUp(api, layout, { version: 1, backend: 'stand-in', folders: {} }, api.root().id);
  await api.create(config.folders['company/knowledge']!, 'Handbook', 'text/plain', { text: 'How we work', type: 'text/plain' });
  await api.create(config.folders['hr/contracts']!, 'Contract eli', 'text/plain', { text: 'secret', type: 'text/plain' });
  return { connector: driveConnector(api, layout, config), open: config.folders['company/knowledge']!, closed: config.folders['hr/contracts']! };
}

/** What every connector keeps, whichever tool it is. */
async function keepsTheContract(c: Connector, o: { open: string; closed: string; closedWord: RegExp }): Promise<void> {
  const root = dir(), home = dir(), as = (p: Person): Use => ({ root, home, connector: c, as: p, now: NOW });
  const mine = await places(as(eli)), hers = await places(as(dana));
  assert.ok(mine.some((p) => p.id === o.open) && !mine.some((p) => p.id === o.closed), 'a closed place is not named');
  assert.ok(hers.some((p) => p.id === o.closed), 'whoever may open it finds it');
  const [first] = await items(as(eli), o.open);
  assert.ok((await read(as(eli), first!.id)).length > 0);
  const [secret] = await items(as(dana), o.closed);
  assert.match(await read(as(dana), secret!.id), o.closedWord);
  for (const id of [o.closed, secret!.id, 'nothing-like-it']) await assert.rejects(items(as(eli), id), { message: CLOSED }, 'closed and missing read the same');
  await assert.rejects(read(as(eli), secret!.id), { message: CLOSED });
  await assert.rejects(add(as(eli), o.closed, { text: 'hello' }), { message: CLOSED });
  assert.deepEqual(await places(as({ ...eli, status: 'offboarded' })), []);
  await assert.rejects(items(as({ ...eli, status: 'offboarded' }), o.open), { message: CLOSED });
  const made = await add(as(eli), o.open, { text: 'A note' });
  assert.equal(made.place, o.open);
  const trail = readAudit(auditOf(root, home));
  assert.ok(verifyAudit(auditOf(root, home)).ok);
  assert.ok(trail.some((e) => e.who === 'eli' && e.what === 'read' && e.outcome === 'refused' && e.scope === `${c.id}:${secret!.id}`));
  assert.ok(trail.some((e) => e.who === 'eli' && e.what === 'written' && e.outcome === 'ok'));
  assert.ok(!JSON.stringify(trail).match(o.closedWord), 'the trail says what was opened, never what is in it');
  const names = [...Object.keys(c), ...Object.getOwnPropertyNames(Object.getPrototypeOf(c) as object)].map((n) => n.toLowerCase());
  for (const f of FORBIDDEN) assert.ok(!names.includes(f), `${c.id} has no ${f}`);
}

test('Google Drive keeps the contract', async () => {
  const { connector, ...o } = await drive();
  await keepsTheContract(connector, { ...o, closedWord: /secret/ });
});

test('Google Drive: what changed since a time, only where the person may look', async () => {
  const d = await drive();
  const u: Use = { root: dir(), home: dir(), connector: d.connector, as: eli };
  assert.deepEqual((await changes(u, Date.now() - 60_000)).map((r) => r.name), ['Handbook']);
  assert.deepEqual(await changes(u, Date.now() + 60_000), []);
});

test('Slack keeps the contract', async () => keepsTheContract(slackStandIn().connector, { open: 'C0GENERAL', closed: 'G0SALARY0', closedWord: /Raises for March/ }));

test('Slack: guests see only their own channels, direct messages are closed, and a change of members counts at once', async () => {
  const s = slackStandIn(), u = (p: Person): Use => ({ root: dir(), home: dir(), connector: s.connector, as: p, now: NOW });
  const guest = person('gus', 'Sales', 'employee', 'U0GUEST00');
  assert.deepEqual(await places(u(guest)), []);
  await assert.rejects(items(u(guest), 'C0GENERAL'), { message: CLOSED });
  await assert.rejects(items(u(eli), 'D0DIRECT0'), { message: CLOSED });
  assert.deepEqual(await places(u(person('gone', 'Sales', 'employee', 'U0GONE000'))), []);
  assert.deepEqual(await places(u({ ...eli, contact: {} })), [], 'someone whose Slack id is not known sees nothing');
  s.channels[1]!.members.push('U0ELI0000');
  assert.equal((await items(u(eli), 'G0SALARY0')).length, 1);
  s.channels[1]!.members.pop();
  await assert.rejects(items(u(eli), 'G0SALARY0'), { message: CLOSED });
  assert.deepEqual((await changes(u(eli), NOW - 24 * 3_600_000)).map((r) => r.name), ['The build is green', 'Old, answered today'], 'a new reply is a change too');
});

test('a tool nobody allowed is never called, and only an owner or administrator allows one', async () => {
  const root = dir(), home = dir(), s = slackStandIn(), lines: string[] = [], secrets = memorySecrets({ SLACK_READ: 'xoxb-1' });
  addEmployee(root, { id: 'olive', githubId: 1, login: 'olive', email: 'olive@acme.test', department: 'Management', position: 'x', authority: 'company_owner' });
  addEmployee(root, { id: 'eli', githubId: 2, login: 'eli', email: 'eli@acme.test', department: 'Engineering', position: 'x', authority: 'employee' });
  setContact(root, 'eli', { slack: 'U0ELI0000' });
  const run = async (...a: string[]) => { lines.length = 0; const code = await connectorCommand(a, root, { out: (l) => lines.push(l), home, env: {}, fetch: s.fetch, secrets, now: NOW }); return { code, text: lines.join('\n') }; };
  assert.match((await run('places', 'slack', '--as', 'eli')).text, /not connected: a company owner allows it/);
  assert.match((await run('connect', 'slack', '--secret-env', 'SLACK_READ', '--as', 'eli')).text, /refused: only company_owner or system_administrator/);
  assert.equal(s.calls.length, 0);
  assert.match((await run('connect', 'slack', '--secret-env', 'SLACK_READ', '--as', 'olive')).text, /needs only these bot scopes: channels:read/);
  assert.match((await run('places', 'slack', '--as', 'eli')).text, /C0GENERAL\s+general/);
  assert.match((await run('add', 'slack', 'C0GENERAL', 'Done <!channel>', '--as', 'eli')).text, /Nothing was written/);
  assert.match((await run('add', 'slack', 'C0GENERAL', 'Done <!channel>', '--as', 'eli', '--yes')).text, /Written: C0GENERAL:/);
  assert.ok(s.calls.includes('Done &lt;!channel&gt;\n\nFrom eli, sent with OneCrew OS'), 'the words cannot call everyone');
  assert.match((await run('audit')).text, /eli\s+connected\s+slack\s+refused[\s\S]*olive\s+connected\s+slack\s+ok[\s\S]*eli\s+written/);
  await run('disconnect', 'slack', '--as', 'olive');
  const before = s.calls.length;
  assert.equal((await run('places', 'slack', '--as', 'eli')).code, 1);
  assert.equal(s.calls.length, before);
});
