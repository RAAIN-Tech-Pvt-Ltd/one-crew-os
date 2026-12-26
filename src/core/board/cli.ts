/**
 * `onecrew board`: the project board's status against what really happened. `reconcile` and `status` only read;
 * `apply` and `move` write, and only with --yes: without it they print what they would do and change nothing.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { BOARD_FILE, exampleConfig, readBoardConfig } from './config.ts';
import { claimsOf, helped, readBoard, readStatuses, type ProjectRef } from './github.ts';
import { hiddenCards, hiddenLines, readCards } from './hidden.ts';
import { apply as applySteps, createProject, plan, readLive, TEMPLATE_FILE, templateNamed, TEMPLATES } from './template.ts';
import { DEFAULT_LABELS, DEFAULT_STATUSES, nextMoves, rankOf, statusNamed, validateStatuses, type BoardConfig } from './model.ts';
import { drift, missingEvidence, type Drift, type Report } from './reconcile.ts';
import { doctor, doctorLines } from './doctor.ts';
import { applySuggestions, remap, roleOf, STATE_WORDS, suggest, writeMapping } from './map.ts';
import { audit, auditFile, manualMove, readIds, repoLabels, statusWorkflows, writeMoves, type Written } from './write.ts';
import type { Gh } from '../git/github.ts';

export const BOARD_HELP = `onecrew board [reconcile] [--project <owner>/<number>] [--json] [--strict]
    what the board is missing: open pull requests, failed checks, merges, against each issue's status.
    Reads only; nothing is written. --strict exits 1 when something is missing.
onecrew board status <issue>     one issue: its status, its linked pull requests and what would move it
onecrew board --project <owner>/<number>   report without a .onecrew/board.json, using the default status names
onecrew board doctor            what would make the board commands refuse or a move fail: the mapping file, the gh
    login's project scope, statuses the project lacks, GitHub's own status workflows, the rework label. Reads only;
    exits 1 on a problem.
onecrew board overview           each status with the state it stands for and the issues in it, then the missing moves
onecrew board map                which status each state moves to, the project's statuses no state uses, and what
    --auto would map. Reads only.
onecrew board map <state> <status|none> [--yes]
    move one state onto a status the project already has, or unmap it. Without --yes it shows the change.
onecrew board map --auto [--yes]
    map every unmapped state onto the project's status of the same name, and drop names the project does not have.
    With --project and no .onecrew/board.json, this writes the file. Nothing here creates a status on the project.

The mapping lives in .onecrew/board.json: the project, its Status field, and the statuses in their order, each with the
state it means. A status this file does not name is never moved. The default names are:
  Backlog, New, In Progress, PR Review, Needs Rework, Ready for QA, Testing, Ready to Release, Ready for Launch,
  Launching, Released
Map each state onto what your project already has, or create the missing ones.

onecrew board templates          ready-made boards: kanban, scrum, delivery, support, open-source, solo
onecrew board create <template> --owner <owner> [--title "..."] [--yes]
    a new project on GitHub with the template's statuses, fields and views, and its labels and milestones in this
    repository; then the mapping. Without --yes it shows what would be made.
onecrew board template <template|own> [--project <owner>/<number>] [--json] [--yes]
    what an existing project lacks of a template, made with --yes. Nothing that exists is changed. A project with cards
    gets its missing statuses named for a person to add. own reads ${TEMPLATE_FILE}; --json prints a template to start one.
onecrew board hidden             cards that a view leaves out because they lack a value its filter asks for
onecrew board release <tag> [--yes]
    the release is published: every issue that is ready to release moves to released and is closed with its address.

onecrew board apply [--yes]      make the moves reconcile reports. Without --yes it shows them and writes nothing.
    Running it again writes nothing new: each run works the moves out from the live board.
onecrew board move <issue> <status> [--force] [--yes]
    move one issue by hand. Going back, or to a status outside the mapping's order, needs --force and is recorded
    in board-moves.jsonl with this workspace's records on this machine; the dry run names the file. An agent's move
    needs its evidence: a started work item, a pull request, its checks. What QA and release decide is a person's move.

Both refuse while one of GitHub's own project workflows that set Status is on (Item closed, Pull request merged and
the like), because two writers on one field undo each other. Turn those off in the project's Workflows settings.
A label is only added when the repository already has it; none is ever made.`;

export interface BoardIo {
  /** The GitHub reader; tests pass a fixture instead of running `gh`. */
  gh: Gh;
  /** What says that an agent runs this command; the environment unless a test gives one. */
  env?: NodeJS.ProcessEnv;
}

interface Parsed {
  verb: string;
  rest: string[];
  json: boolean;
  strict: boolean;
  yes: boolean;
  force: boolean;
  auto: boolean;
  project?: ProjectRef;
  field?: string;
  owner?: string;
  title?: string;
}

function parse(args: string[]): Parsed {
  const flags = new Set(['--json', '--strict', '--yes', '--force', '--auto']);
  const rest: string[] = [];
  let project: ProjectRef | undefined;
  let field: string | undefined, owner: string | undefined, title: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const value = (name: string): string => {
      const at = a.indexOf('=');
      if (at > 0) return a.slice(at + 1);
      const next = args[++i];
      if (!next) throw new Error(`${name} needs a value`);
      return next;
    };
    if (a === '--project' || a.startsWith('--project=')) {
      const v = value('--project');
      const m = /^([\w.-]+)\/(\d+)$/.exec(v);
      if (!m) throw new Error(`--project takes <owner>/<number>, not '${v}'`);
      project = { owner: m[1]!, number: Number(m[2]) };
    } else if (a === '--field' || a.startsWith('--field=')) {
      field = value('--field');
    } else if (a === '--owner' || a.startsWith('--owner=')) {
      owner = value('--owner');
      if (!/^[\w.-]+$/.test(owner)) throw new Error(`--owner takes an organization or a person's GitHub name, not '${owner}'`);
    } else if (a === '--title' || a.startsWith('--title=')) {
      title = value('--title');
    } else if (flags.has(a)) {
      continue;
    } else if (a.startsWith('-')) {
      throw new Error(`unknown option '${a}'\n${BOARD_HELP}`);
    } else {
      rest.push(a);
    }
  }
  return {
    verb: rest[0] ?? 'reconcile',
    rest: rest.slice(1),
    json: args.includes('--json'),
    strict: args.includes('--strict'),
    yes: args.includes('--yes'),
    force: args.includes('--force'),
    auto: args.includes('--auto'),
    ...(project ? { project } : {}),
    ...(field ? { field } : {}), ...(owner ? { owner } : {}), ...(title ? { title } : {}),
  };
}

export interface Outcome { lines: string[]; code: number; changed?: boolean }

function configFor(root: string, project: ProjectRef | undefined, field: string | undefined): { config: BoardConfig; notes: string[] } | { error: string } {
  const loaded = readBoardConfig(root);
  if (!project && !loaded.config) {
    return {
      error: [
        ...loaded.problems,
        '',
        `a mapping for this repository looks like:`,
        exampleConfig('<owner>', 21),
        '',
        'or report without one: onecrew board reconcile --project <owner>/<number>',
      ].join('\n'),
    };
  }
  const base = loaded.config ?? {
    project: project!, statusField: 'Status', statuses: DEFAULT_STATUSES.map((s) => ({ ...s })), labels: { ...DEFAULT_LABELS },
  };
  return {
    config: {
      ...base,
      ...(project ? { project } : {}),
      ...(field ? { statusField: field } : {}),
    },
    notes: loaded.config ? loaded.problems : [],
  };
}

/** The lines for one issue: where it is, what is linked, and what would move it. */
function statusLines(issue: number, report: Report, config: BoardConfig, snapshot: ReturnType<typeof readBoard>['snapshot']): string[] {
  const found = snapshot.issues.find((i) => i.number === issue);
  if (!found) return [`#${issue} is not on project ${config.project.owner}/${config.project.number}.`];
  const lines = [`#${issue} ${found.open ? 'open' : 'closed'}${found.stateReason === 'NOT_PLANNED' ? ' (not planned)' : ''}`];
  lines.push(`  status: ${found.status ?? 'none'}`);
  const linked = snapshot.pulls.filter((p) => p.issues.includes(issue));
  for (const p of linked) {
    const checks = p.checks === 'none' ? 'no checks' : `checks ${p.checks}${p.failing.length ? `: ${p.failing.join(', ')}` : ''}`;
    lines.push(`  pull request #${p.number}: ${p.state.toLowerCase()}${p.draft ? ', draft' : ''}, ${checks}${p.approved ? ', approved' : ''}`);
  }
  if (!linked.length) lines.push('  no pull request names it');
  const pending = report.moves.find((m) => m.issue === issue);
  if (pending) lines.push(`  now: ${pending.from} -> ${pending.to} (${pending.why})`);
  const rank = found.status ? rankOf(config, found.status) : undefined;
  if (rank === undefined) {
    lines.push('  this status is not in the mapping, so nothing moves it');
  } else {
    const next = nextMoves(config, found.status!);
    if (next.length) lines.push('  next:', ...next.map((n) => `    ${n.to} - ${n.how}`));
  }
  return lines;
}

/** Runs a `board` command. Exit 2 when the mapping is missing or wrong, 1 with --strict when a move is missing. */
export function boardCommand(args: string[], root: string, given: BoardIo): Outcome {
  const io: BoardIo = { ...given, gh: helped(given.gh) };
  if (args[0] === '--help' || args[0] === '-h') return { lines: [BOARD_HELP], code: 0 };
  let parsed: Parsed;
  try { parsed = parse(args); } catch (err) { return { lines: [(err as Error).message], code: 2 }; }

  if (parsed.verb === 'help') return { lines: [BOARD_HELP], code: 0 };
  if (!['reconcile', 'status', 'apply', 'move', 'map', 'overview', 'doctor', 'templates', 'template', 'create', 'hidden', 'release'].includes(parsed.verb)) {
    return { lines: [`unknown board command '${parsed.verb}'\n${BOARD_HELP}`], code: 2 };
  }
  if (parsed.verb === 'status' && !/^\d+$/.test(parsed.rest[0] ?? '')) {
    return { lines: [`usage: onecrew board status <issue>\n${BOARD_HELP}`], code: 2 };
  }
  if (parsed.verb === 'move' && (!/^#?\d+$/.test(parsed.rest[0] ?? '') || !parsed.rest[1])) {
    return { lines: [`usage: onecrew board move <issue> <status> [--force] [--yes]\n${BOARD_HELP}`], code: 2 };
  }

  if (['templates', 'template', 'create'].includes(parsed.verb)) {
    try { return templateCommand(parsed, root, io); } catch (err) { return { lines: [(err as Error).message], code: 2 }; }
  }
  if (parsed.verb === 'release' && !/^[\w][\w./-]*$/.test(parsed.rest[0] ?? '')) return { lines: [`usage: onecrew board release <tag> [--yes]\n${BOARD_HELP}`], code: 2 };

  if (parsed.verb === 'doctor') {
    const findings = doctor(io.gh, root, parsed.project, parsed.field, (project) => ({
      project, statusField: 'Status', statuses: DEFAULT_STATUSES.map((s) => ({ ...s })), labels: { ...DEFAULT_LABELS },
    }));
    const problems = findings.some((f) => f.level === 'problem');
    return { lines: parsed.json ? [JSON.stringify({ findings, problems }, null, 2)] : doctorLines(findings), code: problems ? 1 : 0 };
  }

  const made = configFor(root, parsed.project, parsed.field);
  if ('error' in made) return { lines: [made.error], code: 2 };
  const { config, notes } = made;

  let read: ReturnType<typeof readBoard>;
  let statuses: string[];
  try {
    statuses = readStatuses(io.gh, config.project, config.statusField);
  } catch (err) {
    return { lines: [(err as Error).message], code: 2 };
  }

  if (parsed.verb === 'hidden') {
    try {
      const live = readLive(io.gh, config.project);
      const found = hiddenCards(readCards(io.gh, config.project), live.views, live.fields.map((f) => f.name));
      return { lines: parsed.json ? [JSON.stringify(found, null, 2)] : found.length ? [...hiddenLines(found), '', 'Give each card the value it lacks, or it stays out of that view.'] : ['no view leaves a card out for a missing value.'], code: parsed.strict && found.length ? 1 : 0 };
    } catch (err) { return { lines: [(err as Error).message], code: 2 }; }
  }

  if (parsed.verb === 'map') return mapCommand(parsed, root, config, statuses, notes);

  const checked = validateStatuses(config, statuses);
  if (checked.errors.length) {
    return {
      lines: [
        `the mapping does not match project ${config.project.owner}/${config.project.number}:`,
        ...checked.errors.map((e) => `  ${e}`),
        '',
        'nothing was read against it; `onecrew board map` shows the mapping and `board map --auto` fixes names that match. Then run this again.',
      ],
      code: 2,
    };
  }

  try {
    read = readBoard(io.gh, config.project, config.statusField, statuses);
    read.snapshot.claims = claimsOf(root);
  } catch (err) {
    return { lines: [(err as Error).message], code: 2 };
  }

  const report = drift(read.snapshot, config);

  if (['apply', 'move', 'release'].includes(parsed.verb)) return write(parsed, root, io, config, read, report, notes);

  if (parsed.verb === 'overview') return { lines: overviewLines(config, read, report, notes), code: 0 };

  if (parsed.verb === 'status') {
    const issue = Number(parsed.rest[0]);
    const lines = [`board: ${config.project.owner}/${config.project.number} (${config.statusField})`, ...statusLines(issue, report, config, read.snapshot)];
    if (notes.length) lines.push('', ...notes.map((n) => `note: ${n}`));
    return { lines: parsed.json ? [JSON.stringify({ project: config.project, statusField: config.statusField, issue, moves: report.moves.filter((m) => m.issue === issue), notes }, null, 2)] : lines, code: 0 };
  }

  if (parsed.json) {
    return {
      lines: [JSON.stringify({
        project: config.project,
        statusField: config.statusField,
        statuses: read.statuses,
        moves: report.moves,
        unmapped: report.unmapped,
        unknownState: report.unknownState,
        truncated: read.truncated,
        notes,
        wrote: false,
      }, null, 2)],
      code: parsed.strict && report.moves.length ? 1 : 0,
    };
  }

  const lines: string[] = [
    `board: ${config.project.owner}/${config.project.number} (${config.statusField})`,
    `${read.snapshot.issues.length} issues, ${read.snapshot.pulls.length} pull requests read${read.truncated ? '; the project has more items than were read' : ''}`,
  ];
  if (notes.length) lines.push('', ...notes.map((n) => `note: ${n}`));
  if (!report.moves.length) {
    lines.push('', 'the board matches: nothing is missing.');
  } else {
    lines.push('', `${report.moves.length} move${report.moves.length === 1 ? ' is' : 's are'} missing:`);
    const width = Math.max(...report.moves.map((m) => (m.from || 'none').length));
    for (const m of report.moves) lines.push(moveLine(m, width));
  }
  if (report.unmapped.length) {
    lines.push('', 'never moved, because the mapping does not name these statuses:', ...report.unmapped.map((u) => `  ${u.status} (${u.count})`));
  }
  if (report.unknownState.length) {
    lines.push('', `left alone, because GitHub reported no state for: ${report.unknownState.map((n) => `#${n}`).join(', ')}`);
  }
  lines.push('', 'nothing was written: reconcile only reports. `onecrew board apply` writes these moves.');
  return { lines, code: parsed.strict && report.moves.length ? 1 : 0 };
}

function moveLine(m: Drift, width: number): string {
  const labels = [...m.addLabels.map((l) => `+${l}`), ...m.removeLabels.map((l) => `-${l}`)];
  return `  #${String(m.issue).padEnd(4)} ${(m.from || 'none').padEnd(width)} -> ${m.to.padEnd(width)}  ${m.why}${labels.length ? `   ${labels.join(' ')}` : ''}`;
}

/** `apply` and `move`: the same checks, then either the plan (no --yes) or the writes. */
function write(parsed: Parsed, root: string, io: BoardIo, config: BoardConfig, read: ReturnType<typeof readBoard>, report: Report, notes: string[]): Outcome {
  const head = [`board: ${config.project.owner}/${config.project.number} (${config.statusField})`];
  if (notes.length) head.push(...notes.map((n) => `note: ${n}`));

  let moves: Drift[];
  let backward = false;
  let release: string | undefined;
  if (parsed.verb === 'move') {
    const issue = Number(parsed.rest[0]!.replace('#', ''));
    const to = parsed.rest.slice(1).join(' ');
    const found = read.snapshot.issues.find((i) => i.number === issue);
    if (!found) return { lines: [...head, `#${issue} is not on project ${config.project.owner}/${config.project.number}.`], code: 2 };
    if (!read.statuses.includes(to)) {
      return { lines: [...head, `'${to}' is not a status on this project; it has: ${read.statuses.join(', ')}`], code: 2 };
    }
    const env = io.env ?? process.env;
    if (env.ONECREW_AGENT || env.CLAUDECODE || env.GEMINI_CLI) {
      const lacks = missingEvidence(read.snapshot, found, config.statuses.find((s) => s.name === to)?.role);
      if (lacks || parsed.force) return { lines: [...head, `#${issue} was not moved to ${to}: an agent's move needs ${lacks ?? 'its evidence, and --force is a person\'s'}.`], code: 2 };
    }
    try {
      const made = manualMove(config, issue, found.status, to, parsed.force);
      moves = [made.move];
      backward = made.backward;
    } catch (err) {
      return { lines: [...head, (err as Error).message], code: 2 };
    }
  } else if (parsed.verb === 'release') {
    const tag = parsed.rest[0]!;
    const from = statusNamed(config, 'readyForStaging'), to = statusNamed(config, 'released');
    if (!from || !to) return { lines: [...head, 'the mapping names no status for ready to release, or none for released, so a release moves nothing: onecrew board map'], code: 2 };
    try {
      const r = JSON.parse(io.gh(['release', 'view', tag, '--json', 'url,isDraft'])) as { url?: string; isDraft?: boolean };
      if (r.isDraft || !r.url) return { lines: [...head, `the release ${tag} is still a draft, so nothing moves: publish it first.`], code: 2 };
      release = r.url;
    } catch (err) { return { lines: [...head, `there is no published release ${tag}, so nothing moves (${(err as Error).message.split('\n')[0]}).`], code: 2 }; }
    const first = rankOf(config, from)!, last = rankOf(config, to)!;
    moves = read.snapshot.issues.filter((i) => { const at = i.open && i.status ? rankOf(config, i.status) : undefined; return at !== undefined && at >= first && at < last; })
      .map((i) => ({ issue: i.number, from: i.status!, to, event: 'released', why: `released in ${tag}`, addLabels: [], removeLabels: [] }));
  } else {
    moves = report.moves;
  }

  if (!moves.length) return { lines: [...head, '', 'the board matches: nothing to write.'], code: 0 };

  let on: string[];
  try { on = statusWorkflows(io.gh, config.project); } catch (err) {
    return { lines: [...head, '', `${(err as Error).message}, so nothing was written: with one of them on, two writers would fight over ${config.statusField}.`], code: 2 };
  }
  if (on.length) {
    return {
      lines: [
        ...head, '',
        `GitHub's own workflows that set ${config.statusField} are on: ${on.join(', ')}.`,
        'Two writers on one field undo each other, so nothing was written. Turn them off in the project\'s Workflows settings, then run this again.',
      ],
      code: 2,
    };
  }

  const width = Math.max(...moves.map((m) => (m.from || 'none').length));
  if (!parsed.yes) {
    return {
      lines: [
        ...head, '',
        `${moves.length} move${moves.length === 1 ? '' : 's'} would be written:`,
        ...moves.map((m) => moveLine(m, width)),
        ...(backward ? ['', `this move goes back, so it would be recorded in ${auditFile(root)}.`] : []),
        '', 'nothing was written. Run it again with --yes to write.',
      ],
      code: 0,
    };
  }

  let written: Written[];
  try {
    const ids = readIds(io.gh, config.project, config.statusField);
    const labels = moves.some((m) => m.addLabels.length) ? repoLabels(io.gh) : new Map<string, string>();
    written = writeMoves(io.gh, ids, read.items, moves, labels);
  } catch (err) {
    return { lines: [...head, '', `${(err as Error).message}; nothing was written.`], code: 2 };
  }
  const done = written.filter((w) => !w.error);
  if (release) for (const w of done) {
    try { io.gh(['issue', 'close', String(w.issue), '--reason', 'completed', '--comment', `Released: ${release}`]); w.notes.push('closed'); } catch (err) { w.notes.push(`not closed: ${(err as Error).message.split('\n')[0]}`); }
  }
  if (backward && done.length) audit(root, { issue: done[0]!.issue, from: done[0]!.from, to: done[0]!.to, project: config.project, forced: true });
  const lines = [...head, ''];
  for (const w of written) {
    lines.push(w.error
      ? `  #${w.issue} not moved: ${w.error}`
      : `  #${w.issue} ${w.from || 'none'} -> ${w.to}${w.labels.length ? `   ${w.labels.join(' ')}` : ''}`);
    for (const n of w.notes) lines.push(`      ${n}`);
  }
  lines.push('', `${done.length} of ${written.length} written.`);
  return { lines, code: done.length === written.length ? 0 : 1, changed: done.length > 0 };
}

/** `board templates`, `board template` and `board create`: a ready-made board, shown first and made with --yes. */
function templateCommand(parsed: Parsed, root: string, io: BoardIo): Outcome {
  if (parsed.verb === 'templates') {
    if (parsed.json) return { lines: [JSON.stringify(TEMPLATES, null, 2)], code: 0 };
    return { lines: [...TEMPLATES.flatMap((t) => [`${t.id.padEnd(12)} ${t.what}`, `${' '.repeat(13)}${t.statuses.map((s) => s.name).join(', ')}`]), '', 'a new board: onecrew board create <template> --owner <owner>; an existing one: onecrew board template <template>'], code: 0 };
  }
  const id = parsed.rest[0];
  if (!id) return { lines: [`usage: onecrew board ${parsed.verb} <${TEMPLATES.map((t) => t.id).join('|')}|own>\n${BOARD_HELP}`], code: 2 };
  const t = templateNamed(id, root);
  if (parsed.json) return { lines: [JSON.stringify(t, null, 2)], code: 0 };

  let project = parsed.project ?? readBoardConfig(root).config?.project;
  const lines: string[] = [];
  if (parsed.verb === 'create') {
    if (!parsed.owner) return { lines: ['usage: onecrew board create <template> --owner <organization or person> [--title "..."] [--yes]'], code: 2 };
    const title = parsed.title ?? `${t.id[0]!.toUpperCase()}${t.id.slice(1)} board`;
    if (!parsed.yes) {
      return { lines: [`a new project "${title}" for ${parsed.owner}, with:`, `  statuses: ${t.statuses.map((s) => s.name).join(', ')}`, `  fields: ${t.fields.map((f) => f.name).join(', ')}`, `  views: ${t.views.map((v) => v.name).join(', ')}`,
        ...(t.labels.length ? [`  labels in this repository: ${t.labels.map((l) => l.name).join(', ')}`] : []), ...(t.milestones.length ? [`  milestones in this repository: ${t.milestones.join(', ')}`] : []), '', 'nothing was made. Run it again with --yes to make it.'], code: 0 };
    }
    project = createProject(io.gh, parsed.owner, title);
    lines.push(`made project ${project.owner}/${project.number} "${title}"`);
  }
  if (!project) return { lines: ['which project? Pass --project <owner>/<number>, or make a new one: onecrew board create'], code: 2 };

  const { steps, byHand } = plan(t, readLive(io.gh, project), project);
  const mapped = existsSync(join(root, BOARD_FILE));
  if (!steps.length && !byHand.length && mapped) return { lines: [...lines, `project ${project.owner}/${project.number} has everything the ${t.id} template names: nothing to change.`], code: 0 };
  if (!parsed.yes) {
    return { lines: [...lines, `project ${project.owner}/${project.number} against the ${t.id} template:`, ...steps.map((s) => `  would make ${s.what}`), ...byHand.map((b) => `  by hand: ${b}`), ...(mapped ? [] : [`  would write ${BOARD_FILE}`]), '', 'nothing was made. Run it again with --yes to make it.'], code: 0 };
  }
  const { done, failed } = applySteps(io.gh, steps);
  lines.push(...done.map((d) => `  made ${d}`), ...failed.map((f) => `  not made: ${f}`), ...byHand.map((b) => `  by hand: ${b}`));
  let changed = done.length > 0;
  if (!mapped) {
    // Only names the project really has are mapped; the rest are mapped once a person has added them.
    const live = readStatuses(io.gh, project);
    const known = t.statuses.filter((s) => live.includes(s.name));
    if (known.length) { lines.push(`  wrote ${writeMapping(root, { project, statusField: 'Status' }, known)}`); changed = true; }
  }
  if (parsed.verb === 'create') lines.push('', "One thing GitHub lets only a person do: switch off the project's own workflows that set Status (Item closed and the like). onecrew board doctor names the ones that are on.");
  return { lines, code: failed.length ? 1 : 0, changed };
}

const pad = (n: number) => (s: string) => s.padEnd(n);

/** `board map`: the mapping against the project's statuses, or one change to it. Only the mapping file is written. */
function mapCommand(parsed: Parsed, root: string, config: BoardConfig, live: string[], notes: string[]): Outcome {
  const head = [`board: ${config.project.owner}/${config.project.number} (${config.statusField})`, ...notes.map((n) => `note: ${n}`)];
  const hasFile = readBoardConfig(root).config !== null;
  const current = hasFile ? config.statuses : null;

  let next: typeof config.statuses;
  let what: string;
  if (parsed.auto) {
    next = applySuggestions(current, live);
    what = 'every state with a status of the same name mapped onto it';
  } else if (parsed.rest.length) {
    const role = roleOf(parsed.rest[0]!);
    if (!role) return { lines: [...head, `'${parsed.rest[0]}' is not a state; the states are: ${Object.values(STATE_WORDS).join(', ')}`], code: 2 };
    const wanted = parsed.rest.slice(1).join(' ').trim();
    if (!wanted) return { lines: [`usage: onecrew board map <state> <status|none> [--yes]\n${BOARD_HELP}`], code: 2 };
    const to = wanted.toLowerCase() === 'none' ? null : live.find((o) => o === wanted) ?? live.find((o) => o.toLowerCase() === wanted.toLowerCase());
    if (to === undefined) {
      return { lines: [...head, `'${wanted}' is not a status on this project; it has: ${live.join(', ')}`, 'nothing here creates a status: add it to the project first, then map it.'], code: 2 };
    }
    const made = remap(current ?? [], live, role, to);
    next = made.statuses;
    what = to === null
      ? `${STATE_WORDS[role]} left with no status, so its move is skipped`
      : `${STATE_WORDS[role]} moved onto ${to}${made.displaced ? `, which takes it from ${STATE_WORDS[made.displaced]} (now with no status)` : ''}`;
  } else {
    return { lines: [...head, '', ...mappingLines(current, live), '', 'change one: onecrew board map <state> <status|none>; map every match: onecrew board map --auto'], code: 0 };
  }

  const same = JSON.stringify(next) === JSON.stringify(current ?? []);
  if (same) return { lines: [...head, '', `${what}: that is already the mapping, so nothing changes.`], code: 0 };
  const shown = mappingLines(next, live);
  if (!parsed.yes) {
    return { lines: [...head, '', `${what}. The mapping would become:`, ...shown, '', `nothing was written. Run it again with --yes to write ${BOARD_FILE}.`], code: 0 };
  }
  const path = writeMapping(root, config, next);
  return { lines: [...head, '', `${what}. Wrote ${path}:`, ...shown], code: 0, changed: true };
}

function mappingLines(statuses: BoardConfig['statuses'] | null, live: string[]): string[] {
  const width = Math.max(...Object.values(STATE_WORDS).map((w) => w.length));
  const lines = ['each state and the status it moves to:'];
  for (const s of suggest(statuses, live)) {
    const mapped = statuses?.find((x) => x.role === s.role)?.name;
    const shown = mapped
      ? `${mapped}${live.includes(mapped) ? '' : `   (not a status on this project; --auto drops it${s.how === 'same name' ? ` and maps ${s.status}` : ''})`}`
      : s.status ? `none   (--auto maps ${s.status})` : 'none';
    lines.push(`  ${pad(width)(STATE_WORDS[s.role])}  ${shown}`);
  }
  const used = new Set((statuses ?? []).filter((x) => x.role).map((x) => x.name));
  const idle = live.filter((o) => !used.has(o));
  if (idle.length) lines.push('', `statuses no state moves to (never moved by onecrew): ${idle.join(', ')}`);
  return lines;
}

/** `board overview`: what the deck's Board view shows. Reads only. */
function overviewLines(config: BoardConfig, read: ReturnType<typeof readBoard>, report: Report, notes: string[]): string[] {
  const lines = [
    `board: ${config.project.owner}/${config.project.number} (${config.statusField})`,
    `${read.snapshot.issues.length} issues, ${read.snapshot.pulls.length} pull requests read${read.truncated ? '; the project has more items than were read' : ''}`,
    ...notes.map((n) => `note: ${n}`),
    '',
  ];
  const byStatus = new Map<string, number[]>();
  for (const i of read.snapshot.issues) if (i.status && i.open) byStatus.set(i.status, [...(byStatus.get(i.status) ?? []), i.number]);
  const named = (n: number[]) => (n.length ? `${String(n.length).padStart(3)}  ${n.slice(0, 8).map((x) => `#${x}`).join(' ')}${n.length > 8 ? ` +${n.length - 8}` : ''}` : '  0');
  const nameWidth = Math.max(...read.statuses.map((s) => s.length), 6);
  const stateWidth = Math.max(...Object.values(STATE_WORDS).map((w) => w.length));
  lines.push('open issues by status:');
  for (const status of read.statuses) {
    const role = config.statuses.find((s) => s.name === status)?.role;
    lines.push(`  ${pad(nameWidth)(status)}  ${pad(stateWidth)(role ? STATE_WORDS[role] : '(not moved)')}${named(byStatus.get(status) ?? [])}`);
  }
  const loose = read.snapshot.issues.filter((i) => i.open && !i.status).length;
  if (loose) lines.push(`  ${pad(nameWidth)('no status')}  ${pad(stateWidth)('')}${String(loose).padStart(3)}`);
  const missing = suggest(config.statuses, read.statuses).filter((s) => !config.statuses.some((x) => x.role === s.role)).map((s) => STATE_WORDS[s.role]);
  if (missing.length) lines.push('', `states with no status, so their moves are skipped: ${missing.join(', ')}`);
  lines.push('');
  if (!report.moves.length) {
    lines.push('the board matches: nothing is missing.');
  } else {
    lines.push(`${report.moves.length} move${report.moves.length === 1 ? ' is' : 's are'} missing:`);
    const width = Math.max(...report.moves.map((m) => (m.from || 'none').length));
    for (const m of report.moves) lines.push(moveLine(m, width));
  }
  lines.push('', 'nothing was written. `board apply` writes the missing moves; `board map` changes which status each state moves to.');
  return lines;
}
