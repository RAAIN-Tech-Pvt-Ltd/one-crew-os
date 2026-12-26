// The chat reads issues, pull requests, boards, releases and checks, and only of the repositories the asker may read.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runProvider } from '../src/core/agentops/providers.ts';
import { searchGitHub } from '../src/core/chat/github.ts';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'crew-chat-gh-'));
const issue = (n: number, title: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({ number: n, title, state: 'open', user: { login: 'ana' }, labels: [], assignees: [], updated_at: '2026-12-01T00:00:00Z', created_at: '2026-11-01T00:00:00Z', body: '', ...o });
function world() {
  const calls: string[] = [], rows: Record<string, Record<string, unknown>[]> = {
    'acme/shop': [
      ...Array.from({ length: 230 }, (_, i) => issue(i + 100, `Chore ${i}`, { state: 'closed', closed_at: '2026-10-01T00:00:00Z' })),
      issue(12, 'Checkout fails with Visa', { labels: [{ name: 'bug' }], assignees: [{ login: 'lee' }], body: 'Card is declined.' }),
      issue(13, 'Fix the checkout', { pull_request: { merged_at: null }, body: 'Closes #12' }), issue(14, 'Dark theme'),
    ],
    'acme/payroll': [issue(1, 'Checkout of salaries', { body: 'secret 90000' })],
  };
  const gh = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    calls.push(path);
    if (path === 'graphql') {
      const q = (body as { query: string }).query;
      if (!q.includes('organization')) return { data: {} };
      const item = (repo: string, n: number, v: string): object => ({ fieldValues: { nodes: [{ v, field: { name: 'Status' } }] }, content: { __typename: 'Issue', number: n, repository: { nameWithOwner: repo } } });
      return { data: { organization: { projectsV2: { nodes: [{ id: 'P', title: 'Roadmap', url: 'https://github.com/orgs/acme/projects/1', items: { nodes: [item('acme/shop', 12, 'In progress'), item('acme/payroll', 1, 'Secret status'), { fieldValues: { nodes: [] }, content: { __typename: 'DraftIssue', title: 'Buy a rival' } }], pageInfo: { hasNextPage: false } } }] } } } };
    }
    assert.equal(method, 'GET');
    const m = /^repos\/([^/]+\/[^/]+)\/issues\?.*&page=(\d+)(&since=)?/.exec(path);
    if (m) return m[3] ? [] : rows[m[1]!]!.slice((Number(m[2]) - 1) * 100, Number(m[2]) * 100);
    if (path.includes('issues/12/comments')) return [{ user: { login: 'lee' }, created_at: '2026-12-02', body: 'Only for amounts over 100.' }];
    if (path.includes('pulls/13/reviews')) return [{ user: { login: 'kim' }, state: 'CHANGES_REQUESTED', body: 'Add a test' }];
    if (path.includes('pulls/13/files')) return [{ filename: 'src/pay.ts' }];
    if (path.includes('/releases')) return [{ tag_name: 'v2', published_at: '2026-12-03', body: 'Faster' }];
    if (path.includes('/actions/runs')) return { workflow_runs: [{ name: 'ci', head_branch: 'main', status: 'completed', conclusion: 'failure', created_at: '2026-12-04', display_title: 'Merge' }] };
    return [];
  };
  return { gh, calls };
}
const all = (r: { evidence: { ref: string; text: string }[] }): string => r.evidence.map((e) => `${e.ref}\n${e.text}`).join('\n');

test('every issue is counted, the ones asked about are read with their talk, and each has its address', async () => {
  const { gh, calls } = world(), home = tmp(), src = { gh, repos: ['acme/shop'], login: 'lee' };
  const r = await searchGitHub(src, 'Why does checkout fail with Visa?', { home }), t = all(r);
  assert.equal(r.evidence[0]!.url, 'https://github.com/acme/shop/issues/12');
  assert.match(r.evidence[0]!.text, /open issue; labels bug; assigned to lee; board Roadmap: Status In progress[\s\S]*Card is declined\.[\s\S]*Comment by lee.*over 100/);
  assert.match(t, /acme\/shop#13[\s\S]*Review by kim: changes requested Add a test[\s\S]*src\/pay\.ts/);
  assert.ok(r.evidence.some((e) => e.url === 'https://github.com/acme/shop/pull/13'));
  assert.match(t, /acme\/shop: 2 open and 230 closed issues; 1 open, 0 merged and 0 closed pull requests\. Open issues by label: bug 1/);
  assert.match(t, /is lee on GitHub/);
  assert.ok(r.evidence.every((e) => e.url?.startsWith('https://github.com/')), 'each one opens');
  const before = calls.length;
  await searchGitHub(src, 'What about #14?', { home, now: Date.now() + 61_000 });
  assert.ok(calls.slice(before).filter((c) => c.includes('/issues?')).every((c) => c.includes('&since=')), 'only what changed is read again');
});

test('nothing of a repository the asker may not read is told, also not through a board', async () => {
  const { gh, calls } = world(), t = all(await searchGitHub({ gh, repos: ['acme/shop'] }, 'checkout salaries roadmap', { home: tmp() }));
  assert.doesNotMatch(t, /payroll|90000|Secret status|Buy a rival/);
  assert.ok(!calls.some((c) => c.includes('payroll')));
  assert.match(all(await searchGitHub({ gh, repos: ['acme/shop'], all: true }, 'roadmap', { home: tmp() })), /Buy a rival/);
});

test('releases and checks come with a question about them, and what cannot be read is said', async () => {
  const { gh } = world();
  assert.match(all(await searchGitHub({ gh, repos: ['acme/shop'] }, 'Did the build fail after the release?', { home: tmp() })), /v2, 2026-12-03: Faster[\s\S]*ci on main: failure/);
  const r = await searchGitHub({ gh: async (m, p, b) => { if (p === 'graphql') throw new Error('needs one of the following scopes: read:project'); if (p.includes('other')) throw new Error('GitHub said no'); return gh(m, p, b); }, repos: ['other1/shop', 'acme/other'] }, 'x', { home: tmp() });
  assert.match(r.notes.join('\n'), /gh auth refresh -s read:project/);
  assert.match(r.notes.join('\n'), /acme\/other: its issues could not be read: GitHub said no/);
});

test('Codex is followed word by word through its app server, and asked the old way when it has none', async () => {
  const texts: string[] = [], said: string[] = [], account = { id: 'c', provider: 'codex' } as never, extraArgs = ['--skip-git-repo-check', '--sandbox', 'read-only', '-c', 'features.shell_tool=false'];
  const r = await runProvider({ account, prompt: 'Hi', cwd: '.', model: 'm', effort: 'low', extraArgs }, (cmd, args, o) => new Promise((ok) => {
    assert.deepEqual([cmd, ...args], ['codex', 'app-server', '-c', 'features.shell_tool=false']);
    const tell = (...m: object[]): void => o.onOut!(m.map((x) => `${JSON.stringify(x)}\n`).join(''), hear);
    const hear = (t?: string): void => {
      if (t === undefined) return ok({ code: 0, stdout: 'raw', stderr: '' });
      said.push(t);
      if (t.includes('thread/start')) tell({ id: 2, result: { thread: { id: 'T' } } });
      if (t.includes('turn/start')) tell({ id: 9, method: 'item/commandExecution/requestApproval', params: {} }, { method: 'item/started', params: { item: { type: 'agentMessage' } } }, { method: 'item/agentMessage/delta', params: { delta: 'Hel' } }, { method: 'item/agentMessage/delta', params: { delta: 'lo' } }, { method: 'item/completed', params: { item: { type: 'agentMessage', text: 'Hello' } } }, { method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: { inputTokens: 10, cachedInputTokens: 4, outputTokens: 2 } } } }, { method: 'turn/completed', params: { turn: { status: 'completed' } } });
    };
    tell({ id: 1, result: {} });
  }), 1_000, { onText: (t) => texts.push(t) });
  assert.deepEqual([r.text, r.isError, r.usage], ['Hello', false, { inputTokens: 6, outputTokens: 2, cacheReadTokens: 4, cacheWriteTokens: 0 }]);
  assert.deepEqual(texts, ['', 'Hel', 'Hello']);
  assert.match(said.join(''), /"sandbox":"read-only","approvalPolicy":"never"/);
  assert.match(said.join(''), /"id":9,"error"/, 'what it asks to do is refused');
  const old: string[][] = [];
  const o = await runProvider({ account, prompt: 'Hi', cwd: '.', extraArgs }, async (_c, args) => { old.push(args); return args[0] === 'exec' ? { code: 0, stdout: 'Hello', stderr: '' } : { code: 2, stdout: '', stderr: 'unknown command' }; }, 1_000, { onText: () => undefined });
  assert.equal(o.text, 'Hello');
  assert.deepEqual(old.map((a) => a[0]), ['app-server', 'exec']);
});
