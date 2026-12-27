// The company Drive: one layout every company gets, access from the employee registry and the Drive's own
// sharing, read fresh at every check, a stand-in Drive to build against, and no way to delete or move anything.
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee, setStatus } from '../src/core/company/people.ts';
import { FOLDER, FORBIDDEN, SHEET } from '../src/core/drive/api.ts';
import { index, mayOpen, passes, type Person } from '../src/core/drive/access.ts';
import { csv, setUp, writeSheet } from '../src/core/drive/company-drive.ts';
import { driveCommand } from '../src/core/drive/cli.ts';
import { assertion, GoogleDrive } from '../src/core/drive/google.ts';
import { expand, LAYOUT, readConfig, type DriveConfig } from '../src/core/drive/layout.ts';
import { StandInDrive } from '../src/core/drive/standin.ts';

const person = (id: string, department: string, authority: Person['authority'] = 'employee'): Person => ({ id, email: `${id}@acme.test`, department, authority, status: 'active' });
const dana = person('dana', 'HR', 'department_lead');
const eli = person('eli', 'Engineering');
const owner = person('olu', 'Operations', 'company_owner');
const people = [dana, eli, owner];

async function company() {
  const api = new StandInDrive(undefined, [{ type: 'domain', role: 'writer', domain: 'acme.test' }]);
  const layout = expand(people);
  const { config } = await setUp(api, layout, { version: 1, backend: 'stand-in', folders: {} }, api.root().id);
  return { api, layout, config };
}

test('the layout gives every record kind a folder, and the sensitive ones only to the people who need them', () => {
  const keys = LAYOUT.map((e) => e.key);
  for (const k of ['company/knowledge', 'company/legal', 'company/policies', 'hr/employees/{employee}', 'hr/onboarding', 'hr/contracts', 'hr/timeclock', 'finance/payroll', 'departments/{department}']) assert.ok(keys.includes(k), k);
  const layout = expand(people);
  const at = (k: string) => layout.find((e) => e.key === k)!;
  assert.ok(passes(at('company/knowledge').read, eli));
  assert.ok(!passes(at('hr/contracts').read, eli), 'an engineer does not open contracts');
  assert.ok(passes(at('hr/contracts').read, dana), 'the HR lead does');
  assert.ok(!passes(at('company/legal').read, dana), 'legal papers are for the owner and the auditor');
  assert.ok(passes(at('company/legal').read, owner));
  assert.ok(passes(at('hr/employees/eli').read, eli, 'eli'), 'a person reads their own record folder');
  assert.ok(!passes(at('hr/employees/dana').read, eli, 'dana'), 'and not someone else’s');
  assert.ok(!passes(at('hr/employees/eli').write, eli, 'eli'), 'and cannot change it');
  assert.ok(passes(at('departments/engineering').write, eli) && !passes(at('departments/engineering').read, dana), 'a department works in its own folder');
  assert.ok(!passes(at('finance/payroll').read, person('sys', 'IT', 'system_administrator')), 'a system administrator does not read payroll');
  assert.ok(!passes(at('company/knowledge').read, { ...eli, status: 'offboarded' }), 'someone offboarded opens nothing');
});

test('a restricted document never reaches an employee who may not read it, and does reach one who may', async () => {
  const { api, layout, config } = await company();
  const contract = await api.create(config.folders['hr/contracts']!, 'Contract - Eli.pdf', 'application/pdf', { text: 'salary', type: 'application/pdf' });
  const guide = await api.create(config.folders['company/knowledge']!, 'How we ship', 'text/plain', { text: 'ship it', type: 'text/plain' });
  const forEli = (await index(api, layout, config, eli)).map((x) => x.file.id);
  const forDana = (await index(api, layout, config, dana)).map((x) => x.file.id);
  assert.ok(forEli.includes(guide.id) && !forEli.includes(contract.id));
  assert.ok(forDana.includes(guide.id) && forDana.includes(contract.id));
  const no = await mayOpen(api, layout, config, eli, contract.id);
  assert.equal(no.ok, false);
  assert.match(no.why, /Contracts \(hr\/contracts\) is opened only by HR lead, company owner/);
});

test('a sharing change on the Drive counts at the next check, not the next sync', async () => {
  const { api, layout, config } = await company();
  const doc = await api.create(config.folders['company/knowledge']!, 'Roadmap', 'text/plain', { text: 'q1', type: 'text/plain' });
  assert.equal((await mayOpen(api, layout, config, eli, doc.id)).ok, true);
  api.share(doc.id, [{ type: 'user', role: 'reader', emailAddress: 'dana@acme.test' }]);
  const now = await mayOpen(api, layout, config, eli, doc.id);
  assert.deepEqual([now.ok, now.why], [false, 'the Drive does not share this file with them'], 'the folder allows it, but the Drive no longer shares it');
  assert.equal((await mayOpen(api, layout, config, dana, doc.id)).ok, true);
  assert.ok(!(await index(api, layout, config, eli)).some((x) => x.file.id === doc.id));
  api.share(doc.id, [{ type: 'group', role: 'reader', emailAddress: 'eng@acme.test' }]);
  assert.equal((await mayOpen(api, layout, config, eli, doc.id)).ok, false, 'a group share counts only for its known members');
  assert.equal((await mayOpen(api, layout, { ...config, groups: { 'eng@acme.test': ['eli'] } }, eli, doc.id)).ok, true);
});

test('a file outside every mapped folder is closed to everyone', async () => {
  const { api, layout, config } = await company();
  const stray = await api.create(api.root().id, 'Unsorted', 'application/vnd.google-apps.folder');
  const f = await api.create(stray.id, 'notes', 'text/plain', { text: 'x', type: 'text/plain' });
  // Beside the structure, a folder belongs to no entry of it, so nobody opens it through OneCrew.
  assert.match((await mayOpen(api, layout, config, eli, f.id)).why, /outside every folder/);
  assert.match((await mayOpen(api, layout, config, owner, f.id)).why, /outside every folder/);
  const unmapped = { ...config, folders: {} };
  assert.match((await mayOpen(api, layout, unmapped, owner, f.id)).why, /outside every folder/);
});

test('setup makes only what is missing, uses a folder of the same name, and changes nothing that exists', async () => {
  const api = new StandInDrive(undefined, [{ type: 'domain', role: 'writer', domain: 'acme.test' }]);
  const top = api.root();
  const os = await api.create(top.id, 'OneCrew OS', 'application/vnd.google-apps.folder'), restricted = await api.create(os.id, 'Restricted', 'application/vnd.google-apps.folder');
  const legal = await api.create(restricted.id, 'Legal', 'application/vnd.google-apps.folder');
  const layout = expand(people);
  const first = await setUp(api, layout, { version: 1, backend: 'stand-in', folders: {} }, top.id);
  assert.equal(first.config.folders['company/legal'], legal.id, 'the existing folder is used');
  assert.ok(first.made.length > 10);
  const again = await setUp(api, layout, first.config, top.id);
  assert.deepEqual(again.made, []);
});

test('the timeclock is written as a Sheet by HR, updated in place, and refused to an engineer', async () => {
  const { api, layout, config } = await company();
  const rows = [['employee', 'minutes'], ['eli', 480]];
  const made = await writeSheet(api, layout, config, dana, 'hr/timeclock', 'Timeclock 2026-12-14', rows);
  assert.equal(made.made, true);
  assert.equal(made.file.mimeType, SHEET);
  const again = await writeSheet(api, layout, config, dana, 'hr/timeclock', 'Timeclock 2026-12-14', [...rows, ['dana', 300]]);
  assert.deepEqual([again.made, again.file.id], [false, made.file.id]);
  assert.equal(await api.content(made.file.id), 'employee,minutes\neli,480\ndana,300\n');
  await assert.rejects(writeSheet(api, layout, config, eli, 'hr/timeclock', 'Timeclock 2026-12-14', rows), /refused: eli may not write to hr\/timeclock/);
  assert.equal(csv([['a, b', 'say "hi"']]), '"a, b","say ""hi"""\n');
});

test('no Drive connection can delete, move, trash or re-parent a file', async () => {
  for (const proto of [StandInDrive.prototype, GoogleDrive.prototype]) for (const name of FORBIDDEN) assert.equal(name in proto, false, name);
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const sent: { method: string; url: string; body?: string }[] = [];
  const fake = async (url: string, init: { method?: string; body?: string } = {}) => {
    sent.push({ method: init.method ?? 'GET', url, ...(init.body ? { body: init.body } : {}) });
    const json = url.includes('oauth2') ? { access_token: 't', expires_in: 3600 } : url.includes('/permissions') ? { permissions: [] } : url.includes('?q=') ? { files: [] } : { id: 'x', name: 'n', mimeType: SHEET, parents: ['p'], modifiedTime: 'now' };
    return { ok: true, status: 200, text: async () => (url.includes('export') ? 'a,b\n' : JSON.stringify(json)) };
  };
  const g = new GoogleDrive({ client_email: 'onecrew@acme.iam.gserviceaccount.com', private_key: privateKey }, fake);
  await g.children('p'); await g.file('x'); await g.permissions('x'); await g.content('x');
  await g.create('p', 'Folder', 'application/vnd.google-apps.folder'); await g.create('p', 'Timeclock', SHEET, { text: 'a,b\n', type: 'text/csv' }); await g.update('x', { text: 'a\n', type: 'text/csv' });
  await g.sharedWith("o'neil@acme.test"); await g.unshare('x', 'perm-1');
  assert.deepEqual([...new Set(sent.map((s) => s.method))].sort(), ['DELETE', 'GET', 'PATCH', 'POST']);
  assert.deepEqual(sent.filter((s) => s.method === 'DELETE').map((s) => new URL(s.url).pathname), ['/drive/v3/files/x/permissions/perm-1'], 'the only DELETE ends one share, never a file');
  assert.ok(sent.some((s) => decodeURIComponent(s.url).includes("'o\\'neil@acme.test' in readers")), 'an address is quoted in the search');
  assert.ok(sent.every((s) => !/addParents|removeParents|trashed\s*=\s*true|"trashed"\s*:\s*true/i.test(decodeURIComponent(s.url) + (s.body ?? ''))));
  assert.ok(sent.filter((s) => s.method === 'PATCH').every((s) => s.url.includes('/upload/drive/v3/files/') && s.url.includes('uploadType=media')), 'a PATCH only replaces content');
});

test('Google is asked a few things at once, once for a sign-in, and again only when that is safe', async () => {
  const key = { client_id: 'c', client_secret: 's', refresh_token: 'r' } as never;
  let now = 0, most = 0, signIns = 0, dropped = 0;
  const g = new GoogleDrive(key, async (url) => {
    if (url.includes('oauth2')) { signIns++; return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 't', expires_in: 3600 }) }; }
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, 5));
    now--;
    if (dropped++ === 0) throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } });
    return { ok: true, status: 200, text: async () => JSON.stringify({ files: [] }) };
  });
  await Promise.all(Array.from({ length: 40 }, (_, i) => g.children(`f${i}`)));
  assert.equal(signIns, 1);
  assert.ok(most > 1 && most <= 8, `${most} at once`);
  assert.equal(dropped, 41, 'the one that was dropped was asked again');
  let posts = 0;
  const cut = new GoogleDrive(key, async (url, init) => { if (url.includes('oauth2')) return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 't', expires_in: 3600 }) }; if (init?.method === 'POST') posts++; throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } }); });
  await assert.rejects(cut.create('p', 'New', FOLDER), /Google could not be reached from here \(ECONNRESET\)/);
  assert.equal(posts, 1, 'a change that may have been made is not made twice');
});

test('the service account signs its own token request; no person’s Drive is connected', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const jwt = assertion({ client_email: 'onecrew@acme.iam.gserviceaccount.com', private_key: privateKey }, Date.UTC(2026, 11, 19));
  const [h, c, s] = jwt.split('.');
  assert.ok(createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(s!, 'base64url')));
  const claims = JSON.parse(Buffer.from(c!, 'base64url').toString()) as Record<string, unknown>;
  assert.equal(claims.iss, 'onecrew@acme.iam.gserviceaccount.com');
  assert.equal(claims.sub, undefined, 'no domain-wide delegation: it never acts as a person');
  assert.equal(GoogleDrive.fromEnv({}), undefined, 'without a key the company Drive is not connected');
});

test('onecrew company drive: setup on the stand-in, the layout for one person, and a refused check', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-drive-'));
  addEmployee(root, { id: 'dana', githubId: 1, login: 'dana', email: 'dana@acme.test', department: 'HR', position: 'HR lead', authority: 'department_lead' });
  addEmployee(root, { id: 'eli', githubId: 2, login: 'eli', email: 'eli@acme.test', department: 'Engineering', position: 'Engineer', authority: 'employee' });
  const run = async (...a: string[]) => { const lines: string[] = []; const code = await driveCommand(a, root, (t) => lines.push(t), {}); return { code, text: lines.join('\n') }; };
  assert.match((await run('status')).text, /stand-in Drive/);
  const setup = await run('setup');
  assert.equal(setup.code, 0);
  assert.match(setup.text, /made \d+ folder\(s\)/);
  const config: DriveConfig = readConfig(root);
  assert.ok(config.folders['hr/employees/eli'] && config.folders['departments/engineering']);
  const layout = (await run('layout', '--as', 'eli')).text;
  assert.match(layout, /— {3} +Contracts/);
  assert.match(layout, /open {2} +eli/);
  assert.match((await run('files', '--as', 'eli')).text, /eli may open no files yet/);
  setStatus(root, 'eli', 'offboarded');
  assert.match((await run('check', config.folders['company/knowledge']!, '--as', 'eli')).text, /^no:/);
});
