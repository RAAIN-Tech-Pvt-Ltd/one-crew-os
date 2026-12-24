// The Quality, Releases and Settings pages (issue 251): each reads or changes what the terminal's verification,
// standards, audit, release and config commands read or change, through the same service.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { workspacePaths } from '../src/core/paths.ts';
import { releaseCommand } from '../src/core/release/cli.ts';
import { findStandardsRoot, runChecks, type Tier } from '../src/core/standards/checks.ts';
import { loadOptions } from '../src/core/standards/options.ts';
import { treeKey, verificationCommand } from '../src/core/verification.ts';
import { opsPagesApi, SETTING_KEYS, type Configure } from '../src/web/ops-pages.ts';
import { PAGES, pagesAsset } from '../src/web/pages.ts';
import { WebHost } from '../src/web/server.ts';

const base = mkdtempSync(join(tmpdir(), 'crew-ops-'));
process.env.ONECREW_HOME = join(base, 'home');
after(() => rmSync(base, { recursive: true, force: true }));

function repo(): { dir: string; git: (...a: string[]) => string } {
  const dir = join(base, 'repo');
  mkdirSync(join(dir, '.onecrew'), { recursive: true });
  const git = (...a: string[]): string => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'T');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'ops', workDir: '.work', release: { environments: [{ name: 'production' }] } }));
  writeFileSync(join(dir, 'package.json'), '{\n  "name": "ops",\n  "version": "0.1.0"\n}\n');
  writeFileSync(join(dir, 'README.md'), '# ops\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'feat: first version');
  return { dir, git };
}

async function signedIn(host: WebHost) {
  const started = await host.start();
  const at = `http://127.0.0.1:${started.port}`;
  const login = await fetch(`${at}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual', headers: { connection: 'close' } });
  await login.arrayBuffer();
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const read = async <T>(path: string): Promise<T> => (await fetch(at + path, { headers: { cookie, connection: 'close' } })).json() as Promise<T>;
  const { csrf } = await read<{ csrf: string }>('/api/session');
  let n = 0;
  const post = async (name: string, body: object) => {
    const r = await fetch(`${at}/api/action/${name}`, { method: 'POST', headers: { cookie, connection: 'close', 'content-type': 'application/json', 'x-onecrew-csrf': csrf, origin: at, 'idempotency-key': `ops-pages-${++n}` }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as { error?: string; result?: { said?: string } } };
  };
  return { read, post };
}

const stop = async (host: WebHost): Promise<void> => { await new Promise((r) => setTimeout(r, 100)); await host.stop(); };

test('the Quality, Releases and Settings pages read and change what the terminal commands read and change', async () => {
  const r = repo();
  // The daemon's configure, stood in for here: the page must make exactly the calls `config set` and `config unset` make.
  const settings: Record<string, unknown> = { graceMs: 3000 };
  const calls: Parameters<Configure>[0][] = [];
  const configure: Configure = (p) => {
    calls.push(p);
    if (p.action === 'list') return { ...settings };
    if (p.action === 'get') return settings[p.key!] ?? null;
    if (p.action === 'set') { if (p.key === 'bogus') throw new Error("unknown setting 'bogus'"); settings[p.key!] = p.value; }
    if (p.action === 'unset') delete settings[p.key!];
    return { ...settings };
  };
  const host = new WebHost(opsPagesApi({ root: r.dir, configure }));
  const said: string[] = [];
  const terminal = { out: (t: string) => said.push(t), ask: null, env: {} };
  const file = join(workspacePaths(r.dir).dir, 'verification.jsonl');
  const std = findStandardsRoot(r.dir)!;
  const deps = { run: (tier: Tier) => runChecks(std, loadOptions(std)!, { tier }), key: () => treeKey(std) };
  try {
    const s = await signedIn(host);

    // Quality: nothing recorded, then the page runs the fast checks and the terminal reads the same record.
    type Quality = { installed: boolean; verification: { state: string; stale: boolean; latest?: { tier: string } }; standards: { installed: boolean } };
    const before = await s.read<Quality>('/api/quality');
    assert.equal(before.installed, true);
    assert.equal(before.verification.state, 'UNVERIFIED');
    assert.equal(before.standards.installed, true);
    const ran = await s.post('quality-record', {});
    assert.equal(ran.status, 200, ran.body.error);
    const now = await s.read<Quality>('/api/quality');
    assert.equal(now.verification.latest?.tier, 'fast');
    assert.equal(now.verification.stale, false);
    said.length = 0;
    await verificationCommand(['show'], file, deps, terminal.out);
    assert.equal(said[0], now.verification.state, 'the terminal reads the state the page recorded');
    writeFileSync(join(r.dir, 'README.md'), '# ops, changed\n');
    assert.equal((await s.read<Quality>('/api/quality')).verification.stale, true, 'a change after the run makes it out of date, as in the terminal');

    // The audit, asked for on the page, is the terminal's audit report.
    const audit = await s.read<{ title: string; rows: { label: string }[] }>('/api/audit');
    assert.equal(audit.title, 'audit');
    assert.ok(audit.rows.some((x) => x.label === 'README present'));

    // Releases: the page's next version is the one `release status` suggests; a release planned in the terminal shows
    // on the page with the same next step, and the guide is the one `release guide` prints.
    type Releases = { repository: boolean; suggestion: { version: string; why: string }; open: { version: string; next: { command: string } }[]; scheme: { inUse: string }; guide: string };
    r.git('checkout', '-q', '--', 'README.md');
    const plan = await s.read<Releases>('/api/releases');
    said.length = 0;
    assert.equal(await releaseCommand(['status'], r.dir, terminal, true), 0);
    assert.equal(plan.suggestion.version, (JSON.parse(said.join('\n')) as { suggestion: { version: string } }).suggestion.version);
    assert.deepEqual(plan.open, []);
    said.length = 0;
    assert.equal(await releaseCommand(['guide'], r.dir, terminal), 0);
    assert.ok(said[0]!.startsWith(plan.guide.split('\n')[0]!), 'the page shows the same guidance');
    assert.equal(await releaseCommand(['plan'], r.dir, terminal), 0, said.join('\n'));
    const open = await s.read<Releases>('/api/releases');
    assert.equal(open.open[0]?.version, plan.suggestion.version);
    said.length = 0;
    await releaseCommand(['status'], r.dir, terminal);
    assert.ok(said.join('\n').includes(open.open[0]!.next.command), 'the page names the next step the terminal names');

    // Settings: the page lists what `config list` lists and sets and clears through the same function.
    const listed = await s.read<{ settings: Record<string, unknown>; keys: string[] }>('/api/settings');
    assert.equal(listed.settings.graceMs, 3000);
    assert.deepEqual(listed.keys, SETTING_KEYS);
    assert.equal((await s.post('settings-set', { key: 'graceMs', value: '1500' })).status, 200);
    assert.deepEqual(calls.find((c) => c.action === 'set'), { action: 'set', key: 'graceMs', value: '1500' });
    assert.equal((await s.post('settings-set', { key: 'graceMs', value: '' })).status, 200);
    assert.ok(calls.some((c) => c.action === 'unset' && c.key === 'graceMs'), 'an empty value clears it, as config unset');
    assert.match((await s.post('settings-set', { key: 'bogus', value: '1' })).body.error ?? '', /unknown setting/, 'refused as the terminal refuses it');
    assert.match((await s.post('settings-set', {})).body.error ?? '', /key is required/);
  } finally {
    await stop(host);
  }
});

test('governance in the browser plans before it writes, and refuses what the terminal refuses', async () => {
  const dir = join(base, 'gov');
  mkdirSync(join(dir, '.onecrew'), { recursive: true });
  mkdirSync(join(dir, 'api', '.onecrew'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'gov', forbidAgentSignatures: true, protectedPaths: [{ glob: 'secrets/**', why: 'keys live here', instead: 'use the vault' }] }, null, 2));
  writeFileSync(join(dir, 'api', '.onecrew', 'standards.json'), JSON.stringify({ version: 1, forbidAgentSignatures: false }, null, 2));
  writeFileSync(join(dir, 'CLAUDE.md'), '# Gov\n\n- be careful\n');
  const host = new WebHost(opsPagesApi({ root: dir, configure: () => ({}) }));
  type Gov = { installed: boolean; rules: { id: string; file: string }[]; files: { path: string; kind: string }[]; problems: { file: string; line: number; rule: string; fixable: boolean }[]; protects?: { id: string }[] };
  try {
    const s = await signedIn(host);
    const g = await s.read<Gov>('/api/governance?scope=api');
    assert.equal(g.installed, true);
    assert.ok(g.rules.some((r) => r.id === 'protect:secrets/**' && r.file === '.onecrew/standards.json'));
    assert.deepEqual(g.files.map((f) => f.path), ['CLAUDE.md']);
    const loosen = g.problems.find((p) => p.rule === 'no-loosen');
    assert.equal(loosen?.file, 'api/.onecrew/standards.json', 'validate names the file');
    assert.equal(loosen?.line, 3, 'and the line');
    assert.deepEqual((await s.read<Gov>('/api/governance?path=secrets/key.pem')).protects?.map((r) => r.id), ['protect:secrets/**']);

    const planned = await s.post('governance-plan', { op: 'fix' });
    assert.equal(planned.status, 200, planned.body.error);
    const changes = (planned.body.result as { changes: { file: string; diff: string[] }[] }).changes;
    assert.equal(changes[0]?.file, 'api/.onecrew/standards.json');
    assert.ok(changes[0]!.diff.some((l) => l.includes('forbidAgentSignatures')));
    assert.match(readFileSync(join(dir, 'api', '.onecrew', 'standards.json'), 'utf8'), /false/, 'a plan writes nothing');
    assert.equal((await s.post('governance-apply', { op: 'fix' })).status, 409, 'a write needs confirm');
    assert.equal((await s.post('governance-apply', { op: 'fix', confirm: true })).status, 200);
    assert.doesNotMatch(readFileSync(join(dir, 'api', '.onecrew', 'standards.json'), 'utf8'), /forbidAgentSignatures/);

    assert.match((await s.post('governance-plan', { op: 'add', kind: 'no-signatures', value: ['off'], scope: 'api' })).body.error ?? '', /refused/, 'a loosening is refused, as governance add refuses it');
    assert.match((await s.post('governance-plan', { op: 'instruction-add', file: 'AGENTS.md', line: 'x' })).body.error ?? '', /pointer/, 'a pointer is never edited');
    assert.match((await s.post('governance-plan', { op: 'instruction-add', file: 'CLAUDE.md', line: 'token ' + 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789' })).body.error ?? '', /secret/);
    assert.equal((await s.post('governance-apply', { op: 'add', kind: 'term', value: ['internal-only'], scope: 'api', confirm: true })).status, 200);
    assert.ok((await s.read<Gov>('/api/governance?scope=api')).rules.some((r) => r.id === 'api/term:internal-only'), 'the project rule applies to its project');
    assert.ok(!(await s.read<Gov>('/api/governance')).rules.some((r) => r.id === 'api/term:internal-only'), 'and not to the repository');
    assert.equal((await s.post('governance-apply', { op: 'instruction-add', file: 'CLAUDE.md', line: 'run the tests', confirm: true })).status, 200);
    assert.match(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), /^- run the tests$/m);
    assert.match((await s.post('governance-plan', { op: 'drop' })).body.error ?? '', /op must be one of/);
  } finally {
    await stop(host);
  }
});

test('the four pages are in the side navigation and every control on them is named', () => {
  for (const path of ['/agents', '/quality', '/releases', '/settings']) assert.ok(PAGES.some((p) => p.path === path), path);
  const js = pagesAsset('/pages.js')!.body;
  for (const name of ['agents', 'quality', 'releases', 'settings']) assert.match(js, new RegExp(`async ${name}\\(\\)`));
  // An approval is answered only with confirm, which the daemon's approve action requires.
  assert.match(js, /act\('approve', \{ session: a\.session, workspace: a\.workspace, answer: 'yes', confirm: true \}\)/, 'a yes is sent to the workspace the request waits in');
});
