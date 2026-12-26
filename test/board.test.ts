// The board report from recorded GitHub answers: no network and no project are needed.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { boardCommand } from '../src/core/board/cli.ts';
import { auditFile } from '../src/core/board/write.ts';
import { readBoardConfig } from '../src/core/board/config.ts';
import { readBoard, readStatuses } from '../src/core/board/github.ts';
import { DEFAULT_LABELS, DEFAULT_STATUSES, type BoardConfig } from '../src/core/board/model.ts';
import { checkState, drift, linkedIssues, type IssueSnapshot, type PullSnapshot, type Snapshot } from '../src/core/board/reconcile.ts';

const config: BoardConfig = {
  project: { owner: 'RAAIN-Tech-Pvt-Ltd', number: 21 },
  statusField: 'Status',
  statuses: DEFAULT_STATUSES,
  labels: { ...DEFAULT_LABELS },
};

const issue = (number: number, status: string | null, extra: Partial<IssueSnapshot> = {}): IssueSnapshot => ({
  number, status, open: true, stateReason: 'OPEN', labels: [], ...extra,
});
const pull = (number: number, extra: Partial<PullSnapshot> = {}): PullSnapshot => ({
  number, draft: false, state: 'OPEN', issues: [], checks: 'none', failing: [], approved: false, ...extra,
});
const snap = (issues: IssueSnapshot[], pulls: PullSnapshot[] = []): Snapshot => ({ issues, pulls, statuses: null });

test('a pull request body names the issues it does and does not do', () => {
  assert.deepEqual(linkedIssues('Closes #12 and fixes #34.'), [12, 34]);
  assert.deepEqual(linkedIssues('Refs: #56'), [56]);
  assert.deepEqual(linkedIssues('Part of #7\n\nCloses #8'), [7, 8]);
  assert.deepEqual(linkedIssues('Bumps a dependency; see #99 upstream'), [], 'a bare mention is not a link');
});

test('the check rollup is one state, and failures are named', () => {
  assert.deepEqual(checkState([]), { state: 'none', failing: [] });
  assert.deepEqual(checkState([{ name: 'test', conclusion: 'SUCCESS', status: 'COMPLETED' }]), { state: 'pass', failing: [] });
  assert.deepEqual(checkState([{ name: 'test', status: 'IN_PROGRESS' }]), { state: 'pending', failing: [] });
  assert.deepEqual(checkState([{ name: 'lint', state: 'FAILURE' }, { name: 'test', conclusion: 'SUCCESS' }]), { state: 'fail', failing: ['lint'] });
  assert.deepEqual(checkState([{ name: 'test', conclusion: 'FAILURE' }, { name: 'lint', conclusion: 'SUCCESS' }]), { state: 'fail', failing: ['test'] }, 'a failure wins over a pass');
  assert.equal(checkState([{ name: 'skip', conclusion: 'SKIPPED' }, { name: 'doc', conclusion: 'NEUTRAL' }]).state, 'pass');
});

test('a ready pull request moves a new issue to review, and a draft does not', () => {
  const ready = drift(snap([issue(5, 'New')], [pull(50, { issues: [5] })]), config);
  assert.deepEqual(ready.moves.map((m) => [m.issue, m.from, m.to]), [[5, 'New', 'PR Review']]);

  const draft = drift(snap([issue(5, 'New')], [pull(50, { issues: [5], draft: true })]), config);
  assert.deepEqual(draft.moves, []);
});

test('a failing check sends the issue to rework with the label, once', () => {
  const report = drift(snap([issue(5, 'PR Review')], [pull(50, { issues: [5], checks: 'fail', failing: ['test', 'lint'] })]), config);
  assert.equal(report.moves.length, 1);
  const move = report.moves[0]!;
  assert.deepEqual([move.from, move.to, move.event], ['PR Review', 'Needs Rework', 'checks-failed']);
  assert.deepEqual(move.addLabels, ['rework']);
  assert.match(move.why, /#50: test, lint/);

  const again = drift(snap([issue(5, 'Needs Rework', { labels: ['rework'] })], [pull(50, { issues: [5], checks: 'fail', failing: ['test'] })]), config);
  assert.deepEqual(again.moves, [], 'already in rework, so no second move');
});

test('green checks and an approval move to ready for QA and take the rework label off', () => {
  const report = drift(snap([issue(5, 'Needs Rework', { labels: ['rework'] })], [pull(50, { issues: [5], checks: 'pass', approved: true })]), config);
  assert.equal(report.moves.length, 1);
  assert.deepEqual([report.moves[0]!.to, report.moves[0]!.event], ['Ready for QA', 'checks-passed']);
  assert.deepEqual(report.moves[0]!.removeLabels, ['rework']);

  const unapproved = drift(snap([issue(5, 'PR Review')], [pull(50, { issues: [5], checks: 'pass' })]), config);
  assert.deepEqual(unapproved.moves, [], 'passing checks alone do not pass review');
});

test('a merged pull request moves to ready for QA, and pending checks move nothing', () => {
  const merged = drift(snap([issue(5, 'PR Review')], [pull(50, { issues: [5], state: 'MERGED' })]), config);
  assert.deepEqual(merged.moves.map((m) => m.to), ['Ready for QA']);

  const pending = drift(snap([issue(5, 'PR Review')], [pull(50, { issues: [5], checks: 'pending' })]), config);
  assert.deepEqual(pending.moves, []);
});

test('an issue at or past the target is never dragged back', () => {
  const shipped = drift(snap([issue(5, 'Released')], [pull(50, { issues: [5], checks: 'fail', failing: ['test'] })]), config);
  assert.deepEqual(shipped.moves, [], 'release owns it now');

  const testing = drift(snap([issue(5, 'Testing')], [pull(50, { issues: [5], state: 'MERGED' })]), config);
  assert.deepEqual(testing.moves, [], 'QA owns it now');
});

test('a status the mapping does not name is counted and left alone', () => {
  const report = drift(snap([issue(5, 'Other'), issue(6, 'Other'), issue(7, 'Customer Accepted')], [pull(50, { issues: [5] })]), config);
  assert.deepEqual(report.moves, []);
  assert.deepEqual(report.unmapped, [{ status: 'Other', count: 2 }, { status: 'Customer Accepted', count: 1 }]);
});

test('the same snapshot gives the same report, in issue order', () => {
  const snapshot = snap(
    [issue(9, 'New'), issue(3, 'PR Review'), issue(5, 'New')],
    [pull(90, { issues: [9] }), pull(30, { issues: [3], checks: 'pass', approved: true }), pull(50, { issues: [5] })],
  );
  const first = drift(snapshot, config);
  assert.deepEqual(first, drift(snapshot, config));
  assert.deepEqual(first.moves.map((m) => m.issue), [3, 5, 9]);
});

test('a closed issue moves to the dropped status only when the board has one', () => {
  const closed = issue(5, 'New', { open: false, stateReason: 'NOT_PLANNED' });
  assert.deepEqual(drift(snap([closed]), config).moves, [], 'the default board has no dropped status');

  const withDropped: BoardConfig = { ...config, statuses: [...DEFAULT_STATUSES, { role: 'dropped', name: 'Other' }] };
  const report = drift(snap([closed]), withDropped);
  assert.deepEqual(report.moves.map((m) => [m.issue, m.to, m.event]), [[5, 'Other', 'closed']]);
});

test('the status reader takes the field options in order and refuses a project without the field', () => {
  const gh = (): string => JSON.stringify({ fields: [
    { name: 'Title', type: 'ProjectV2Field' },
    { name: 'Status', type: 'ProjectV2SingleSelectField', options: [{ name: 'New' }, { name: 'In Progress' }, { name: 'Ready for QA' }] },
  ] });
  assert.deepEqual(readStatuses(gh, config.project), ['New', 'In Progress', 'Ready for QA']);
  assert.throws(
    () => readStatuses(() => JSON.stringify({ fields: [{ name: 'Phase', options: [{ name: 'Now' }] }] }), config.project),
    /has no 'Status' field/,
  );
});

test('the full read joins project items, issue states and pull requests from four answers', () => {
  const gh = (args: string[]): string => {
    const call = args.slice(0, 2).join(' ');
    if (call === 'project field-list') return JSON.stringify({ fields: [{ name: 'Status', options: [{ name: 'New' }, { name: 'PR Review' }, { name: 'Ready for QA' }] }] });
    if (call === 'project item-list') {
      return JSON.stringify({
        totalCount: 2,
        items: [
          { status: 'New', labels: ['feature'], content: { number: 12, type: 'Issue' } },
          { status: 'New', content: { number: 13, type: 'PullRequest' } },
        ],
      });
    }
    if (call === 'issue list') return JSON.stringify([{ number: 12, state: 'OPEN', stateReason: 'OPEN' }]);
    if (call === 'pr list') {
      return JSON.stringify([{
        number: 50, isDraft: false, state: 'OPEN', body: 'Closes #12',
        reviewDecision: '', statusCheckRollup: [{ name: 'test', conclusion: 'SUCCESS', status: 'COMPLETED' }],
      }]);
    }
    throw new Error(`unexpected gh call: ${args.join(' ')}`);
  };
  const read = readBoard(gh, config.project);
  assert.deepEqual(read.statuses, ['New', 'PR Review', 'Ready for QA']);
  assert.deepEqual(read.snapshot.issues, [{ number: 12, status: 'New', open: true, stateReason: 'OPEN', labels: ['feature'] }], 'a pull request is not an issue');
  assert.deepEqual(read.snapshot.pulls, [{ number: 50, draft: false, state: 'OPEN', issues: [12], checks: 'pass', failing: [], approved: false }]);
  assert.equal(read.truncated, false);

  const report = drift(read.snapshot, config);
  assert.deepEqual(report.moves.map((m) => m.to), ['PR Review']);
});

test('the command reads a mapping, reports, and writes nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-board-'));
  try {
    mkdirSync(join(root, '.onecrew'), { recursive: true });
    writeFileSync(join(root, '.onecrew', 'board.json'), JSON.stringify(config));
    const gh = (args: string[]): string => {
      const call = args.slice(0, 2).join(' ');
      if (call === 'project field-list') return JSON.stringify({ fields: [{ name: 'Status', options: DEFAULT_STATUSES.map((s) => ({ name: s.name })) }] });
      if (call === 'project item-list') return JSON.stringify({ totalCount: 1, items: [{ status: 'New', labels: [], content: { number: 12, type: 'Issue' } }] });
      if (call === 'issue list') return JSON.stringify([{ number: 12, state: 'OPEN', stateReason: 'OPEN' }]);
      if (call === 'pr list') return JSON.stringify([{ number: 50, isDraft: false, state: 'OPEN', body: 'Closes #12', reviewDecision: '', statusCheckRollup: [] }]);
      throw new Error(`unexpected gh call: ${args.join(' ')}`);
    };

    const out = boardCommand([], root, { gh });
    assert.equal(out.code, 0);
    const text = out.lines.join('\n');
    assert.match(text, /#12\s+New\s+-> PR Review/);
    assert.match(text, /nothing was written/);

    const strict = boardCommand(['--strict'], root, { gh });
    assert.equal(strict.code, 1, 'strict exits 1 when a move is missing');

    const quiet = boardCommand(['reconcile', '--json'], root, { gh });
    assert.equal(quiet.code, 0);
    const json = JSON.parse(quiet.lines[0]!) as { moves: { to: string }[]; wrote: boolean };
    assert.equal(json.wrote, false);
    assert.deepEqual(json.moves.map((m) => m.to), ['PR Review']);

    const one = boardCommand(['status', '12'], root, { gh });
    assert.match(one.lines.join('\n'), /status: New/);
    assert.match(one.lines.join('\n'), /pull request #50/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('without a mapping the command says what to write, and a wrong mapping is refused before any report', () => {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-board-'));
  try {
    const missing = boardCommand([], root, { gh: () => { throw new Error('gh should not run'); } });
    assert.equal(missing.code, 2);
    assert.match(missing.lines.join('\n'), /no \.onecrew\/board\.json/);
    assert.match(missing.lines.join('\n'), /--project <owner>\/<number>/);

    const loaded = readBoardConfig(root);
    assert.equal(loaded.config, null);

    mkdirSync(join(root, '.onecrew'), { recursive: true });
    writeFileSync(join(root, '.onecrew', 'board.json'), JSON.stringify({ project: { owner: 'x', number: 1 }, statuses: [{ role: 'new', name: 'Triage' }] }));
    const wrong = boardCommand([], root, {
      gh: (args: string[]) => {
        if (args[1] === 'field-list') return JSON.stringify({ fields: [{ name: 'Status', options: [{ name: 'New' }] }] });
        throw new Error('gh should stop after the field list');
      },
    });
    assert.equal(wrong.code, 2);
    assert.match(wrong.lines.join('\n'), /'Triage'.*is not an option/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * A board that remembers what was written to it, so a second apply sees the first one's moves. Every call is kept;
 * `workflows` are GitHub's own project automations, and `labels` the repository's.
 */
function liveBoard(opts: { status?: string; checks?: unknown[]; workflows?: { name: string; enabled: boolean }[]; labels?: string[] } = {}) {
  const options = DEFAULT_STATUSES.map((s, i) => ({ id: `opt-${i}`, name: s.name }));
  const state = { status: opts.status ?? 'New', labels: [] as string[] };
  const calls: string[][] = [];
  const gh = (args: string[]): string => {
    calls.push(args);
    const call = args.slice(0, 2).join(' ');
    if (call === 'project field-list') return JSON.stringify({ fields: [{ id: 'field-status', name: 'Status', options }] });
    if (call === 'project view') return JSON.stringify({ id: 'project-21' });
    if (call === 'project item-list') return JSON.stringify({ totalCount: 1, items: [{ id: 'item-12', status: state.status, labels: state.labels, content: { number: 12, type: 'Issue' } }] });
    if (call === 'project item-edit') {
      const opt = options.find((o) => o.id === args[args.indexOf('--single-select-option-id') + 1]);
      state.status = opt!.name;
      return '';
    }
    if (call === 'issue list') return JSON.stringify([{ number: 12, state: 'OPEN', stateReason: 'OPEN' }]);
    if (call === 'pr list') return JSON.stringify([{ number: 50, isDraft: false, state: 'OPEN', body: 'Closes #12', reviewDecision: '', statusCheckRollup: opts.checks ?? [] }]);
    if (call === 'label list') return JSON.stringify((opts.labels ?? []).map((name) => ({ name })));
    if (call === 'issue edit') {
      const at = args.indexOf('--add-label');
      if (at > 0) state.labels.push(args[at + 1]!);
      return '';
    }
    if (call === 'api graphql') return JSON.stringify({ data: { organization: { projectV2: { workflows: { nodes: opts.workflows ?? [{ name: 'Item closed', enabled: false }, { name: 'Auto-archive items', enabled: true }] } } } } });
    throw new Error(`unexpected gh call: ${args.join(' ')}`);
  };
  return { gh, calls, state, writes: () => calls.filter((c) => ['item-edit', 'edit'].includes(c[1]!)) };
}

function withMapping<T>(run: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-board-'));
  const home = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = join(root, 'home');
  try {
    mkdirSync(join(root, '.onecrew'), { recursive: true });
    writeFileSync(join(root, '.onecrew', 'board.json'), JSON.stringify(config));
    return run(root);
  } finally {
    if (home === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = home;
    rmSync(root, { recursive: true, force: true });
  }
}

test('apply without --yes shows the moves and writes nothing', () => withMapping((root) => {
  const board = liveBoard();
  const out = boardCommand(['apply'], root, { gh: board.gh });
  assert.equal(out.code, 0);
  assert.match(out.lines.join('\n'), /#12\s+New\s+-> PR Review/);
  assert.match(out.lines.join('\n'), /nothing was written/);
  assert.deepEqual(board.writes(), []);
  assert.equal(board.state.status, 'New');
}));

test('apply --yes writes the move with the project, field and option ids, and a second run writes nothing', () => withMapping((root) => {
  const board = liveBoard();
  const out = boardCommand(['apply', '--yes'], root, { gh: board.gh });
  assert.equal(out.code, 0);
  assert.equal(out.changed, true);
  const reviewId = `opt-${DEFAULT_STATUSES.findIndex((s) => s.name === 'PR Review')}`;
  assert.deepEqual(board.writes(), [['project', 'item-edit', '--id', 'item-12', '--project-id', 'project-21', '--field-id', 'field-status', '--single-select-option-id', reviewId]]);
  assert.match(out.lines.join('\n'), /#12 New -> PR Review/);
  assert.match(out.lines.join('\n'), /1 of 1 written/);

  const again = boardCommand(['apply', '--yes'], root, { gh: board.gh });
  assert.equal(again.code, 0);
  assert.match(again.lines.join('\n'), /nothing to write/);
  assert.equal(board.writes().length, 1, 'the same event writes once');
}));

test('a rework label the repository does not have is reported, never made', () => withMapping((root) => {
  const board = liveBoard({ status: 'PR Review', checks: [{ name: 'test', conclusion: 'FAILURE' }] });
  const out = boardCommand(['apply', '--yes'], root, { gh: board.gh });
  assert.equal(board.state.status, 'Needs Rework');
  assert.match(out.lines.join('\n'), /no label 'rework' in the repository, so none was added or made/);
  assert.equal(board.calls.some((c) => c[0] === 'label' && c[1] === 'create'), false);
  assert.equal(board.calls.some((c) => c[1] === 'edit'), false);

  const labelled = liveBoard({ status: 'PR Review', checks: [{ name: 'test', conclusion: 'FAILURE' }], labels: ['bug', 'Rework'] });
  boardCommand(['apply', '--yes'], root, { gh: labelled.gh });
  assert.deepEqual(labelled.state.labels, ['Rework'], 'the repository\'s own spelling is used');
}));

test('apply refuses while one of GitHub\'s own status workflows is on, and names it', () => withMapping((root) => {
  const board = liveBoard({ workflows: [{ name: 'Pull request merged', enabled: true }, { name: 'Item closed', enabled: true }] });
  const out = boardCommand(['apply', '--yes'], root, { gh: board.gh });
  assert.equal(out.code, 2);
  assert.match(out.lines.join('\n'), /Pull request merged, Item closed/);
  assert.deepEqual(board.writes(), []);
}));

test('a move by hand goes forward freely, and back only with --force, which is recorded', () => withMapping((root) => {
  const forward = liveBoard();
  const out = boardCommand(['move', '12', 'In Progress', '--yes'], root, { gh: forward.gh, env: {} });
  assert.equal(out.code, 0);
  assert.equal(forward.state.status, 'In Progress');

  const back = liveBoard({ status: 'Ready for QA' });
  const refused = boardCommand(['move', '#12', 'In', 'Progress', '--yes'], root, { gh: back.gh, env: {} });
  assert.equal(refused.code, 2);
  assert.match(refused.lines.join('\n'), /goes backward; pass --force/);
  assert.deepEqual(back.writes(), []);

  const unknown = boardCommand(['move', '12', 'Doing', '--yes'], root, { gh: back.gh, env: {} });
  assert.match(unknown.lines.join('\n'), /'Doing' is not a status on this project/);

  const forced = boardCommand(['move', '12', 'In Progress', '--force', '--yes'], root, { gh: back.gh, env: {} });
  assert.equal(forced.code, 0);
  assert.equal(back.state.status, 'In Progress');
  assert.equal(existsSync(join(root, '.onecrew', 'local')), false, 'nothing is written into the repository');
  const log = readFileSync(auditFile(root), 'utf8').trim().split('\n');
  assert.ok(auditFile(root).startsWith(join(root, 'home')));
  assert.equal(log.length, 1);
  assert.deepEqual(JSON.parse(log[0]!).to, 'In Progress');
}));

test('board map shows each state against the project, and changes one only to a status the project has', () => withMapping((root) => {
  const board = liveBoard();
  const before = readFileSync(join(root, '.onecrew', 'board.json'), 'utf8');
  const shown = boardCommand(['map'], root, { gh: board.gh });
  assert.equal(shown.code, 0);
  assert.match(shown.lines.join('\n'), /in progress +In Progress/);
  assert.match(shown.lines.join('\n'), /dropped +none/);

  const unknown = boardCommand(['map', 'qa', 'QA', 'Lab'], root, { gh: board.gh });
  assert.equal(unknown.code, 2);
  assert.match(unknown.lines.join('\n'), /not a status on this project[\s\S]*nothing here creates a status/);
  assert.equal(boardCommand(['map', 'shipping', 'Released'], root, { gh: board.gh }).code, 2, 'an unknown state is refused');

  const dry = boardCommand(['map', 'ready-for-QA', 'Testing'], root, { gh: board.gh });
  assert.equal(dry.code, 0);
  assert.match(dry.lines.join('\n'), /ready for QA moved onto Testing, which takes it from QA \(now with no status\)/);
  assert.match(dry.lines.join('\n'), /nothing was written/);
  assert.equal(readFileSync(join(root, '.onecrew', 'board.json'), 'utf8'), before, 'without --yes the file is untouched');

  const wrote = boardCommand(['map', 'ready-for-QA', 'testing', '--yes'], root, { gh: board.gh });
  assert.equal(wrote.changed, true);
  const after = readBoardConfig(root).config!;
  assert.equal(after.statuses.find((s) => s.role === 'readyForQA')!.name, 'Testing');
  assert.equal(after.statuses.find((s) => s.name === 'Ready for QA')!.role, undefined, 'the status that held it keeps its place without it');
  assert.equal(after.statuses.find((s) => s.role === 'qa'), undefined);
  assert.deepEqual(after.statuses.map((s) => s.name), DEFAULT_STATUSES.map((s) => s.name), 'the project\'s order is kept');
  assert.equal(after.labels.rework, 'rework', 'the rest of the file is kept');
  assert.match(readFileSync(join(root, '.onecrew', 'board.json'), 'utf8'), /\n {4}\{ "role": "readyForQA", "name": "Testing" \},\n/, 'one status per line');
  assert.equal(board.writes().length, 0, 'mapping never writes to the board');

  boardCommand(['map', 'readyForQA', 'none', '--yes'], root, { gh: board.gh });
  assert.equal(readBoardConfig(root).config!.statuses.find((s) => s.role === 'readyForQA'), undefined);
}));

test('board map --auto maps states onto statuses of the same name and drops names the project lacks', () => {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-board-'));
  try {
    const live = ['Todo', 'in progress', 'PR review', 'Done'];
    const gh = (args: string[]) => {
      if (args.slice(0, 2).join(' ') === 'project field-list') return JSON.stringify({ fields: [{ name: 'Status', options: live.map((name) => ({ name })) }] });
      throw new Error(`unexpected gh call: ${args.join(' ')}`);
    };
    assert.equal(boardCommand(['map', '--auto'], root, { gh }).code, 2, 'without a file it needs --project');
    const dry = boardCommand(['map', '--auto', '--project', 'acme/7'], root, { gh });
    assert.match(dry.lines.join('\n'), /in progress +in progress/);
    assert.equal(existsSync(join(root, '.onecrew', 'board.json')), false);
    boardCommand(['map', '--auto', '--project', 'acme/7', '--yes'], root, { gh });
    const made = readBoardConfig(root).config!;
    assert.deepEqual(made.project, { owner: 'acme', number: 7 });
    assert.deepEqual(made.statuses, [{ role: 'inProgress', name: 'in progress' }, { role: 'prReview', name: 'PR review' }], 'only exact names, never a near guess like Todo for new');

    writeFileSync(join(root, '.onecrew', 'board.json'), JSON.stringify({ project: { owner: 'acme', number: 7 }, statuses: [{ role: 'new', name: 'New' }, { role: 'inProgress', name: 'in progress' }] }));
    const shown = boardCommand(['map'], root, { gh }).lines.join('\n');
    assert.match(shown, /new +New +\(not a status on this project; --auto drops it\)/);
    assert.match(shown, /statuses no state moves to \(never moved by onecrew\): Todo, PR review, Done/);
    boardCommand(['map', '--auto', '--yes'], root, { gh });
    assert.deepEqual(readBoardConfig(root).config!.statuses.map((s) => s.name), ['in progress', 'PR review']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('board overview lists open issues by status with the state each stands for, then the missing moves, writing nothing', () => withMapping((root) => {
  const board = liveBoard();
  const out = boardCommand(['overview'], root, { gh: board.gh });
  assert.equal(out.code, 0);
  const text = out.lines.join('\n');
  assert.match(text, /New +new +1 +#12/);
  assert.match(text, /Testing +QA +0/);
  assert.match(text, /1 move is missing:\n +#12 +New +-> PR Review/);
  assert.match(text, /nothing was written/);
  assert.equal(board.writes().length, 0);
}));

/** A board for the doctor: the gh login's scope header, the project's statuses, its workflows and labels, each set. */
function doctorBoard(opts: { scopes?: string | null; options?: string[]; workflows?: { name: string; enabled: boolean }[]; labels?: string[] } = {}) {
  const base = liveBoard({ ...(opts.workflows ? { workflows: opts.workflows } : {}), labels: opts.labels ?? ['rework'] });
  const gh = (args: string[]): string => {
    if (args.join(' ') === 'api -i user') {
      const scope = opts.scopes === undefined ? 'project, repo, read:org' : opts.scopes;
      return `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n${scope === null ? '' : `X-Oauth-Scopes: ${scope}\r\n`}\r\n{"login":"me"}`;
    }
    if (opts.options && args.slice(0, 2).join(' ') === 'project field-list') return JSON.stringify({ fields: [{ name: 'Status', options: opts.options.map((name) => ({ name })) }] });
    return base.gh(args);
  };
  return { gh, writes: base.writes };
}

test('board doctor passes a healthy board and writes nothing', () => withMapping((root) => {
  const board = doctorBoard();
  const out = boardCommand(['doctor'], root, { gh: board.gh });
  assert.equal(out.code, 0, out.lines.join('\n'));
  assert.match(out.lines.join('\n'), /ok +the gh login has the project scope[\s\S]*no problems; nothing was changed/);
  assert.equal(board.writes().length, 0);
}));

test('board doctor reports a status option the project is missing, and what --auto would fix', () => withMapping((root) => {
  const options = DEFAULT_STATUSES.map((s) => (s.name === 'Testing' ? 'In Testing' : s.name === 'PR Review' ? 'pr review' : s.name));
  const out = boardCommand(['doctor'], root, { gh: doctorBoard({ options }).gh });
  assert.equal(out.code, 1);
  const text = out.lines.join('\n');
  assert.match(text, /problem +status 'Testing' \(qa\) is not an option of Status/);
  assert.match(text, /problem +status 'PR Review' \(prReview\) is not an option/);
  assert.match(text, /board map --auto would fix: pull request review -> pr review/);
}));

test('board doctor reports a gh login without the project scope, and says when it cannot tell', () => withMapping((root) => {
  const none = boardCommand(['doctor'], root, { gh: doctorBoard({ scopes: 'repo, read:org' }).gh });
  assert.equal(none.code, 1);
  assert.match(none.lines.join('\n'), /problem +the gh login has no project scope \(it has: repo, read:org\)[\s\S]*gh auth refresh -s project/);
  const read = boardCommand(['doctor'], root, { gh: doctorBoard({ scopes: 'repo, read:project' }).gh });
  assert.match(read.lines.join('\n'), /problem +the gh login can read the project but not write it/);
  const unknown = boardCommand(['doctor'], root, { gh: doctorBoard({ scopes: null }).gh });
  assert.equal(unknown.code, 0);
  assert.match(unknown.lines.join('\n'), /note +the gh login sends no scope list/);
}));

test('board doctor reports each of GitHub\'s own status workflows that is on, and a missing rework label as a note', () => withMapping((root) => {
  const out = boardCommand(['doctor'], root, { gh: doctorBoard({ workflows: [{ name: 'Item closed', enabled: true }, { name: 'Code review approved', enabled: true }, { name: 'Auto-archive items', enabled: true }], labels: [] }).gh });
  assert.equal(out.code, 1);
  const text = out.lines.join('\n');
  assert.match(text, /problem +GitHub's own project workflow 'Item closed' sets Status/);
  assert.match(text, /problem +GitHub's own project workflow 'Code review approved'/);
  assert.doesNotMatch(text, /Auto-archive/);
  assert.match(text, /note +the repository has no 'rework' label[\s\S]*onecrew never does/);
  assert.match(text, /2 problems; nothing was changed/);
}));

test('board doctor without a mapping says how to write one, and still checks the login', () => {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-board-'));
  try {
    const out = boardCommand(['doctor'], root, { gh: doctorBoard().gh });
    assert.equal(out.code, 1);
    assert.match(out.lines.join('\n'), /problem +there is no usable \.onecrew\/board\.json[\s\S]*board map --auto --project/);
    assert.match(out.lines.join('\n'), /ok +the gh login has the project scope/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
