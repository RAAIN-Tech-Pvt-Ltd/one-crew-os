// The Git and Work map pages: each action goes through the repository API the `git` and `work` commands
// call, so a change made on a page is read back by the command, and the other way round.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { callRepo } from '../src/core/repo/api.ts';
import { runRepo } from '../src/core/repo/commands.ts';
import type { RepoIO } from '../src/core/repo/commands.ts';
import type { Item } from '../src/core/work/model.ts';
import { repoPagesApi } from '../src/web/repo-pages.ts';
import { WebHost } from '../src/web/server.ts';
import { stripAnsi } from '../src/ui/ansi.ts';
import { makeRepo } from './helpers.ts';

function terminal(root: string): RepoIO & { text: () => string } {
  const lines: string[] = [];
  return {
    text: () => stripAnsi(lines.join('\n')),
    call: <T>(m: string, p?: unknown) => callRepo(root, m, p) as Promise<T>,
    out: (t) => lines.push(t), json: false, cwd: root, who: { session: 's-terminal', agent: 'human' }, ask: null,
  };
}

async function signedIn(host: WebHost) {
  const started = await host.start();
  const base = `http://127.0.0.1:${started.port}`;
  const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual', headers: { connection: 'close' } });
  await login.arrayBuffer();
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const read = async <T>(path: string): Promise<T> => (await fetch(base + path, { headers: { cookie, connection: 'close' } })).json() as Promise<T>;
  const { csrf } = await read<{ csrf: string }>('/api/session');
  let n = 0;
  const post = async (name: string, body: object) => {
    const r = await fetch(`${base}/api/action/${name}`, { method: 'POST', headers: { cookie, connection: 'close', 'content-type': 'application/json', 'x-onecrew-csrf': csrf, origin: base, 'idempotency-key': `repo-pages-${++n}` }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as { error?: string; result?: unknown } };
  };
  const said = async (path: string): Promise<string> => (await fetch(base + path, { headers: { cookie, connection: 'close' } })).text();
  return { read, said, post };
}

const stop = async (host: WebHost): Promise<void> => { await new Promise((r) => setTimeout(r, 100)); await host.stop(); };

test('the Git and Work map pages make the same changes as the git and work commands', async () => {
  const r = makeRepo({ 'README.md': 'x\n' });
  r.run('switch', '-q', '-c', 'feature');
  const host = new WebHost(repoPagesApi(r.root));
  try {
    const s = await signedIn(host);

    // Git: the page reads the status the command prints, and commits, pushes and pulls through the same service.
    r.write('README.md', 'changed on the web\n');
    const git = await s.read<{ status: { branch: string; unstaged: { path: string }[] }; log: { subject: string }[] }>('/api/git');
    assert.equal(git.status.branch, 'feature');
    assert.deepEqual(git.status.unstaged.map((f) => f.path), ['README.md']);
    assert.equal(git.log[0]?.subject, 'chore: init');
    assert.match((await s.read<{ diff: string }>('/api/git?file=README.md')).diff, /^-x\n\+changed on the web$/m);
    assert.match((await s.read<{ diff: string }>('/api/git?commit=' + r.run('rev-parse', '--short', 'HEAD').trim())).diff, /^chore: init\n[\s\S]*^\+x$/m);
    for (const q of ['file=../../etc/passwd', 'file=nothing.md', 'commit=--output%3Dx', 'commit=HEAD']) assert.match(await s.said('/api/git?' + q), /not uncommitted|is not a commit/, q);
    assert.match((await s.post('git-commit', { message: '' })).body.error ?? '', /message is required/);
    assert.match((await s.post('git-commit', { message: 'feat: <what this change does, in the imperative>' , all: true })).body.error ?? '', /placeholder/);
    assert.match((await s.post('git-commit', { message: 'docs: say what changed' })).body.error ?? '', /nothing is staged/, 'without staging, as in the terminal');
    assert.equal((await s.post('git-commit', { message: 'docs: say what changed', all: true })).status, 200);
    const log = terminal(r.root);
    assert.equal(await runRepo(['git', 'log', '1'], log), 0);
    assert.match(log.text(), /docs: say what changed/, 'the terminal sees the commit the web made');
    assert.equal((await s.post('git-push', {})).status, 409, 'a push without confirm is refused, as the terminal asks first');
    assert.equal((await s.post('git-push', { confirm: true })).status, 200);
    assert.match(execFileSync('git', ['--git-dir', r.origin, 'log', '-1', '--format=%s', 'feature'], { encoding: 'utf8' }), /docs: say what changed/);
    // Another clone pushes; the web pulls it, and the terminal sees it.
    const other = join(mkdtempSync(join(tmpdir(), 'crew-other-')), 'c');
    execFileSync('git', ['clone', '-q', '-b', 'feature', r.origin, other]);
    for (const a of [['config', 'user.email', 'o@example.com'], ['config', 'user.name', 'Other'], ['commit', '-q', '--allow-empty', '-m', 'chore: from another clone'], ['push', '-q']]) execFileSync('git', ['-C', other, ...a]);
    assert.equal((await s.post('git-pull', {})).status, 200);
    const pulled = terminal(r.root);
    await runRepo(['git', 'log', '1'], pulled);
    assert.match(pulled.text(), /from another clone/);

    // Work map: an item added in the terminal is claimed, noted and finished on the web.
    const t = terminal(r.root);
    await runRepo(['work', 'add', 'Fix the login'], t);
    await runRepo(['work', 'add', 'Write the docs'], t);
    const work = await s.read<{ items: Item[] }>('/api/work');
    assert.deepEqual(work.items.map((i) => i.title), ['Fix the login', 'Write the docs']);
    const [first, second] = work.items as [Item, Item];
    assert.equal((await s.post('work-claim', { id: first.id })).status, 200);
    assert.equal((await s.post('work-note', { id: first.id, text: 'the form posts twice' })).status, 200);
    const listed = terminal(r.root);
    await runRepo(['work', 'list'], listed);
    assert.match(listed.text(), new RegExp(`${first.id}.*Fix the login`));
    assert.equal(((await callRepo(r.root, 'work.list', {})) as Item[]).find((i) => i.id === first.id)?.claim?.session, 'web', 'the terminal sees the web holds it');
    // The terminal claims the second; the web may take it over only with confirm.
    await runRepo(['work', 'start', second.id], terminal(r.root));
    assert.match((await s.post('work-claim', { id: second.id })).body.error ?? '', /held by human session s-termin/);
    assert.match((await s.post('work-claim', { id: second.id, take: true })).body.error ?? '', /needs confirm/);
    assert.equal((await s.post('work-claim', { id: second.id, take: true, confirm: true })).status, 200);
    // Done needs evidence: no checks are set up here, which the service accepts, as `work done` does.
    const done = await s.post('work-done', { id: first.id });
    assert.equal(done.status, 200, done.body.error);
    const after = terminal(r.root);
    await runRepo(['work', 'list'], after);
    assert.doesNotMatch(after.text(), /Fix the login/, 'the terminal no longer lists what the web finished');
  } finally { await stop(host); }
});

test('the Git page reads GitHub work and every GitHub write is confirmed and sent as the terminal sends it (issue 80)', async () => {
  const sent: { m: string; p: unknown }[] = [];
  const call = async (m: string, p: object = {}): Promise<unknown> => {
    sent.push({ m, p });
    if (m === 'pr.list') return [{ number: 12, title: 'Add board moves', isDraft: false, headRefName: 'feature/a', url: 'https://github.com/o/r/pull/12', checks: 'fail', review: 'CHANGES_REQUESTED' }];
    if (m === 'issue.list') throw new Error('HTTP 502\nmore');
    if (m === 'pr.updates') return { first: false, since: 't', updates: [{ number: 12, kind: 'check-failed', text: 'check failed: test', title: 'Add board moves', url: '' }] };
    return 'ok';
  };
  const host = new WebHost(repoPagesApi('/nowhere', call));
  try {
    const s = await signedIn(host);
    const g = await s.read<{ pulls: { checks: string }[]; issues: unknown; updates: { text: string }[]; first: boolean }>('/api/github');
    assert.equal(g.pulls[0]!.checks, 'fail');
    assert.equal(g.issues, null, 'a part GitHub did not answer is left out, the rest still shows');
    assert.deepEqual(g.updates.map((u) => u.text), ['check failed: test']);
    assert.deepEqual(sent.find((x) => x.m === 'pr.updates')!.p, { peek: true }, 'reading the page marks nothing seen');

    sent.length = 0;
    for (const [name, body] of [['pr-comment', { number: 12, text: 'hi' }], ['pr-review', { number: 12, verdict: 'approve' }], ['issue-comment', { number: 80, text: 'hi' }], ['issue-close', { number: 80 }]] as const) {
      assert.equal((await s.post(name, body)).status, 409, `${name} without confirm is refused`);
    }
    assert.equal(sent.length, 0, 'nothing reached GitHub unconfirmed');

    assert.equal((await s.post('pr-comment', { number: '#12', text: 'looks right', confirm: true })).status, 200);
    await s.post('pr-review', { number: 12, verdict: 'changes', text: 'add a test', confirm: true });
    await s.post('issue-comment', { number: 80, text: 'done in #319', confirm: true });
    await s.post('issue-close', { number: 80, confirm: true });
    await s.post('pr-updates-seen', {});
    assert.deepEqual(sent.map((x) => [x.m, x.p]), [
      ['pr.comment', { ref: '12', text: 'looks right', yes: true }],
      ['pr.review', { ref: '12', verdict: 'changes', text: 'add a test', yes: true }],
      ['issue.comment', { ref: '80', text: 'done in #319', yes: true }],
      ['issue.state', { ref: '80', to: 'completed', yes: true }],
      ['pr.updates', { peek: false }],
    ]);
    assert.match((await s.post('pr-comment', { number: '12; rm', text: 'x', confirm: true })).body.error ?? '', /a number is required/);
    assert.match((await s.post('pr-review', { number: 12, verdict: 'merge', confirm: true })).body.error ?? '', /approve, changes or comment/);
    assert.match((await s.post('issue-comment', { number: 80, text: '', confirm: true })).body.error ?? '', /a comment is required/);
  } finally {
    await stop(host);
  }
});

test('the Git page gets a person off the base branch, and adds a new file', async () => {
  const r = makeRepo({ 'README.md': 'x\n' });
  const host = new WebHost(repoPagesApi(r.root));
  try {
    const s = await signedIn(host);
    r.write('new.md', 'new\n');
    const refused = (await s.post('git-commit', { message: 'docs: add a page', all: true })).body.error ?? '';
    assert.match(refused, /Press New branch first/, 'the way out is one the page has');
    assert.doesNotMatch(refused, /--to-base/);
    assert.equal((await s.post('git-branch', { name: 'docs/page' })).status, 200);
    assert.match((await s.post('git-commit', { message: 'docs: add a page', all: true })).body.error ?? '', /nothing is staged/, 'a new file goes in only when it is included');
    assert.equal((await s.post('git-stage', { files: ['new.md'] })).status, 200);
    assert.equal((await s.post('git-unstage', { files: ['new.md'] })).status, 200);
    assert.match((await s.post('git-stage', { files: [] })).body.error ?? '', /choose a file/);
    assert.equal((await s.post('git-stage', { files: ['new.md'] })).status, 200);
    const made = await s.post('git-commit', { message: 'docs: add a page' });
    assert.equal(made.status, 200);
    assert.match(JSON.stringify(made.body), /Committed [0-9a-f]{7} on docs\/page/, 'what was made is named');
    const git = await s.read<{ status: { branch: string; clean: boolean }; log: { subject: string }[] }>('/api/git');
    assert.deepEqual([git.status.branch, git.status.clean, git.log[0]?.subject], ['docs/page', true, 'docs: add a page']);
  } finally { await stop(host); }
});
