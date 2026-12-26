// The Drive is put in order from a preview an owner approves: nothing is deleted, private folders stop being shared, and it can be put back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Person } from '../src/core/drive/access.ts';
import { FOLDER, type DriveApi } from '../src/core/drive/api.ts';
import { expand, parentKey, type DriveConfig } from '../src/core/drive/layout.ts';
import { StandInDrive } from '../src/core/drive/standin.ts';
import { applyDrive, ownDomain, planDrive, undoDrive, wanted } from '../src/core/drive/structure.ts';

const person = (id: string, department: string, authority: string, email = `${id}@acme.test`): Person => ({ id, email, department, status: 'active', authority }) as unknown as Person;
const people = [person('ana', 'Leadership', 'company_owner'), person('dana', 'HR', 'department_lead'), person('fin', 'Finance', 'department_lead'), person('eng', 'Engineering', 'employee')];
const all = { type: 'domain', role: 'writer', domain: 'acme.test' } as const;

/** A company that kept its own folders and an earlier OneCrew layout side by side. */
async function old(name = 'Company') {
  const api = new StandInDrive(undefined, [all]), top = api.root(name).id, dir = async (n: string, up = top) => (await api.create(up, n, FOLDER)).id;
  const hr = await dir('HR'), people2 = await dir('People (HR)'), contracts = await dir('Contracts', people2), finance = await dir('Finance'), legal = await dir('Legal and certificates'), clients = await dir('Clients');
  const pay = await api.create(contracts, 'bo.txt', 'text/plain', { text: 'secret', type: 'text/plain' });
  const config: DriveConfig = { version: 1, backend: 'stand-in', root: top, folders: { company: top, hr: people2, 'hr/contracts': contracts, finance, 'departments/finance': finance, 'company/legal': legal } };
  return { api, top, hr, contracts, finance, legal, clients, pay, input: { api: api as DriveApi, layout: expand(people), config, people, account: 'crew@acme.test' } };
}
const emails = async (api: DriveApi, id: string): Promise<string[]> => (await api.permissions(id)).map((p) => `${p.emailAddress ?? p.domain}:${p.role}`).sort();

test('looking changes nothing, and only the approved plan is applied', async () => {
  const w = await old(), before = JSON.stringify([await w.api.children(w.top), await w.api.permissions(w.finance)]);
  const plan = await planDrive(w.input);
  assert.equal(JSON.stringify([await w.api.children(w.top), await w.api.permissions(w.finance)]), before);
  assert.deepEqual(plan.others.map((o) => [o.name, o.suggest]), [['HR', 'hr'], ['Clients', 'projects/active']]);
  assert.deepEqual(plan.wide, ['everyone at acme.test']);
  await w.api.create(w.top, 'Restricted', FOLDER);
  await w.api.unshare(w.legal, '0');
  await assert.rejects(applyDrive(w.input, plan.hash), /changed since you looked/);
  await assert.rejects(planDrive({ ...w.input, places: { [w.hr]: 'restricted' } }), /not a folder of the structure/);
});

test('applying it makes one top folder, closes what is private, keeps every file, and a second look finds nothing to do', async () => {
  const w = await old(), input = { ...w.input, closeTop: true, places: { [w.hr]: 'hr', [w.clients]: 'projects/active' } };
  const plan = await planDrive(input), r = await applyDrive(input, plan.hash);
  assert.deepEqual(r.failed, []);
  const f = r.config.folders;
  assert.deepEqual((await w.api.children(w.top)).map((x) => x.name), ['OneCrew OS']);
  assert.deepEqual((await w.api.children(f.onecrew!)).map((x) => x.name).sort(), ['Company', 'Projects', 'Restricted', 'Start here', 'Teams']);
  assert.equal(f['hr/contracts'], w.contracts, 'the same folder, in a new place');
  assert.equal(await w.api.content(w.pay.id), 'secret');
  assert.equal(f.finance, w.finance);
  assert.notEqual(f['departments/finance'], w.finance, 'the shared one got a folder of its own');
  assert.equal((await w.api.file(w.hr))!.parents[0], f.hr);
  assert.deepEqual(await emails(w.api, f['hr/contracts']!), ['ana@acme.test:writer', 'dana@acme.test:writer'].filter((e) => wanted(input.layout.find((x) => x.key === 'hr/contracts')!, people).some((p) => `${p.emailAddress}:${p.role}` === e)));
  for (const k of ['onecrew', 'teams', 'restricted']) assert.deepEqual(await emails(w.api, f[k]!), [], `${k} is shared with nobody`);
  assert.deepEqual(await emails(w.api, w.top), []);
  for (const k of ['hr', 'finance', 'finance/payroll', 'company/legal']) assert.ok(!(await emails(w.api, f[k]!)).some((e) => /eng@|acme\.test:.*acme|^acme/.test(e)), `${k} is closed to an engineer and to the domain`);
  assert.ok((await emails(w.api, f['company/knowledge']!)).includes('acme.test:writer'));
  const again = await planDrive({ ...input, config: r.config, places: {} });
  assert.deepEqual(again.steps.map((s) => s.words), []);
  const back = await undoDrive(w.api, r.undo);
  assert.deepEqual(back.failed, []);
  assert.equal((await w.api.file(w.legal))!.name, 'Legal and certificates');
  assert.equal((await w.api.file(w.hr))!.parents[0], w.top);
  assert.ok(!(await emails(w.api, w.legal)).includes('acme.test:writer'), 'putting it back shares it with nobody new');
});

test('a company folder named OneCrew OS is the top folder, a failed step is named, and sharing changed outside is found', async () => {
  const w = await old('OneCrew OS'), plan = await planDrive(w.input);
  assert.ok(!plan.steps.some((s) => s.do === 'make' && s.key === 'onecrew'));
  const grant = w.api.grant.bind(w.api);
  w.api.grant = async (id, p) => { if (p.emailAddress === 'dana@acme.test') throw new Error('Google said no'); return grant(id, p); };
  const r = await applyDrive(w.input, plan.hash);
  assert.equal(r.config.folders.onecrew, w.top);
  assert.match(r.failed.join(), /dana@acme\.test.*Google said no/);
  const next = await planDrive({ ...w.input, config: r.config });
  assert.ok(next.steps.length && next.steps.every((s) => /dana@acme\.test/.test(s.words)), 'the next plan holds only what failed');
  w.api.grant = grant;
  await applyDrive({ ...w.input, config: r.config }, next.hash);
  await w.api.grant(w.finance, { type: 'anyone', role: 'reader' });
  assert.deepEqual((await planDrive({ ...w.input, config: r.config })).steps.map((s) => s.words), ['Stop sharing Finance with anyone with the link']);
});

test('a domain anyone can have is never shared with, and someone who left is given nothing', () => {
  assert.equal(ownDomain([person('a', 'x', 'employee', 'a@gmail.com'), person('b', 'x', 'employee', 'b@gmail.com')]), undefined);
  assert.equal(ownDomain(people), 'acme.test');
  const gone = people.map((p) => (p.id === 'fin' ? { ...p, status: 'offboarded' as const } : p));
  const layout = expand(people);
  // In Google Drive a folder's sharing reaches what is inside, so nothing may sit in a folder more people open.
  for (const e of layout) for (const p of wanted(layout.find((x) => x.key === parentKey(e)) ?? { ...e, closed: true }, people)) assert.ok(wanted(e, people).some((w) => w.type === p.type && w.emailAddress === p.emailAddress) || wanted(e, people).some((w) => w.type === 'domain'), `${e.key} would be opened to ${p.emailAddress ?? p.domain} by the folder it is in`);
  for (const e of layout) assert.ok(!wanted(e, gone).some((p) => p.emailAddress === 'fin@acme.test'), e.key);
});
