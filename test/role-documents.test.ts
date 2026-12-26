// The document output: an approved repo-doc finding becomes one file on its own branch with one draft pull
// request, a later approval updates that pull request, and what a person makes of an item goes where they say.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { GitHubApi } from '../src/core/roles/github.ts';
import { parsePack } from '../src/core/roles/pack.ts';
import { answerItem, inboxEntries, type Where } from '../src/core/roles/service.ts';
import { addNote, recordRun, RoleStore, type RawFinding } from '../src/core/roles/store.ts';

const pack = (outputs: string, extra: string): string => `---
name: planner
title: Planner
description: Writes the plan the team reads each week.
sources: [repository]
outputs: [${outputs}]
autonomy:
  inbox: act
${extra}budget:
  run: 0
  month: 0
model: small
---
Write the plan.
`;
const REPO_DOC = pack('inbox, repo-doc', '  repo-doc: propose\nfolders:\n  repo-doc: .docs/plans\n');

/** A repository on a fake GitHub: branches, files per branch and pull requests, enough for the calls the output makes. */
function fakeRepo(): GitHubApi & { files: Map<string, string>; pulls: { number: number; head: string; draft: boolean }[]; calls: string[] } {
  const branches = new Map([['main', 'sha-main']]);
  const files = new Map<string, string>();
  const pulls: { number: number; head: string; draft: boolean }[] = [];
  const calls: string[] = [];
  return {
    files, pulls, calls,
    call(method, path, body) {
      calls.push(`${method} ${path}`);
      const b = body as Record<string, string | boolean> | undefined;
      if (method === 'GET' && path === 'repos/o/r') return { default_branch: 'main' };
      if (method === 'GET' && path.startsWith('repos/o/r/pulls?')) { const head = decodeURIComponent(path.split('head=')[1]!).split(':')[1]; return pulls.filter((p) => p.head === head).map((p) => ({ number: p.number, html_url: `https://github.test/o/r/pull/${p.number}` })); }
      if (method === 'GET' && path.startsWith('repos/o/r/git/ref/heads/')) { const n = path.slice('repos/o/r/git/ref/heads/'.length); if (!branches.has(n)) throw new Error('GitHub refused: Not Found (HTTP 404)'); return { object: { sha: branches.get(n) } }; }
      if (method === 'POST' && path === 'repos/o/r/git/refs') { branches.set(String(b!.ref).replace('refs/heads/', ''), String(b!.sha)); return {}; }
      if (path.startsWith('repos/o/r/contents/')) {
        const [file, q] = path.slice('repos/o/r/contents/'.length).split('?');
        if (method === 'GET') { const key = `${decodeURIComponent(q!.split('ref=')[1]!)}:${file}`; if (!files.has(key)) throw new Error('Not Found (HTTP 404)'); return { sha: `sha-of-${key}` }; }
        const key = `${b!.branch}:${file}`;
        if (files.has(key) && b!.sha !== `sha-of-${key}`) throw new Error('a file that exists needs its sha');
        files.set(key, Buffer.from(String(b!.content), 'base64').toString('utf8'));
        return {};
      }
      if (method === 'POST' && path === 'repos/o/r/pulls') { const pr = { number: 40 + pulls.length, head: String(b!.head), draft: b!.draft === true }; pulls.push(pr); return { number: pr.number, html_url: `https://github.test/o/r/pull/${pr.number}` }; }
      throw new Error(`unexpected ${method} ${path}`);
    },
  };
}

function workspace(text: string, connections: string[]): Where {
  const root = mkdtempSync(join(tmpdir(), 'crew-docs-root-'));
  const home = mkdtempSync(join(tmpdir(), 'crew-docs-home-'));
  mkdirSync(join(root, '.onecrew', 'roles', 'planner'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'roles', 'planner', 'SKILL.md'), text);
  writeFileSync(join(root, '.onecrew', 'roles.json'), JSON.stringify({ connections, enabled: [] }));
  return { root, home };
}

const run = (w: Where, text: string, f: Partial<RawFinding> = {}): string => {
  const r = parsePack(text, 'repository');
  if ('errors' in r) throw new Error(r.errors.join('; '));
  recordRun(new RoleStore(w.root, w.home), r.pack, { findings: [{ subject: 'q1', kind: 'plan', title: 'The Q1 plan', severity: 'medium', evidence: [{ source: 'repository', ref: 'README.md' }], proposal: { output: 'repo-doc', repo: 'o/r', title: 'Q1 plan', sections: { Goals: 'Ship the web pages.' } }, ...f }] });
  return inboxEntries(w).find((i) => i.kind === 'review')!.id;
};

test('an approved document opens one draft pull request with the file in the pack\'s folder', async () => {
  const w = workspace(REPO_DOC, ['repo-doc']);
  const gh = fakeRepo();
  const id = run(w, REPO_DOC);
  assert.match(inboxEntries(w)[0]!.wouldWrite[0]!, /Opens a draft pull request in o\/r that adds the document: Q1 plan/);
  const done = await answerItem(w, id, 'approve', { api: gh });
  assert.match(done.result!, /Opened the draft pull request o\/r#40 with \.docs\/plans\/q1-plan\.md/);
  assert.equal(gh.pulls.length, 1);
  assert.equal(gh.pulls[0]!.draft, true);
  const text = gh.files.get(`${gh.pulls[0]!.head}:.docs/plans/q1-plan.md`)!;
  assert.match(text, /^# Q1 plan\n\n## Goals\n\nShip the web pages\.\n\n## Evidence\n\n- repository: README\.md/);
  assert.ok(!gh.calls.some((c) => /merge|DELETE|PATCH/.test(c)), 'nothing is merged, closed or deleted');
});

test('approving the same document again updates the open pull request instead of opening another', async () => {
  const w = workspace(REPO_DOC, ['repo-doc']);
  const gh = fakeRepo();
  await answerItem(w, run(w, REPO_DOC), 'approve', { api: gh });
  // The role finds the same plan again with a change; its new Inbox item is approved too.
  const again = run(w, REPO_DOC, { title: 'The Q1 plan, revised', proposal: { output: 'repo-doc', repo: 'o/r', title: 'Q1 plan', sections: { Goals: 'Ship the web pages and the documents.' } } });
  assert.match(inboxEntries(w).find((i) => i.id === again)!.wouldWrite[0]!, /Updates the document in o\/r#40/);
  const done = await answerItem(w, again, 'approve', { api: gh });
  assert.match(done.result!, /Updated \.docs\/plans\/q1-plan\.md in the draft pull request o\/r#40/);
  assert.equal(gh.pulls.length, 1);
  assert.match(gh.files.get(`${gh.pulls[0]!.head}:.docs/plans/q1-plan.md`)!, /and the documents\./);
});

test('a Drive document goes to the folder the person chooses, and a document output needs a folder in its pack', async () => {
  const drive = pack('inbox, drive-doc', '  drive-doc: propose\n');
  const w = workspace(drive, ['drive-doc']);
  const id = run(w, drive, { proposal: { output: 'drive-doc', title: 'Q1 plan' } });
  await assert.rejects(answerItem(w, id, 'approve', { api: fakeRepo() }), /choose the Google Drive folder/);
  assert.equal(inboxEntries(w).find((i) => i.id === id)!.status, 'open', 'nothing was tried yet');
  await assert.rejects(answerItem(w, id, 'approve', { change: { folder: 'reports' } }), /that folder is not set up in the company Drive/);
  assert.equal(inboxEntries(w).find((i) => i.id === id)!.status, 'failed', 'the finding stays in the Inbox');
  const got: string[] = [];
  const done = await answerItem(w, id, 'approve', { change: { folder: 'reports', text: 'The plan, in my words.' }, hands: { drive: async (...a) => { got.push(a.join('|')); return 'Written to Reports in Google Drive: https://docs.google.com/document/d/1'; } } });
  assert.deepEqual(got, ['reports|Q1 plan|The plan, in my words.']);
  assert.deepEqual([done.status, done.result, done.url], ['done', 'Written to Reports in Google Drive', 'https://docs.google.com/document/d/1']);

  const noFolder = parsePack(pack('inbox, repo-doc', '  repo-doc: propose\n'), 'repository');
  assert.ok('errors' in noFolder && noFolder.errors.some((e) => /names the folder its documents go to/.test(e)));
  for (const bad of ['../outside', '/etc', 'a/../../b']) {
    const r = parsePack(pack('inbox, repo-doc', `  repo-doc: propose\nfolders:\n  repo-doc: ${bad}\n`), 'repository');
    assert.ok('errors' in r && r.errors.some((e) => /must be a folder inside the repository/.test(e)), bad);
  }
});

test('a person makes an issue of a report nobody proposed anything for, once, and only where they may write', async () => {
  const w = workspace(REPO_DOC, []), store = new RoleStore(w.root, w.home), made: { body: string; title: string }[] = [];
  const it = addNote(store, 'chief-of-staff', 'Monday report', ['Two pull requests wait for a review.']);
  const [entry] = inboxEntries(w);
  assert.deepEqual([entry!.draft!.to, entry!.draft!.title, entry!.draft!.text, entry!.proposed], ['issue', 'Monday report', 'Two pull requests wait for a review.', undefined]);
  const api: GitHubApi = { call: (m, p, b) => { if (p.startsWith('search/')) return { items: [] }; if (m === 'POST') { made.push(b as { body: string; title: string }); return { number: 9, html_url: 'https://github.test/o/r/issues/9' }; } return []; } };
  await assert.rejects(answerItem(w, it.id, 'approve', { api }), /proposes nothing/);
  await assert.rejects(answerItem(w, it.id, 'approve', { api, change: { to: 'issue' } }), /choose the repository/);
  await assert.rejects(answerItem(w, it.id, 'approve', { api, change: { to: 'issue', repo: 'o/r' }, mayWrite: () => { throw new Error('you may not write to o/r'); } }), /may not write/);
  await assert.rejects(answerItem(w, it.id, 'approve', { api, change: { to: 'issue', repo: 'o/r', text: `key ghp_${'a1B2'.repeat(9)}` } }), /holds a secret/);
  assert.equal(inboxEntries(w)[0]!.status, 'open');
  const done = await answerItem(w, it.id, 'approve', { api, change: { to: 'issue', repo: 'o/r', title: 'Review the two pull requests' } });
  assert.deepEqual([done.status, done.url, made.map((x) => x.title)], ['done', 'https://github.test/o/r/issues/9', ['Review the two pull requests']]);
  await assert.rejects(answerItem(w, it.id, 'approve', { api, change: { to: 'issue', repo: 'o/r' } }), /already done/);
});
