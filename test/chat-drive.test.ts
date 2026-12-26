// The chat answers from the whole connected Google Drive, each person only from what their role and the Drive's sharing give them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChatService } from '../src/core/chat/service.ts';
import { fetchSnapshot } from '../src/core/company/github-org.ts';
import { addEmployee, employees, importSnapshot, resolve, setStatus } from '../src/core/company/people.ts';
import { FOLDER } from '../src/core/drive/api.ts';
import { setUp } from '../src/core/drive/company-drive.ts';
import { GoogleDrive } from '../src/core/drive/google.ts';
import { expand } from '../src/core/drive/layout.ts';
import { searchDrive, type DriveSource } from '../src/core/drive/search.ts';
import { StandInDrive } from '../src/core/drive/standin.ts';
import { copyAll, hostRepos, missingRepos, removeHostRepo, repoCopies } from '../src/core/host/repos.ts';
import { search } from '../src/core/knowledge/index.ts';
import { zip } from './office-file.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-cd-${p}-`));
const git = (cwd: string, ...a: string[]): void => { execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'ignore' }); };
function repo(text: string): string { const r = tmp('repo'); git(r, 'init', '-q', '-b', 'main'); writeFileSync(join(r, 'README.md'), text); git(r, 'add', '-A'); git(r, 'commit', '-q', '-m', 'one'); return r; }
const words = (r: { evidence: { ref: string; text: string }[] }): string => r.evidence.map((e) => `${e.ref}\n${e.text}`).join('\n');

/** A Drive with the company folders shared with the domain, and files outside them. */
async function world() {
  const root = repo('# Company\n');
  for (const [id, gid, department, authority] of [['olu', 1, 'Operations', 'company_owner'], ['dana', 2, 'HR', 'department_lead'], ['eli', 3, 'Engineering', 'employee']] as const) addEmployee(root, { id, githubId: gid, login: id, email: `${id}@acme.test`, department, position: 'x', authority });
  const api = new StandInDrive(undefined, [{ type: 'domain', role: 'writer', domain: 'acme.test' }]);
  const layout = expand(employees(root));
  const { config } = await setUp(api, layout, { version: 1, backend: 'google', folders: {} }, api.root().id);
  const add = (at: string, name: string, text: string, type = 'text/plain') => api.create(at, name, type, { text, type });
  await add(config.folders['company/knowledge']!, 'Business plan', 'The business target is 40 shops.');
  const deep = await api.create(config.folders['hr/contracts']!, 'Signed', FOLDER);
  await add(deep.id, 'Business contract of Eli', 'The salary is 90000.');
  const mine = api.root('My Drive');
  api.share(mine.id, [{ type: 'user', role: 'owner', emailAddress: 'box@gmail.test' }]);
  await add(mine.id, 'Private business notes', 'Sell the old van.');
  const lent = await add(mine.id, 'Business of the week', 'Lunch is on Friday.');
  api.share(lent.id, [{ type: 'user', role: 'owner', emailAddress: 'box@gmail.test' }, { type: 'user', role: 'reader', emailAddress: 'ELI@acme.test' }]);
  const linked = await add(mine.id, 'Business by link', 'Anyone with the link.');
  api.share(linked.id, [{ type: 'user', role: 'owner', emailAddress: 'box@gmail.test' }, { type: 'anyone', role: 'reader' }]);
  const source: DriveSource = { api, config, layout, account: 'box@gmail.test', by: 'olu' };
  const ask = async (id: string, q = 'What business files are in the drive?') => searchDrive(source, employees(root).find((e) => e.id === id)!, q);
  return { root, api, config, source, ask, lent };
}

test('each person is answered from the Drive files their role and the sharing give them, and no other name is told', async () => {
  const { ask, api, lent, root } = await world();
  const eli = words(await ask('eli'));
  assert.match(eli, /40 shops/);
  assert.match(eli, /Lunch is on Friday/, 'a file outside the company folders that is shared with them');
  assert.doesNotMatch(eli, /90000|contract/i, 'a contract, also in a folder inside Contracts');
  assert.doesNotMatch(eli, /van|Private/, 'a private file of the account');
  assert.doesNotMatch(eli, /by link/i, 'a link anyone can open is not a share with them');
  assert.match(words(await ask('dana')), /90000/, 'the HR lead reads contracts');
  assert.doesNotMatch(words(await ask('dana')), /Lunch|van/);
  const olu = words(await ask('olu'));
  assert.match(olu, /Sell the old van/, 'who connected the Drive signed in as its account');
  assert.match(olu, /90000/);
  api.share(lent.id, [{ type: 'user', role: 'owner', emailAddress: 'box@gmail.test' }]);
  assert.doesNotMatch(words(await ask('eli')), /Lunch/, 'sharing that ended counts at the next question');
  setStatus(root, 'eli', 'offboarded');
  const gone = await ask('eli');
  assert.doesNotMatch(words(gone), /shops|Lunch/);
  assert.match(gone.notes[0]!, /no file you may open.*eli@acme\.test/);
});

test('a Drive that fails or hangs is said, and the question is still answered', async () => {
  const { source, root } = await world();
  const olu = employees(root).find((e) => e.id === 'olu')!;
  const broken = Object.assign(Object.create(source.api) as typeof source.api, { find: () => Promise.reject(new Error('Google ended the Drive sign-in')) });
  assert.deepEqual((await searchDrive({ ...source, api: broken }, olu, 'plan')).notes, ['Google Drive: Google ended the Drive sign-in']);
  const slow = Object.assign(Object.create(source.api) as typeof source.api, { find: () => new Promise(() => undefined) });
  assert.match((await searchDrive({ ...source, api: slow }, olu, 'plan', 20)).notes[0]!, /did not answer in time/);
});

test('the chat hands the Drive passages to the agent, and to the asker\'s computer when the server has no agent', async () => {
  const { root, source } = await world(), home = tmp('home');
  let prompt = '';
  const chat = new ChatService({ root, home, server: true, drive: () => source, answerer: () => async (p) => { prompt = p; const n = /\[(\d+)\] Google Drive: Business plan/.exec(p)![1]; return `40 shops [${n}].`; } });
  const r = chat.ask('eli', 'What is the business target?');
  assert.equal(r.state, 'thinking');
  await r.done;
  assert.doesNotMatch(prompt, /90000|old van/);
  assert.match(chat.view('eli')[0]!.sources![0]!, /^Google Drive: Business plan standin:/);
  const none = new ChatService({ root, home, server: true, drive: () => source, answerer: () => undefined });
  assert.equal(none.take('dana'), undefined);
  await none.ask('dana', 'What is the business target?').done;
  assert.equal(none.view('dana')[0]!.state, 'waiting');
  assert.match(none.take('dana')!.prompt, /40 shops/);
});

test('the text inside a Word file is found for who may open it, and a picture is only named', async () => {
  const { api, ask } = await world(), type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', mine = api.root('My Drive');
  const file = zip({ 'word/document.xml': `<w:p><w:r><w:t>${'Filler. '.repeat(1200)}</w:t></w:r></w:p><w:p><w:r><w:t>The business notice period is 90 days.</w:t></w:r></w:p>` }).toString('base64');
  const doc = await api.create(mine.id, 'Business terms.docx', type, { text: file, type }), photo = await api.create(mine.id, 'Business photo.png', 'image/png', { text: 'business', type: 'image/png' });
  for (const f of [doc, photo]) api.share(f.id, [{ type: 'user', role: 'reader', emailAddress: 'eli@acme.test' }]);
  const find = api.find.bind(api);
  // Google finds the words inside a Word file; the stand-in sees only its bytes.
  api.find = async (w, n) => [...new Map([...await find([], 100), ...await find(w, n)].map((f) => [f.id, f])).values()];
  const eli = words(await ask('eli', 'What is the business notice period?'));
  assert.match(eli, /notice period is 90 days/);
  assert.match(eli, /Business photo\.png[\s\S]*Only its name is known here/);
  assert.doesNotMatch(words(await ask('dana', 'What is the business notice period?')), /90 days|photo/);
});

test('a Google Sheet comes as a workbook with all its sheets, another file as it is', async () => {
  const asked: string[] = [], g = new GoogleDrive({ type: 'oauth', client_id: 'c', client_secret: 's', refresh_token: 'r', account: 'a@b.test' }, async (url) => { asked.push(url); return { ok: true, status: 200, text: async () => '{"access_token":"t"}', arrayBuffer: async () => new Uint8Array([80, 75, 255]).buffer }; });
  assert.deepEqual([...await g.bytes({ id: 'f1', mimeType: 'application/vnd.google-apps.spreadsheet' })], [80, 75, 255], 'no byte is lost');
  assert.match(decodeURIComponent(asked[1]!), /files\/f1\/export\?mimeType=.*spreadsheetml\.sheet$/);
  await g.bytes({ id: 'f2', mimeType: 'application/pdf' });
  assert.match(asked[2]!, /files\/f2\?alt=media/);
});

test('Google is asked for the words in every Drive, with the sharing of each file', async () => {
  const asked: string[] = [];
  const g = new GoogleDrive({ type: 'oauth', client_id: 'c', client_secret: 's', refresh_token: 'r', account: 'a@b.test' }, async (url) => { asked.push(url); return { ok: true, status: 200, text: async () => JSON.stringify(url.includes('/token') ? { access_token: 't' } : { files: [{ id: '1', name: 'x' }] }) }; });
  assert.deepEqual((await g.find(["o'brien", 'plan'], 5))[0]!.parents, []);
  const u = new URL(asked[1]!);
  assert.equal(u.searchParams.get('q'), "trashed = false and mimeType != 'application/vnd.google-apps.folder' and (fullText contains 'o\\'brien' or fullText contains 'plan')");
  assert.equal(u.searchParams.get('corpora'), 'allDrives');
  assert.match(u.searchParams.get('fields')!, /permissions\(/);
  assert.equal(u.searchParams.get('orderBy'), null);
});

test('an owner of the GitHub organization reaches every repository of it, and a member only their teams\'', () => {
  const root = tmp('org');
  for (const [id, gid, authority] of [['olu', 1, 'company_owner'], ['eli', 3, 'employee']] as const) addEmployee(root, { id, githubId: gid, login: id, email: `${id}@acme.test`, department: 'x', position: 'x', authority });
  const lists: Record<string, unknown[]> = {
    'orgs/acme/teams': [{ slug: 'eng' }], 'orgs/acme/teams/eng/members': [{ id: 3, login: 'eli' }], 'orgs/acme/teams/eng/repos': [{ full_name: 'acme/shop', role_name: 'push' }],
    'orgs/acme/members': [{ id: 1, login: 'olu' }], 'orgs/acme/repos': [{ full_name: 'acme/shop', size: 9 }, { full_name: 'acme/os', size: 9 }, { full_name: 'acme/old', archived: true }],
  };
  importSnapshot(root, fetchSnapshot('acme', { call: (_m, path) => { const l = lists[path.split('?')[0]!]; if (!l) throw new Error('no'); return l; } }));
  assert.deepEqual(resolve(root, 'olu')!.access, { 'acme/os': 'admin', 'acme/shop': 'admin' });
  assert.deepEqual(resolve(root, 'eli')!.access, { 'acme/shop': 'write' });
});

test('every repository of the organization is copied and indexed, but for one an owner took off', () => {
  const root = tmp('all'), home = tmp('home'), from: Record<string, string> = { 'acme/shop': repo('# Refunds\n\nWithin 14 days.\n'), 'acme/docs': repo('# Docs\n') };
  addEmployee(root, { id: 'olu', githubId: 1, login: 'olu', email: 'o@acme.test', department: 'x', position: 'x', authority: 'company_owner' });
  importSnapshot(root, { version: 1, org: 'acme', importedAt: new Date().toISOString(), teams: [], repos: [{ repo: 'acme/docs', kb: 1 }, { repo: 'acme/gone', kb: 1 }, { repo: 'acme/huge', kb: 9e6 }, { repo: 'acme/shop', kb: 1 }] });
  copyAll(root, home, (r) => from[r] ?? join(root, 'nowhere'));
  assert.deepEqual(repoCopies(home).map((c) => c.repo).sort(), ['acme/docs', 'acme/shop']);
  assert.match(hostRepos(home).find((r) => r.repo === 'acme/gone')!.problem!, /clone/);
  const shop = repoCopies(home).find((c) => c.repo === 'acme/shop')!;
  assert.equal(search(shop.root, 'refunds', { home }).length, 1);
  removeHostRepo(home, 'acme/docs');
  assert.deepEqual(missingRepos(root, home), ['acme/gone'], 'the one taken off is not copied again');
  assert.ok(!existsSync(join(home, 'host', 'repos', 'acme__docs')));
});
