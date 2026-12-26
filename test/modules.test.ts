// The built-in modules end to end, each through `onecrew <module> <command>` on real git repositories, with no sign-in
// and no license. Fake HTTP services stand in for Linear, Jira, GitHub and Slack.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Item } from '../src/core/work/model.ts';
import { queueText, readQueueFile } from '../src/core/work/queue-file.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BUILTIN_MODULES } from '../src/core/modules/builtin.ts';
import { CLI, machine, repo } from './module-helpers.ts';

const s = machine();
const run = s.run;
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const json = <T>(t: string): T => JSON.parse(t.slice(t.indexOf(t.trimStart()[0] === '[' ? '[' : '{'))) as T;

function body(req: IncomingMessage): Promise<string> {
  return new Promise((res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => res(b));
  });
}

async function serve(handler: (req: IncomingMessage, text: string, res: ServerResponse) => void): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => handler(req, await body(req), res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) };
}

/** A work map file with these items; what a test leaves out is as `work add` writes it. */
const mapOf = (q: { order: string[]; items: Record<string, object> }): string => queueText({ version: 2, rev: 1, updatedAt: 1, nextId: q.order.length + 1, order: q.order, items: Object.fromEntries(Object.entries(q.items).map(([k, v]) => [k, { source: 'manual', labels: [], createdAt: 1, updatedAt: 1, ...v } as unknown as Item])) });

test('every built-in module lists its commands with no sign-in, license or download', async () => {
  const dir = repo({ 'README.md': 'x\n' });
  for (const { id } of BUILTIN_MODULES.filter((m) => m.id !== 'sync')) {
    const r = await run(dir, id);
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, new RegExp(`onecrew ${id} [a-z]`));
  }
  const list = json<{ id: string; origin: string; status: string }[]>((await run(dir, 'modules', '--json')).text);
  assert.deepEqual(list.map((m) => [m.id, m.origin, m.status]), BUILTIN_MODULES.map((m) => [m.id, 'built-in', 'loaded']));
  assert.match((await run(dir, 'sync', 'push')).text, /needs a onecrew account, and accounts are not open yet/, 'only the hosted part asks for an account');
});

test('verify: integrity guard, gates, hash-chained ledger and an approval bound to the exact diff', async () => {
  let r;
  const dir = repo({ 'package.json': '{"scripts":{"test":"node -e \\"process.exit(0)\\""}}', 'test/a.test.js': "it('a', () => { expect(1).toBe(1); expect(2).toBe(2); });\n", 'src/a.js': 'export const a = 1;\n' });
  writeFileSync(join(dir, 'src/a.js'), 'export const a = 2;\n');
  r = await run(dir, 'verify', 'run');
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /Verified: evidence #1/);
  r = await run(dir, 'verify', 'check');
  assert.equal(r.code, 1, `verified but not approved: ${r.text}`);
  r = await run(dir, 'verify', 'approve', '--by', 'owner');
  assert.equal(r.code, 0, r.text);
  r = await run(dir, 'verify', 'check');
  assert.equal(r.code, 0, r.text);

  writeFileSync(join(dir, 'src/a.js'), 'export const a = 3;\n');
  r = await run(dir, 'verify', 'check');
  assert.equal(r.code, 1, `any edit voids the approval: ${r.text}`);

  writeFileSync(join(dir, 'test/a.test.js'), "it.skip('a', () => { expect(1).toBe(1); });\n");
  r = await run(dir, 'verify', 'run');
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /BLOCK focused-or-skipped test\/a\.test\.js/);
  assert.match(r.text, /warn  assertions-removed/);
  r = await run(dir, 'verify', 'run', '--allow', 'flaky upstream, tracked in #12');
  assert.equal(r.code, 0, r.text);

  writeFileSync(join(dir, 'package.json'), '{"scripts":{"test":"node -e \\"process.exit(3)\\""}}');
  r = await run(dir, 'verify', 'run', '--allow', 'x');
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /FAIL \(exit 3\)/);

  r = await run(dir, 'verify', 'ledger', '--verify');
  assert.equal(r.code, 0, r.text);
  const file = join(dir, '.onecrew/evidence/ledger.jsonl');
  const lines = readFileSync(file, 'utf8').trim().split('\n');
  lines[1] = lines[1]!.replace('"by":"owner"', '"by":"mallory"');
  writeFileSync(file, lines.join('\n') + '\n');
  r = await run(dir, 'verify', 'ledger', '--verify');
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /BROKEN at line 2: it was edited/);
});


test('reports: a page made with no account and no network, that names onecrew only when the person asks', async () => {
  const dir = repo({ 'README.md': 'x\n', 'package.json': '{"scripts":{"test":"node -e \\"process.exit(0)\\""}}' });
  writeFileSync(join(dir, 'README.md'), 'y\n');
  assert.equal((await run(dir, 'verify', 'run')).code, 0);
  const offline = { NODE_OPTIONS: "--import=data:text/javascript,import%20net%20from%20'node:net';net.Socket.prototype.connect=()=>{throw%20new%20Error('no%20network')};" };
  const build = async (...more: string[]) => {
    const r = await s.runWith({ cwd: dir, env: offline }, 'reports', 'build', '--title', 'March for Acme', '--out', 'out.html', ...more);
    assert.equal(r.code, 0, r.text);
    return readFileSync(join(dir, 'out.html'), 'utf8');
  };
  const plain = await build();
  assert.match(plain, /March for Acme[\s\S]*init[\s\S]*hash chain intact/);
  assert.doesNotMatch(plain.replace(/onecrew-module-repo-\w+/g, ''), /one\s?crew/i, 'the report is the person’s own');
  assert.match(await build('--credit'), /with OneCrew OS/);
});

test('reports: today is the day on this computer, so work done now is in it in every time zone', async () => {
  // One of these two is on another day than UTC at any hour.
  for (const TZ of ['Etc/GMT-14', 'Etc/GMT+12']) {
    const dir = repo({ 'README.md': 'x\n' });
    const r = await s.runWith({ cwd: dir, env: { TZ } }, 'reports', 'build', '--out', 'out.html');
    assert.equal(r.code, 0, r.text);
    assert.doesNotMatch(readFileSync(join(dir, 'out.html'), 'utf8'), /No commits in this period/, TZ);
  }
});

test('budget: scopes, month forecast, report and anomalies, and the in-session hook guard', async () => {
  const dir = repo({ 'README.md': 'x\n' });
  const month = new Date().toISOString().slice(0, 7);
  const ledger = join(s.home, 'agentops', 'ledger', 'usage', month);
  mkdirSync(ledger, { recursive: true });
  const now = Date.now();
  const recs = [
    { id: 'r1', ts: now - 1000, provider: 'claude', model: 'claude-sonnet-5-5', project: 'shop', session: 'sess-1', inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 4, costKind: 'reported' },
    { id: 'r2', ts: now - 500, provider: 'gemini', model: 'gemini-x', project: 'blog', inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 2, costKind: 'reported' },
    { id: 'r2', ts: now - 500, provider: 'gemini', model: 'gemini-x', project: 'blog', inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 2, costKind: 'reported' },
    { id: 'r3', ts: now - 200, provider: 'codex', model: 'unknown-model', project: 'blog', inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costKind: 'unknown' },
  ];
  writeFileSync(join(ledger, `${new Date().toISOString().slice(0, 10)}.m1.jsonl`), recs.map((r) => JSON.stringify(r)).join('\n') + '\nnot json\n');

  assert.equal((await run(dir, 'budget', 'set', 'month', '0')).code, 2, 'a zero budget is a usage error');
  assert.equal((await run(dir, 'budget', 'set', 'month', '5')).code, 0);
  assert.equal((await run(dir, 'budget', 'set', 'project:blog', '10')).code, 0);
  const st = await run(dir, 'budget', 'status', '--json');
  const sj = json<{ checks: { scope: string; spent: number; over: boolean; unpriced: number }[]; month: { spent: number } }>(st.text);
  assert.equal(sj.month.spent, 6, 'the duplicate ledger line is counted once');
  assert.deepEqual(sj.checks.map((c) => [c.scope, c.spent, c.over, c.unpriced]), [['month', 6, true, 1], ['project:blog', 2, false, 1]]);
  const text = await run(dir, 'budget', 'status');
  assert.equal(text.code, 1, 'a spent budget exits 1');
  assert.match(text.text, /month\s+\$6\.00\s+\$5\.00\s+SPENT/);

  const rep = json<{ groups: Record<string, { usd: number; unpriced: number }> }>((await run(dir, 'budget', 'report', '--by', 'project', '--json')).text);
  assert.deepEqual(Object.keys(rep.groups).sort(), ['blog', 'shop']);
  assert.equal(rep.groups.blog!.unpriced, 1);
  assert.equal((await run(dir, 'budget', 'report', '--by', 'nope')).code, 2);

  assert.equal((await run(dir, 'budget', 'install-hook')).code, 0);
  assert.match((await run(dir, 'budget', 'install-hook')).text, /Already installed/);
  const settings = JSON.parse(readFileSync(join(dir, '.claude', 'settings.local.json'), 'utf8'));
  assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, 'onecrew budget guard');

  // The guard reads the hook payload on stdin, so it runs in its own process, exactly as Claude Code runs it.
  const guard = async (payload: unknown) => {
    const { code, text } = await s.runWith({ cwd: dir, input: JSON.stringify(payload) }, 'budget', 'guard');
    return { status: code, stderr: text, stdout: '' };
  };
  let g = await guard({ session_id: 'sess-1', cwd: dir });
  assert.equal(g.status, 2, g.stderr + g.stdout);
  assert.match(g.stderr, /Budget spent: month \$6\.00 of \$5\.00/);
  assert.equal((await run(dir, 'budget', 'unset', 'month')).code, 0);
  assert.equal((await run(dir, 'budget', 'set', 'run', '3')).code, 0);
  // A live transcript that is not in the ledger yet still counts toward the run budget.
  const transcript = join(mkdtempSync(join(tmpdir(), 'crew-tr-')), 't.jsonl');
  writeFileSync(transcript, JSON.stringify({ type: 'assistant', sessionId: 'sess-2', requestId: 'q1', timestamp: new Date().toISOString(), message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 10, output_tokens: 10 } } }) + '\n');
  g = await guard({ session_id: 'sess-2', cwd: dir, transcript_path: transcript });
  assert.equal(g.status, 0, `a cheap session passes: ${g.stderr}`);
  g = await guard({ session_id: 'sess-1', cwd: dir });
  assert.equal(g.status, 2, 'sess-1 spent $4 of a $3 run budget');
  assert.equal((await run(dir, 'budget', 'unset', 'month')).code, 2, 'unset of a missing scope is a usage error');
});

test('fleet: ready items run in parallel worktrees on their own branches; nothing is merged', async () => {
  const item = (id: string, status: string, dependsOn: string[] = []) => ({ id, title: `do ${id}`, status, priority: 1, dependsOn });
  const queue = { order: ['W-1', 'W-2', 'W-3', 'W-4'], items: { 'W-1': item('W-1', 'todo'), 'W-2': item('W-2', 'todo', ['W-1']), 'W-3': item('W-3', 'todo'), 'W-4': item('W-4', 'done') } };
  const dir = repo({ 'README.md': 'x\n', '.todo/queue.json': mapOf(queue) });
  // A stand-in agent written in Node, so the same test runs under cmd.exe and sh.
  const script = join(mkdtempSync(join(tmpdir(), 'crew-agent-')), 'agent.mjs');
  writeFileSync(script, `import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
const item = process.env.ONECREW_FLEET_ITEM;
writeFileSync('prompt.txt', readFileSync(0));
writeFileSync('out.txt', item + '\\n');
execFileSync('git', ['add', 'out.txt', 'prompt.txt']);
execFileSync('git', ['commit', '-qm', 'feat: ' + item]);
`);
  const agent = `node "${script}"`;
  const r = await run(dir, 'fleet', 'run', '--agent', agent, '--parallel', '2');
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /2 items, 2 at a time/);
  const st = json<{ jobs: { item: string; state: string; commits: number; branch: string; worktree: string }[] }>((await run(dir, 'fleet', 'status', '--json')).text);
  assert.deepEqual(st.jobs.map((j) => [j.item, j.state, j.commits, j.branch]).sort(), [['W-1', 'done', 1, 'onecrew/fleet/W-1'], ['W-3', 'done', 1, 'onecrew/fleet/W-3']]);
  assert.equal(git(dir, 'show', 'onecrew/fleet/W-1:out.txt'), 'W-1');
  assert.match(readFileSync(join(st.jobs[0]!.worktree, 'prompt.txt'), 'utf8'), /isolated git worktree/);
  assert.equal(git(dir, 'rev-list', '--count', 'main'), '1', 'main is untouched');
  assert.equal((await run(dir, 'fleet', 'clean')).code, 0);
  for (const j of st.jobs) assert.ok(!existsSync(j.worktree));
  assert.match(git(dir, 'branch', '--list', 'onecrew/fleet/*'), /crew\/fleet\/W-3/, 'branches stay for review');
  const bad = await run(dir, 'fleet', 'run', '--item', 'W-2', '--agent', 'exit 3');
  assert.equal(bad.code, 1);
  assert.match(bad.text, /failed .* W-2/);
  assert.equal((await run(dir, 'fleet', 'run', '--item', 'W-9', '--agent', 'true')).code, 1);
});

test('founder: model runner, readiness score, packs that mark gaps as missing, and playbooks', async () => {
  const dir = repo({ 'README.md': 'x\n' });
  const biz = join(dir, 'business');
  mkdirSync(join(biz, 'products', 'acme', 'evidence'), { recursive: true });
  mkdirSync(join(biz, 'company'), { recursive: true });
  writeFileSync(join(biz, 'products/acme/README.md'), '# Acme\n\nAcme sends invoices for plumbers.\n');
  writeFileSync(join(biz, 'products/acme/evidence/interview-1.md'), 'notes\n');
  writeFileSync(join(biz, 'company/team.md'), 'Ramesh\n');
  const first = await run(dir, 'founder', 'model', 'acme');
  assert.equal(first.code, 1, 'no inputs yet: a template is written');
  const inputs = join(biz, 'products/acme/finance/model-inputs.json');
  assert.ok(existsSync(inputs));
  writeFileSync(inputs, JSON.stringify({ cash: 1000, monthlyCosts: 500, customers: 0, pricePerMonth: 100, newCustomersPerMonth: 2, paymentFeePct: 0 }));
  const m = json<{ summary: { runwayMonths: number | null; breakEvenMonth: number | null; customersToCoverCosts: number; endCash: number } }>((await run(dir, 'founder', 'model', 'acme', '--months', '12', '--json')).text);
  // Month 1: 2 customers, 200 - 500 = -300 (cash 700); 2: 400-500 (600); 3: 600-500 break-even.
  assert.deepEqual(m.summary, { runwayMonths: null, breakEvenMonth: 3, customersToCoverCosts: 5, endCash: m.summary.endCash });
  const rd = json<{ score: number; max: number; rows: { item: string; score: number }[] }>((await run(dir, 'founder', 'readiness', 'acme', '--json')).text);
  assert.equal(rd.max, 100);
  assert.equal(rd.rows.find((x) => x.item === 'Team and roles')!.score, 5);
  assert.equal(rd.rows.find((x) => x.item === 'Pricing')!.score, 0);
  assert.ok(rd.score > 0 && rd.score < 100);
  const pack = await run(dir, 'founder', 'pack', 'investor', 'acme');
  assert.equal(pack.code, 0, pack.text);
  const packDir = join(biz, 'products/acme/packs', readdirSync(join(biz, 'products/acme/packs'))[0]!);
  const all = readdirSync(packDir).map((f) => readFileSync(join(packDir, f), 'utf8')).join('\n');
  assert.match(all, /Acme sends invoices for plumbers/);
  assert.match(all, /\*\*missing\*\*/, 'pricing is not written down, so it is missing, not invented');
  assert.match(all, /1 evidence documents/);
  assert.doesNotMatch(all, /\{\{\w+\}\}/);
  assert.match((await run(dir, 'founder', 'playbook')).text, /idea-validation/);
  assert.equal((await run(dir, 'founder', 'playbook', 'start', 'pricing-test', 'acme')).code, 0);
  assert.equal((await run(dir, 'founder', 'readiness', 'nope')).code, 1);
  assert.equal((await run(dir, 'founder', 'model', 'Bad Slug')).code, 2);
});

test('integrations: Linear and Jira into the work map once, evidence to GitHub and Slack, keys only to their service', async () => {
  const seen: { path: string; auth: string; body: string }[] = [];
  const api = await serve((req, text, res) => {
    seen.push({ path: req.url ?? '', auth: String(req.headers.authorization ?? ''), body: text });
    const send = (status: number, b: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(b));
    if (req.url === '/graphql') return send(200, { data: { viewer: { assignedIssues: { nodes: [{ identifier: 'LIN-1', title: 'Fix login', priority: 1 }, { identifier: 'LIN-2', title: 'Docs', priority: 0 }] } } } });
    if (req.url?.startsWith('/jira/rest/api/3/search/jql?')) return send(200, { issues: [{ key: 'OPS-7', fields: { summary: 'Rotate keys', priority: { name: 'High' } } }] });
    if (req.url === '/gh/repos/acme/shop/issues/5/comments') return send(201, { html_url: 'https://github.example/acme/shop/pull/5#c1' });
    if (req.url === '/slack') return res.writeHead(200).end('ok');
    send(404, {});
  });
  const env = { ONECREW_CLI: CLI, LINEAR_API_URL: `${api.url}/graphql`, LINEAR_API_KEY: 'lin_test', JIRA_BASE_URL: `${api.url}/jira`, JIRA_EMAIL: 'me@example.com', JIRA_API_TOKEN: 'jira_test', GITHUB_API_URL: `${api.url}/gh`, GITHUB_TOKEN: 'gh_test', SLACK_WEBHOOK_URL: `${api.url}/slack` };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  const dir = repo({ 'README.md': 'x\n' });
  git(dir, 'remote', 'add', 'origin', 'git@github.com:acme/shop.git');
  try {
    assert.match((await run(dir, 'integrations', 'status')).text, /linear\s+yes/);
    let r = await run(dir, 'integrations', 'linear', 'import');
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, /2 added to the work map, 0 already imported/);
    assert.match((await run(dir, 'integrations', 'linear', 'import')).text, /0 added to the work map, 2 already imported/);
    r = await run(dir, 'integrations', 'jira', 'import', '--jql', 'project = OPS');
    assert.match(r.text, /Jira: 1 added/);
    const q = readQueueFile(join(dir, '.todo/queue.json'))!;
    const items = Object.values(q.items).map((i) => [i.title, i.priority, i.labels[0]]);
    assert.deepEqual(items, [['[LIN-1] Fix login', 0, 'linear'], ['[LIN-2] Docs', 2, 'linear'], ['[OPS-7] Rotate keys', 1, 'jira']]);
    r = await run(dir, 'integrations', 'github', 'comment', '--pr', '5');
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, /Evidence posted: https:\/\/github\.example/);
    assert.equal((await run(dir, 'integrations', 'slack', 'post', '--text', 'shipped')).code, 0);
    const by = (p: string) => seen.filter((x) => x.path.startsWith(p));
    assert.ok(by('/graphql').every((x) => x.auth === 'lin_test'));
    assert.equal(by('/jira')[0]!.auth, `Basic ${Buffer.from('me@example.com:jira_test').toString('base64')}`);
    assert.equal(by('/gh')[0]!.auth, 'Bearer gh_test');
    assert.match(JSON.parse(by('/gh')[0]!.body).body, /crew evidence.*No gates have run/s);
    assert.deepEqual([by('/slack')[0]!.auth, JSON.parse(by('/slack')[0]!.body)], ['', { text: 'shipped' }]);
    process.env.SLACK_WEBHOOK_URL = 'https://evil.example/hook';
    r = await run(dir, 'integrations', 'slack', 'post', '--text', 'x');
    assert.equal(r.code, 1);
    assert.match(r.text, /must be a https:\/\/hooks\.slack\.com\//);
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    await api.close();
  }
});

test('fleet run and reports read the work map from the folder the repository names', async () => {
  const queue = { order: ['W-1', 'W-2'], items: { 'W-1': { id: 'W-1', title: 'named folder', status: 'todo', priority: 1, dependsOn: [] }, 'W-2': { id: 'W-2', title: 'finished in the named folder', status: 'done', doneAt: Date.now(), priority: 1, dependsOn: [] } } };
  const dir = repo({ 'README.md': 'x\n', '.work/queue.json': mapOf(queue), '.onecrew/standards.json': JSON.stringify({ version: 1, project: 'named', workDir: '.work' }) });
  assert.match((await run(dir, 'fleet', 'run', '--agent', 'node -e 0', '--parallel', '1')).text, /1 item, 1 at a time/);
  await run(dir, 'fleet', 'clean');
  assert.equal((await run(dir, 'reports', 'build', '--out', 'out.html')).code, 0);
  assert.match(readFileSync(join(dir, 'out.html'), 'utf8'), /finished in the named folder/);
});

test('fleet fix: a finding becomes a branch only when it follows the rules, and the base is never touched', async () => {
  const item = (id: string, title: string) => ({ id, title, status: 'todo', priority: 1, dependsOn: [], labels: ['schedule'] });
  const queue = { order: ['W-1'], items: { 'W-1': item('W-1', 'Scheduled lint: found problems') } };
  const standards = { workDir: '.work', baseBranch: 'main', protectedPaths: [{ glob: '**/*.lock', why: 'a resolved lockfile' }] };
  const dir = repo({ 'app.txt': 'broken\n', '.work/queue.json': mapOf(queue), '.work/items/W-1.md': '# W-1\nFAIL app.txt says broken\n', '.onecrew/standards.json': JSON.stringify(standards) });
  const script = join(mkdtempSync(join(tmpdir(), 'crew-fix-')), 'agent.mjs');
  // The stand-in does what AGENT_MODE says, as a good or a careless agent would.
  writeFileSync(script, `import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const mode = process.env.AGENT_MODE;
writeFileSync(process.env.AGENT_PROMPT, readFileSync(0));
const commit = () => { execFileSync('git', ['add', '-A']); execFileSync('git', ['commit', '-qm', 'fix: ' + mode]); };
if (mode === 'none') process.exit(0);
writeFileSync('app.txt', 'fixed\\n');
if (mode === 'guard') { mkdirSync('.onecrew', { recursive: true }); writeFileSync('.onecrew/standards.json', '{}'); }
if (mode === 'lock') writeFileSync('yarn.lock', 'x');
if (mode === 'big') for (let i = 0; i < 4; i++) writeFileSync('f' + i + '.txt', 'x');
if (mode === 'bad') writeFileSync('app.txt', 'still broken\\n');
if (mode === 'dirty') { commit(); writeFileSync('left.txt', 'x'); process.exit(0); }
commit();
`);
  const prompt = join(mkdtempSync(join(tmpdir(), 'crew-prompt-')), 'p.txt');
  const check = `node -e "process.exit(require('fs').readFileSync('app.txt','utf8').startsWith('fixed')?0:1)"`;
  const fix = async (mode: string, ...extra: string[]) => {
    process.env.AGENT_MODE = mode;
    process.env.AGENT_PROMPT = prompt;
    git(dir, 'worktree', 'prune');
    return run(dir, 'fleet', 'fix', '--agent', `node "${script}"`, '--check', check, '--retry', ...extra);
  };
  const start = git(dir, 'rev-parse', 'main');
  const clean = async () => { await run(dir, 'fleet', 'clean', '--force'); git(dir, 'branch', '-D', 'onecrew/fleet/W-1'); };

  for (const [mode, why] of [['none', /no change/], ['guard', /holds the rules and checks/], ['lock', /resolved lockfile/], ['bad', /checks failed/], ['dirty', /uncommitted changes/]] as const) {
    const r = await fix(mode);
    assert.equal(r.code, 1, `${mode}: ${r.text}`);
    assert.match(r.text, why, mode);
    if (mode !== 'none') await clean();
    else await run(dir, 'fleet', 'clean', '--force').then(() => git(dir, 'branch', '-D', 'onecrew/fleet/W-1'));
  }
  const big = await fix('big', '--max-files', '3');
  assert.match(big.text, /changed 5 files; the limit is 3/);
  await clean();

  const good = await fix('good');
  assert.equal(good.code, 0, good.text);
  assert.match(good.text, /ready: 1 file\(s\), checks passed/);
  assert.match(readFileSync(prompt, 'utf8'), /data about the problem[\s\S]*FAIL app\.txt says broken/);
  assert.equal(git(dir, 'show', 'onecrew/fleet/W-1:app.txt'), 'fixed');
  const again = await run(dir, 'fleet', 'fix', '--agent', 'exit 9', '--check', check);
  assert.match(again.text, /already has a branch/, 'a proposed finding is not paid for twice');

  // --pr pushes the work branch only; with no GitHub remote the pull request itself fails and says so.
  const remote = mkdtempSync(join(tmpdir(), 'crew-remote-'));
  git(remote, 'init', '-q', '--bare');
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', 'origin', 'main');
  await clean();
  const pr = await fix('good', '--pr');
  assert.match(pr.text, /branch is pushed, but the pull request was not opened/);
  assert.equal(git(remote, 'rev-parse', 'main'), start, 'main was not pushed');
  assert.equal(git(remote, 'show', 'onecrew/fleet/W-1:app.txt'), 'fixed');
  assert.equal(git(dir, 'rev-parse', 'main'), start);

  // Without the standards kit and without --check, nothing can prove a fix, so none is accepted.
  const bare = repo({ 'app.txt': 'broken\n', '.todo/queue.json': mapOf(queue) });
  process.env.AGENT_MODE = 'good';
  const unproven = await run(bare, 'fleet', 'fix', '--agent', `node "${script}"`);
  assert.equal(unproven.code, 1);
  assert.match(unproven.text, /there is no check to prove it/);
  await run(bare, 'fleet', 'clean', '--force');
});

test('fleet compare: agents do the same item side by side, are checked the same way, and nothing is merged', async () => {
  const queue = { order: ['W-1'], items: { 'W-1': { id: 'W-1', title: 'Say hello', status: 'todo', priority: 1, dependsOn: [] } } };
  const dir = repo({ 'app.txt': 'start', '.todo/queue.json': mapOf(queue) });
  const script = join(mkdtempSync(join(tmpdir(), 'crew-compare-')), 'agent.mjs');
  // Claude commits a good change, Codex leaves a wrong one uncommitted, Gemini does nothing.
  writeFileSync(script, `import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const who = process.env.ONECREW_FLEET_PROVIDER;
if (who === 'gemini') process.exit(0);
writeFileSync('app.txt', who === 'claude' ? 'hello' : 'goodbye');
if (who === 'claude') execFileSync('git', ['commit', '-qam', 'feat: hello']);
`);
  const check = `node -e "process.exit(require('fs').readFileSync('app.txt','utf8')==='hello'?0:1)"`;
  const main = git(dir, 'rev-parse', 'main');
  const r = await run(dir, 'fleet', 'compare', 'W-1', '--agents', 'claude,codex,gemini', '--agent', `node "${script}"`, '--check', check, '--json');
  assert.equal(r.code, 0, r.text);
  const { rows } = json<{ rows: { agent: string; result: string; commits: number; files: number; branch: string }[] }>(r.text.slice(r.text.indexOf('{')));
  assert.deepEqual(rows.map((x) => [x.agent, x.result, x.commits, x.files]), [['claude', 'passed', 1, 1], ['codex', 'failed', 0, 1], ['gemini', 'no change', 0, 0]]);
  assert.equal(rows[0]!.branch, 'onecrew/fleet/W-1-claude');
  assert.equal(git(dir, 'rev-parse', 'main'), main, 'nothing was merged');
  const again = await run(dir, 'fleet', 'compare', 'W-1', '--agents', 'claude,codex', '--agent', 'exit 0');
  assert.equal(again.code, 1);
  assert.match(again.text, /already compared/);
  assert.equal((await run(dir, 'fleet', 'compare', 'W-1', '--agents', 'claude')).code, 1);
  assert.equal((await run(dir, 'fleet', 'compare', 'W-1', '--agents', 'claude,vim')).code, 2);
  await run(dir, 'fleet', 'clean', '--force');
});

