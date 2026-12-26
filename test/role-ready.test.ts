// Setting an assistant up in one step, and running one from what was fetched for it alone.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gather } from '../src/core/roles/agent-run.ts';
import { roleCommand } from '../src/core/roles/cli.ts';
import { readSettings } from '../src/core/roles/pack.ts';
import { makeReady, SHEET } from '../src/core/roles/ready.ts';
import { packsAt, roleRows, storeAt } from '../src/core/roles/service.ts';
import { rolePagesApi } from '../src/web/pages.ts';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'role-ready-'));
const pack = (w: { root: string; home: string }, name: string) => packsAt(w).packs.find((p) => p.name === name)!;

test('one step connects what an assistant uses, saves what it asks for and switches it on', async () => {
  const w = { root: tmp(), home: tmp() }, row = (n: string) => roleRows(w).roles.find((r) => r.name === n)!;
  assert.deepEqual(row('cto').setup, { connect: ['ci', 'pull-requests', 'releases', 'github-issue'], unbuilt: [], ask: ['repositories'] });
  assert.deepEqual([row('ceo').setup, row('cfo').setup!.ask, row('cpo').setup!.ask], [undefined, ['finance'], ['repositories', 'objectives']]);

  const act = rolePagesApi({ ...w }).actions['role-setup']!;
  await assert.rejects(async () => act.run({ name: 'cto', repositories: [] }), /at least one repository/);
  await assert.rejects(async () => act.run({ name: 'cto', repositories: 'nonsense' }), /owner\/name/);
  assert.equal(existsSync(join(w.root, '.onecrew', 'roles.json')), false, 'a refused form writes nothing');
  assert.match(((await act.run({ name: 'cto', repositories: 'acme/shop' })) as { said: string }).said, /Connected ci.*Reads acme\/shop.*cto is on/);
  assert.deepEqual([row('cto').state, row('cto').setup], ['on', undefined]);
  const bare = { root: tmp(), home: tmp() }, told: string[] = [];
  assert.equal(await roleCommand(['on', 'security', '--connect'], bare.root, (t) => told.push(t), { home: bare.home }), 0);
  assert.match(told.join('\n'), /It can file issues once you say where: onecrew role repositories <owner\/name>/);

  const said: string[] = [], run = (...a: string[]) => roleCommand(a, w.root, (t) => said.push(t), { home: w.home });
  assert.equal(await run('on', 'cpo', '--objective', 'Ten paying customers', '--objective', 'Open source'), 0);
  assert.deepEqual(readSettings(w.root).objectives, ['Ten paying customers', 'Open source']);
  assert.equal(await run('on', 'cfo', '--month-budget', '5000', '--spent-in', '2026-12=6100'), 0);
  assert.equal(readFileSync(join(w.root, SHEET), 'utf8'), 'month,amount\n2026-12,6100\n');
  assert.equal(await run('run', 'cfo'), 0);
  assert.equal(storeAt(w).findings().some((f) => f.kind === 'over-budget'), true, 'what was filled in is what it reads');
});

test('a wrong amount is refused with the line, and a sheet that exists is never replaced', () => {
  const w = { root: tmp(), home: tmp() };
  assert.throws(() => makeReady(w.root, pack(w, 'cfo'), { monthBudget: 0, spending: '2026-12, 5' }), /above 0/);
  assert.throws(() => makeReady(w.root, pack(w, 'cfo'), { monthBudget: 10, spending: 'December: a lot' }), /'December: a lot' is not a month and an amount/);
  mkdirSync(join(w.root, '.onecrew', 'company'), { recursive: true });
  writeFileSync(join(w.root, SHEET), 'month,amount\n2026-01,1\n');
  assert.throws(() => makeReady(w.root, pack(w, 'cfo'), { monthBudget: 10, spending: '2026-12, 5' }), /already has your spending/);
  makeReady(w.root, pack(w, 'cfo'), { monthBudget: 10 });
  assert.equal(readFileSync(join(w.root, SHEET), 'utf8'), 'month,amount\n2026-01,1\n');
});

test('an agent without a folder is given the code and documents, and never a file that holds secrets', async () => {
  const GH: Record<string, unknown> = {
    'repos/acme/shop/git/trees/HEAD?recursive=1': { tree: [{ path: 'README.md', type: 'blob' }, { path: 'src/a.ts', type: 'blob' }, { path: 'node_modules/x/readme.md', type: 'blob' }] },
    'repos/acme/shop/commits?per_page=5': [{ sha: 'abcdef1234567' }],
    'repos/acme/shop/commits/abcdef1234567': { commit: { message: 'fix: total' }, author: { login: 'lee' }, files: [{ filename: 'src/a.ts', status: 'modified', patch: '+const a = 1;' }, { filename: '.env', patch: '+PASSWORD=hunter2' }] },
    'repos/acme/shop/contents/README.md': { encoding: 'base64', content: Buffer.from('# Shop').toString('base64') },
    'repos/acme/shop/pulls?state=open&sort=updated&direction=desc&per_page=30': [], 'repos/acme/shop/pulls?state=closed&sort=updated&direction=desc&per_page=30': [],
  };
  const api = { call: (m: string, p: string) => { assert.equal(m, 'GET'); if (!(p in GH)) throw new Error(`404 ${p}`); return GH[p]; } };
  const w = { root: tmp(), home: tmp() }, got = gather(pack(w, 'architect'), { repositories: ['acme/shop'] }, api, Date.now(), true);
  assert.deepEqual(got.missing, []);
  const all = got.evidence.map((e) => `${e.source} ${e.ref} ${e.text}`).join('\n');
  assert.match(all, /src\/a\.ts/);
  assert.match(all, /const a = 1/);
  assert.match(all, /docs acme\/shop:README\.md # Shop/);
  assert.doesNotMatch(all, /hunter2|node_modules/);

  makeReady(w.root, pack(w, 'architect'), { repositories: ['acme/shop'] });
  let prompt = '';
  const out: string[] = [];
  assert.equal(await roleCommand(['run', 'architect', '--evidence-only'], w.root, (t) => out.push(t), { home: w.home, api, agent: async (_p, q) => { prompt = q; return { text: '{"findings":[]}', costUsd: 0.1 }; } }), 0, out.join('\n'));
  assert.doesNotMatch(prompt, /the folder you are in/);
});
