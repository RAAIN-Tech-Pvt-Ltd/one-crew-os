/** Cases drafted from an issue, a part of the app and a document, and saved only when a person accepts them. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { qaCommand, type QaIO } from '../src/core/qa/cli.ts';
import { parseCase } from '../src/core/qa/cases.ts';
import { readDrafts } from '../src/core/qa/plan.ts';
import { routesIn } from '../src/core/qa/routes.ts';

function repo(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'qa-plan-')), home = mkdtempSync(join(tmpdir(), 'qa-home-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); }
  const said: string[] = [];
  const run = async (args: string[], io: Partial<QaIO> = {}): Promise<[number, string]> => { said.length = 0; const code = await qaCommand(args, root, { out: (t) => said.push(t), home, ...io }); return [code, said.join('\n')]; };
  return { root, home, run, saved: () => (existsSync(join(root, 'qa/cases')) ? readdirSync(join(root, 'qa/cases')).sort() : []) };
}

const ISSUE = { number: 12, title: 'A wrong password says nothing', body: '### Steps to reproduce\n\n1. Open /login\n2. Type a wrong password\n\n### Acceptance criteria\n\n- [ ] An error says the password is wrong.\n- [ ] The page stays on\n  /login\n- [ ] The password box is empty\n\n### Out of scope\n\n- Lockout\n' };

test('an issue\'s three acceptance criteria become three expectations, and nothing is written before it is accepted', async () => {
  const s = repo();
  const asked: string[] = [];
  const api = { call: (_m: string, path: string) => { asked.push(path); return ISSUE; } };
  const [code, text] = await s.run(['plan', '--issue', '12', '--repo', 'acme/shop'], { api });
  assert.equal(code, 0, text);
  assert.deepEqual(asked, ['repos/acme/shop/issues/12']);
  const c = readDrafts(s.root, s.home).drafts[0]!.cases[0]!;
  assert.deepEqual(c.expect, ['An error says the password is wrong', 'The page stays on /login', 'The password box is empty']);
  assert.deepEqual([c.steps, c.source], [['Open /login', 'Type a wrong password'], 'issue 12']);
  assert.match(text, /Nothing is written yet/);
  assert.deepEqual(s.saved(), []);
  assert.equal((await s.run(['plan', 'accept', 'D-1']))[0], 0);
  assert.deepEqual(s.saved(), ['issue-12.yaml']);
  assert.ok('case' in parseCase('issue-12', readFileSync(join(s.root, 'qa/cases/issue-12.yaml'), 'utf8')));
  assert.equal((await s.run(['plan', 'list']))[1], 'No drafts wait for you.');
});

test('an issue without criteria is refused with what to add', async () => {
  const s = repo();
  const [code, text] = await s.run(['plan', '--issue', '3', '--repo', 'a/b'], { api: { call: () => ({ number: 3, title: 'x', body: null }) } });
  assert.equal(code, 1);
  assert.match(text, /no "Acceptance criteria" list/);
});

test('the routes of a React Router app and of a Next.js app are listed, and only the picked ones become cases', async () => {
  const s = repo({
    'apps/shop/src/router.tsx': `import { createBrowserRouter } from 'react-router';
// { path: '/not-a-route' }
export const router = createBrowserRouter([
  { path: '/', element: <Layout title="{" />, children: [
    { index: true, element: <Home /> },
    { path: 'orders', loader: () => { return { a: 1 }; }, children: [{ path: ':id', element: <Order /> }] },
  ] },
  { path: '/login', element: <Login /> },
]);`,
    'apps/old/src/App.jsx': `export default () => <Routes><Route path="/" element={<Layout a={1} />}><Route index element={<Home />} /><Route path="users" element={<Users />}><Route path=":id" element={<User />} /></Route></Route><Route path='/help' element={<Help />} /></Routes>;`,
    'apps/site/app/page.tsx': '', 'apps/site/app/(shop)/cart/page.tsx': '', 'apps/site/app/items/[id]/page.tsx': '', 'apps/site/app/@modal/login/page.tsx': '', 'apps/site/app/api/health/route.ts': '', 'apps/site/pages/about.tsx': '', 'apps/site/pages/_app.tsx': '', 'apps/site/pages/api/x.ts': '', 'apps/site/public/sitemap.xml': '<urlset><url><loc>https://acme.dev/pricing</loc></url></urlset>',
    'apps/site/node_modules/x/pages/no.tsx': '',
    'mobile/nav.xml': '<navigation><fragment android:id="@+id/loginFragment" android:name="x"/></navigation>', 'mobile/Nav.kt': 'NavHost { composable("settings") { } }',
  });
  const paths = (m: string) => routesIn(s.root, m).map((r) => r.path);
  assert.deepEqual(paths('apps/shop'), ['/', '/login', '/orders', '/orders/:id']);
  assert.deepEqual(paths('apps/old'), ['/', '/help', '/users', '/users/:id']);
  assert.deepEqual(paths('apps/site'), ['/', '/about', '/cart', '/items/:id', '/pricing']);
  assert.deepEqual(routesIn(s.root, 'mobile').map((r) => [r.target, r.path]), [['android', 'loginFragment'], ['android', 'settings']]);
  const [, listed] = await s.run(['plan', '--module', 'apps/shop']);
  assert.match(listed, /1 {2}\/ {2}apps\/shop\/src\/router\.tsx[\s\S]*2 {2}\/login/);
  assert.deepEqual(readDrafts(s.root, s.home).drafts, []);
  await s.run(['plan', '--module', 'apps/shop', '--pick', '2,4']);
  assert.deepEqual(readDrafts(s.root, s.home).drafts[0]!.cases.map((c) => [c.id, c.start]), [['shop-login', '/login'], ['shop-orders-id', '/']]);
  assert.deepEqual(s.saved(), []);
  await s.run(['plan', 'accept', 'D-1', 'shop-login']);
  assert.deepEqual(s.saved(), ['shop-login.yaml'], 'only the one that was named');
  await s.run(['plan', 'reject', 'D-1']);
  assert.deepEqual([s.saved(), readDrafts(s.root, s.home).drafts], [['shop-login.yaml'], []]);
  assert.match((await s.run(['plan', '--module', '../elsewhere']))[1], /there is no/);
});

test('a document becomes cases through a model, whose answer is checked and whose text has no secrets', async () => {
  const s = repo({ 'docs/login.md': '# Sign in\n\nA wrong password shows an error. Test key: ' + 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789\n' });
  let prompt = '';
  const ask = async (p: string) => { prompt = p; return 'Here you are: {"cases":[{"name":"A wrong password is refused","start":"/login","steps":["Sign in with a wrong password"],"expect":["An error"],"tags":["Auth"]},{"name":"No expectation","steps":["x"],"expect":[]},{"name":"A wrong password is refused","steps":["y"],"expect":["z"]}]}'; };
  const [code, text] = await s.run(['plan', '--from', 'docs/login.md'], { ask });
  assert.equal(code, 0, text);
  assert.ok(!prompt.includes('ghp_abc'));
  const d = readDrafts(s.root, s.home).drafts[0]!;
  assert.deepEqual(d.cases.map((c) => [c.id, c.source]), [['a-wrong-password-is-refused', 'docs/login.md'], ['a-wrong-password-is-refused-2', 'docs/login.md']]);
  assert.match(text, /"No expectation" was left out/);
  assert.match((await s.run(['plan', '--from', 'docs/login.md'], { ask: async () => 'I cannot' }))[1], /did not answer with cases/);
  assert.match((await s.run(['plan', '--from', '../x.md'], { ask }))[1], /a document of this repository/);
});
