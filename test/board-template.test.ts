// Ready-made boards against a stand-in GitHub that keeps what is written: a template applied twice changes nothing the
// second time, an issue goes from backlog to released with no card moved by hand, and what is missing is said.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { queueText } from '../src/core/work/queue-file.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { boardCommand } from '../src/core/board/cli.ts';
import { hiddenCards, needed } from '../src/core/board/hidden.ts';
import { TEMPLATES } from '../src/core/board/template.ts';

interface Issue { number: number; state: string; labels: string[]; fields: Record<string, string> }
interface Pull { number: number; isDraft: boolean; state: string; body: string; reviewDecision: string; statusCheckRollup: { name: string; conclusion: string }[] }

/** A GitHub with one repository and the projects made in it. */
function github(o: { person?: boolean } = {}) {
  const field = (id: string, name: string, options?: string[]) => ({ id, name, ...(options ? { options: options.map((n, i) => ({ id: `${id}-${i}`, name: n })) } : {}) });
  const s = {
    made: false, fields: [field('f0', 'Title'), field('f1', 'Status', ['Todo', 'In Progress', 'Done'])], views: [{ name: 'View 1', layout: 'TABLE_LAYOUT', filter: '' }],
    labels: ['Blocked'], milestones: [] as string[], issues: [] as Issue[], pulls: [] as Pull[], releases: {} as Record<string, { url: string; isDraft: boolean }>, comments: [] as string[],
  };
  const writes: string[] = [];
  const after = (args: string[], flag: string): string => args[args.indexOf(flag) + 1]!;
  const gh = (args: string[], input?: string): string => {
    const call = args.slice(0, 2).join(' ');
    if (call === 'project create') { s.made = true; writes.push('project'); return JSON.stringify({ number: 7 }); }
    if (call === 'project field-list') return JSON.stringify({ fields: s.fields });
    if (call === 'project view') return JSON.stringify({ id: 'P7' });
    if (call === 'project field-create') {
      const options = args.includes('--single-select-options') ? after(args, '--single-select-options').split(',') : undefined;
      s.fields.push(field(`f${s.fields.length}`, after(args, '--name'), options)); writes.push(`field ${after(args, '--name')}`); return '';
    }
    if (call === 'project item-list') return JSON.stringify({ totalCount: s.issues.length, items: s.issues.map((i) => ({ id: `item-${i.number}`, labels: i.labels, ...i.fields, content: { number: i.number, type: 'Issue' } })) });
    if (call === 'project item-edit') {
      const n = Number(after(args, '--id').replace('item-', '')), to = s.fields[1]!.options!.find((x) => x.id === after(args, '--single-select-option-id'))!.name;
      s.issues.find((i) => i.number === n)!.fields.status = to; writes.push(`#${n} -> ${to}`); return '';
    }
    if (call === 'label list') return JSON.stringify(s.labels.map((name) => ({ name })));
    if (call === 'label create') { s.labels.push(args[2]!); writes.push(`label ${args[2]}`); return ''; }
    if (call === 'issue list') return JSON.stringify(s.issues.map((i) => ({ number: i.number, state: i.state, stateReason: i.state === 'CLOSED' ? 'COMPLETED' : 'OPEN' })));
    if (call === 'issue edit') { const i = s.issues.find((x) => x.number === Number(args[2]))!; if (args[3] === '--add-label') i.labels.push(args[4]!); else i.labels = i.labels.filter((l) => l !== args[4]); return ''; }
    if (call === 'issue close') { s.issues.find((x) => x.number === Number(args[2]))!.state = 'CLOSED'; s.comments.push(after(args, '--comment')); return ''; }
    if (call === 'pr list') return JSON.stringify(s.pulls);
    if (call === 'release view') { const r = s.releases[args[2]!]; if (!r) throw new Error('release not found'); return JSON.stringify(r); }
    if (call === 'api -i') return 'HTTP/2 200\r\nX-OAuth-Scopes: repo, project\r\n\r\n{}';
    if (call === 'api graphql') {
      if (input) {
        const { fieldId, singleSelectOptions } = (JSON.parse(input) as { variables: { input: { fieldId: string; singleSelectOptions: { name: string }[] } } }).variables.input;
        assert.equal(s.issues.length, 0, 'the status list is only ever replaced on an empty project');
        Object.assign(s.fields.find((f) => f.id === fieldId)!, field(fieldId, 'Status', singleSelectOptions.map((x) => x.name))); writes.push('statuses');
        return '{"data":{}}';
      }
      const query = args.find((a) => a.startsWith('query='))!, kind = o.person ? 'user' : 'organization';
      if (!query.includes(`{${kind}(`)) throw new Error(`Could not resolve to an ${query.includes('{user(') ? 'user' : 'organization'}`);
      if (query.includes('workflows')) return JSON.stringify({ data: { [kind]: { projectV2: { workflows: { nodes: [] } } } } });
      return JSON.stringify({ data: { [kind]: { databaseId: 99, projectV2: { id: 'P7', items: { totalCount: s.issues.length }, views: { nodes: s.views } } } } });
    }
    if (args[0] === 'api' && args.at(-1)!.includes('milestones?')) return JSON.stringify(s.milestones.map((title) => ({ title })));
    const said = (k: string): string => args.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1) ?? '';
    if (args.join(' ').includes('repos/{owner}/{repo}/milestones')) { s.milestones.push(said('title')); writes.push(`milestone ${said('title')}`); return '{}'; }
    if (args[0] === 'api' && args[3]?.endsWith('/projectsV2/7/views')) {
      assert.equal(args[3], o.person ? 'users/99/projectsV2/7/views' : 'orgs/acme/projectsV2/7/views');
      s.views.push({ name: said('name'), layout: said('layout'), filter: said('filter') }); writes.push(`view ${said('name')}`); return '{}';
    }
    throw new Error(`unexpected gh call: ${args.join(' ')}`);
  };
  return { gh, s, writes };
}

function inRepo<T>(run: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-template-')), home = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = join(root, 'home');
  try { return run(root); } finally {
    if (home === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = home;
    rmSync(root, { recursive: true, force: true });
  }
}
const text = (r: { lines: string[] }): string => r.lines.join('\n');

test('each template makes a new board once: shown first, made with --yes, and a second run changes nothing', () => {
  for (const t of TEMPLATES) {
    for (const person of [false, true]) {
      inRepo((root) => {
        const hub = github({ person });
        const board = (...a: string[]) => boardCommand(a, root, { gh: hub.gh, env: {} });
        assert.match(text(board('create', t.id, '--owner', 'acme')), /nothing was made/);
        assert.deepEqual(hub.writes, []);
        const made = board('create', t.id, '--owner', 'acme', '--title', 'Work', '--yes');
        assert.equal(made.code, 0, text(made));
        assert.deepEqual(hub.s.fields[1]!.options!.map((x) => x.name), t.statuses.map((x) => x.name));
        for (const f of t.fields) assert.ok(hub.s.fields.some((x) => x.name === f.name), `${t.id}: ${f.name}`);
        for (const v of t.views) assert.ok(hub.s.views.some((x) => x.name === v.name && x.filter === (v.filter ?? '')), `${t.id}: ${v.name}`);
        assert.equal(hub.s.labels.filter((l) => l.toLowerCase() === 'blocked').length, 1, 'a label that exists in another spelling is not made again');
        const before = hub.writes.length;
        const again = board('template', t.id, '--yes');
        assert.match(text(again), /nothing to change/);
        assert.equal(hub.writes.length, before);
        assert.deepEqual((JSON.parse(readFileSync(join(root, '.onecrew', 'board.json'), 'utf8')) as { statuses: unknown }).statuses, t.statuses);
        assert.match(text(board('overview')), /open issues by status/);
      });
    }
  }
});

test('a project with cards keeps its statuses: the missing ones are named for a person, the rest is made', () => inRepo((root) => {
  const hub = github();
  hub.s.issues.push({ number: 3, state: 'OPEN', labels: [], fields: { status: 'Todo' } });
  hub.s.fields.push({ id: 'f2', name: 'priority', options: [{ id: 'x', name: 'Urgent' }] });
  const r = boardCommand(['template', 'kanban', '--project', 'acme/7', '--yes'], root, { gh: hub.gh, env: {} });
  assert.match(text(r), /by hand: add the statuses Backlog, Ready, In Review/);
  assert.match(text(r), /the field priority has its own choices and lacks P0, P1, P2, P3; it is left as it is/);
  assert.ok(!hub.writes.includes('statuses') && hub.writes.includes('field Effort'));
}));

test('an issue goes from backlog to released through the roles, and no card is moved by hand', () => inRepo((root) => {
  const hub = github();
  const board = (...a: string[]) => { const r = boardCommand(a, root, { gh: hub.gh, env: { ONECREW_AGENT: 'claude' } }); assert.equal(r.code, 0, text(r)); return text(r); };
  board('create', 'delivery', '--owner', 'acme', '--yes');
  hub.writes.length = 0;
  const issue: Issue = { number: 12, state: 'OPEN', labels: [], fields: { status: 'Backlog', priority: 'P1' } };
  hub.s.issues.push(issue);
  board('apply', '--yes');
  assert.equal(issue.fields.status, 'Backlog', 'nothing happened yet, so nothing moves');

  mkdirSync(join(root, '.todo'));
  writeFileSync(join(root, '.todo', 'queue.json'), queueText({ version: 2, rev: 1, updatedAt: 1, nextId: 2, order: ['W-1'], items: { 'W-1': { id: 'W-1', title: 'x', status: 'in-progress', priority: 2, source: 'github', key: 'github:acme/shop#12', dependsOn: [], labels: [], createdAt: 1, updatedAt: 1, claim: { session: 's', agent: 'claude-code', at: 1, heartbeat: 1 } } } }));
  assert.match(board('apply', '--yes'), /#12 Backlog -> In Progress/);
  const pull: Pull = { number: 40, isDraft: false, state: 'OPEN', body: 'Closes #12', reviewDecision: '', statusCheckRollup: [] };
  hub.s.pulls.push(pull);
  board('apply', '--yes');
  pull.statusCheckRollup = [{ name: 'test', conclusion: 'FAILURE' }];
  board('apply', '--yes');
  assert.deepEqual(issue.labels, ['rework']);
  Object.assign(pull, { statusCheckRollup: [{ name: 'test', conclusion: 'SUCCESS' }], reviewDecision: 'APPROVED' });
  board('apply', '--yes');
  assert.deepEqual(issue.labels, []);
  pull.state = 'MERGED';
  board('apply', '--yes');
  issue.labels = ['qa-passed'];
  board('apply', '--yes');
  assert.match(boardCommand(['release', 'v1.2.0', '--yes'], root, { gh: hub.gh }).lines.join('\n'), /no published release v1\.2\.0, so nothing moves/);
  hub.s.releases['v1.2.0'] = { url: 'https://github.com/acme/shop/releases/v1.2.0', isDraft: false };
  board('release', 'v1.2.0', '--yes');
  assert.deepEqual(hub.writes, ['In Progress', 'PR Review', 'Needs Rework', 'Ready for QA', 'Ready to Release', 'Released'].map((x) => `#12 -> ${x}`));
  assert.equal(issue.state, 'CLOSED');
  assert.deepEqual(hub.s.comments, ['Released: https://github.com/acme/shop/releases/v1.2.0']);
}));

test("an agent's move without its evidence is refused and names what is missing; a person moves freely", () => inRepo((root) => {
  const hub = github();
  boardCommand(['create', 'delivery', '--owner', 'acme', '--yes'], root, { gh: hub.gh, env: {} });
  hub.s.issues.push({ number: 5, state: 'OPEN', labels: [], fields: { status: 'New' } });
  const agent = (to: string, ...more: string[]) => boardCommand(['move', '5', to, '--yes', ...more], root, { gh: hub.gh, env: { CLAUDECODE: '1' } });
  for (const [to, lacks] of [['In Progress', /a started work item/], ['PR Review', /an open pull request/], ['Needs Rework', /a failed check/], ['Ready for QA', /a merged pull request/], ['Testing', /a person, who makes this move/], ['Released', /a person/]] as const) {
    const r = agent(to);
    assert.equal(r.code, 2);
    assert.match(text(r), lacks, to);
  }
  hub.s.pulls.push({ number: 41, isDraft: false, state: 'OPEN', body: 'Fixes #5', reviewDecision: '', statusCheckRollup: [] });
  assert.match(text(agent('PR Review', '--force')), /--force is a person's/);
  assert.equal(agent('PR Review').code, 0);
  assert.equal(boardCommand(['move', '5', 'Testing', '--yes'], root, { gh: hub.gh, env: {} }).code, 0);
}));

test('a card a view leaves out for a missing value is reported with the field it lacks', () => inRepo((root) => {
  assert.deepEqual(needed('is:open priority:P0,P1 -status:Backlog no:assignee label:bug "target date":>2026-01-01'), ['priority', 'target date']);
  const card = (number: number, more: Record<string, unknown>) => ({ content: { type: 'Issue', number }, ...more });
  assert.deepEqual(hiddenCards([card(1, { priority: 'P3' }), card(2, {}), card(3, { priority: '' })], [{ name: 'Priority', filter: 'priority:P0,P1' }], ['Priority']).map((h) => h.issue), [2, 3], 'a P3 is left out on purpose');

  const hub = github({ person: true });
  boardCommand(['create', 'kanban', '--owner', 'acme', '--yes'], root, { gh: hub.gh, env: {} });
  hub.s.issues.push({ number: 8, state: 'OPEN', labels: [], fields: { status: 'Backlog' } }, { number: 9, state: 'OPEN', labels: [], fields: { status: 'Backlog', priority: 'P1' } });
  const said = boardCommand(['hidden', '--strict'], root, { gh: hub.gh, env: {} });
  assert.equal(said.code, 1);
  assert.match(text(said), /the view Priority does not show cards with no Priority: #8$/m);
  const doctor = text(boardCommand(['doctor'], root, { gh: hub.gh, env: {} }));
  assert.match(doctor, /does not show cards with no Priority: #8/);
  assert.match(doctor, /belongs to a person: GitHub has issue types only for organizations/);
}));

test('a used up limit and a sign-in without the projects permission say what to do next', () => inRepo((root) => {
  const failing = (message: string) => text(boardCommand(['overview', '--project', 'acme/7'], root, { gh: () => { throw new Error(message); }, env: {} }));
  assert.match(failing('API rate limit exceeded for user ID 1'), /limit for this hour is used up; see when it resets with: gh api rate_limit/);
  assert.match(failing("error: your authentication token is missing required scopes [read:project]"), /gh auth refresh -s project/);
}));

test("a repository's own template is read from its file, and a wrong one is refused before anything is asked", () => inRepo((root) => {
  const hub = github(), at = join(root, '.onecrew', 'project.json');
  const run = (...a: string[]) => boardCommand(a, root, { gh: hub.gh, env: {} });
  assert.match(text(run('template', 'own', '--project', 'acme/7')), /start one with: onecrew board template delivery --json/);
  mkdirSync(join(root, '.onecrew'));
  writeFileSync(at, text(run('template', 'solo', '--json')).replace('"Priority"', '"Customer"'));
  assert.equal(run('template', 'own', '--project', 'acme/7', '--yes').code, 0);
  assert.ok(hub.writes.includes('field Customer'));
  for (const [bad, why] of [['{', /not valid JSON/], ['{}', /needs "statuses"/], ['{"statuses":[{"name":"A","role":"flying"}]}', /'flying' is not a state/], ['{"statuses":[{"name":"A"}],"views":[{"name":"V","layout":"cube"}]}', /table, board or roadmap/]] as const) {
    writeFileSync(at, bad);
    assert.match(text(run('template', 'own', '--project', 'acme/7')), why);
  }
}));
