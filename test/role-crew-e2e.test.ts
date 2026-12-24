// The role crew end to end (issue 243): a role switched on runs from the schedule, its finding waits in the Inbox, a
// person approves it on the web, one issue is filed, and the same finding found again adds a comment, not a new issue.
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { roleCommand } from '../src/core/roles/cli.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';
import { inboxEntries } from '../src/core/roles/service.ts';
import { roleJobId } from '../src/core/roles/triggers.ts';
import { readSchedule, tick } from '../src/core/schedule/run.ts';
import { rolePagesApi } from '../src/web/pages.ts';
import { WebHost } from '../src/web/server.ts';

const REPO = 'example-org/app';
const SRC = join(import.meta.dirname, '..', 'src');

/** A fixture repository: a git repository whose roles settings connect one GitHub repository. */
function fixtureRepository(): { root: string; home: string } {
  const root = mkdtempSync(join(tmpdir(), 'crew-e2e-root-'));
  const home = mkdtempSync(join(tmpdir(), 'crew-e2e-home-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'roles.json'), JSON.stringify({ connections: ['ci', 'pull-requests', 'releases', 'github-issue'], enabled: [], repositories: [REPO] }));
  return { root, home };
}

/**
 * What the schedule starts in place of `onecrew`: the same role command, with GitHub answered from a recording whose
 * last ten pipeline runs all failed. The schedule runs it as its own process, as it runs the real command.
 */
function scheduledOnecrew(home: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'crew-e2e-bin-'));
  const script = join(dir, 'onecrew.ts');
  writeFileSync(script, `import { roleCommand } from ${JSON.stringify(pathToFileURL(join(SRC, 'core', 'roles', 'cli.ts')).href)};
const api = { call: (_m, path) => path.startsWith(${JSON.stringify(`repos/${REPO}/actions/runs?status=completed`)})
  ? { workflow_runs: Array.from({ length: 10 }, (_, i) => ({ conclusion: 'failure', html_url: 'https://github.test/runs/' + i })) }
  : {} };
const [command, ...args] = process.argv.slice(2);
if (command !== 'role') throw new Error('only the role command is recorded here, not ' + command);
process.exitCode = await roleCommand(args, process.cwd(), (t) => console.log(t), { home: ${JSON.stringify(home)}, api });
`);
  return [process.execPath, script];
}

/** GitHub's issues for the repository: filed, searched by the finding's marker, and commented on. */
function issues(): GitHubApi & { filed: { number: number; state: string; body: string }[]; comments: string[] } {
  const api = {
    filed: [] as { number: number; state: string; body: string }[],
    comments: [] as string[],
    call(method: string, path: string, body?: unknown) {
      if (path.startsWith('search/issues')) {
        const q = decodeURIComponent(path);
        return { items: api.filed.filter((i) => q.includes(i.body.match(/onecrew-finding:([^ ]+) -->/)?.[1] ?? '\0')) };
      }
      if (method === 'POST' && path === `repos/${REPO}/issues`) {
        const issue = { number: 40 + api.filed.length + 2, state: 'open', body: (body as { body: string }).body };
        api.filed.push(issue);
        return { ...issue, html_url: `https://github.test/${REPO}/issues/${issue.number}` };
      }
      if (method === 'POST' && /\/issues\/\d+\/comments$/.test(path)) { api.comments.push(path); return {}; }
      if (method === 'GET') return api.filed.find((i) => path.endsWith(`/issues/${i.number}`)) ?? {};
      return {};
    },
  };
  return api;
}

const switchOn = async (root: string, home: string, name: string): Promise<void> => {
  const said: string[] = [];
  assert.equal(await roleCommand(['on', name], root, (t) => said.push(t), { home }), 0, said.join('\n'));
};

async function approveOnWeb(root: string, home: string, github: GitHubApi, id: string): Promise<{ status: number; body: { error?: string; result?: { status?: string } } }> {
  const host = new WebHost(rolePagesApi({ root, home }, github));
  try {
    const started = await host.start();
    const base = `http://127.0.0.1:${started.port}`;
    const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual', headers: { connection: 'close' } });
    await login.arrayBuffer();
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const { csrf } = (await (await fetch(`${base}/api/session`, { headers: { cookie, connection: 'close' } })).json()) as { csrf: string };
    const r = await fetch(`${base}/api/action/inbox-approve`, { method: 'POST', headers: { cookie, connection: 'close', 'content-type': 'application/json', 'x-onecrew-csrf': csrf, origin: base, 'idempotency-key': `e2e-${id}` }, body: JSON.stringify({ id, confirm: true }) });
    return { status: r.status, body: (await r.json()) as { error?: string; result?: { status?: string } } };
  } finally { await new Promise((r) => setTimeout(r, 100)); await host.stop(); }
}

test('a role runs on its schedule, a person approves its finding on the web, and one issue is filed however often it is found', async () => {
  const { root, home } = fixtureRepository();
  await switchOn(root, home, 'cto');
  const job = roleJobId('cto');
  assert.ok(readSchedule(root).jobs.some((j) => j.id === job), 'switching the role on scheduled it');
  const deps = { root, home, onecrew: scheduledOnecrew(home), store: null };

  // The schedule runs the role; its finding waits in the Inbox and nothing is filed yet.
  const first = await tick(deps, [job]);
  assert.deepEqual(first.ran.map((r) => [r.job, r.exitCode]), [[job, 0]], first.ran.map((r) => r.tail.join('\n')).join('\n'));
  const [item, ...rest] = inboxEntries({ root, home });
  assert.equal(rest.length, 0);
  assert.match(item!.title, /last ten pipeline runs in example-org\/app failed/);

  // A person approves it in the web Inbox: one issue, carrying the finding's marker.
  const github = issues();
  const approved = await approveOnWeb(root, home, github, item!.id);
  assert.equal(approved.status, 200, approved.body.error);
  assert.equal(approved.body.result?.status, 'done');
  assert.equal(github.filed.length, 1);
  assert.match(github.filed[0]!.body, /<!-- onecrew-finding:\S+ -->/);

  // The next scheduled run finds the same thing: it comes back once for a person to see, and approving it adds a
  // comment to the issue already filed instead of a second issue.
  const second = await tick({ ...deps, now: () => Date.now() + 86_400_000 }, [job]);
  assert.equal(second.ran[0]!.exitCode, 0);
  const back = inboxEntries({ root, home });
  assert.equal(back.length, 1);
  assert.notEqual(back[0]!.id, item!.id);
  assert.equal(github.filed.length, 1, 'finding it again files nothing by itself');
  assert.equal((await approveOnWeb(root, home, github, back[0]!.id)).status, 200);
  assert.equal(github.filed.length, 1);
  assert.deepEqual(github.comments, [`repos/${REPO}/issues/${github.filed[0]!.number}/comments`]);

  // A teammate's machine, which never saw that issue, runs the same role on the same repository and approves its own
  // item: GitHub's search finds the issue by its marker, so it gets a comment, not a second issue.
  const mate = mkdtempSync(join(tmpdir(), 'crew-e2e-mate-'));
  await switchOn(root, mate, 'cto');
  await tick({ root, home: mate, onecrew: scheduledOnecrew(mate), store: null }, [job]);
  const [theirs] = inboxEntries({ root, home: mate });
  const again = await approveOnWeb(root, mate, github, theirs!.id);
  assert.equal(again.status, 200, again.body.error);
  assert.equal(github.filed.length, 1, 'still one issue');
  assert.equal(github.comments.length, 2);
});
