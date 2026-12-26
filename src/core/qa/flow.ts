/**
 * What follows a test, as each team works: the board column an issue goes to, the labels, the review on the pull request,
 * and who does the rework. It is `flow` in `.onecrew/qa.json`. Without it nothing is moved. Only columns and labels that
 * are there are used; none is ever created.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readBoardConfig, ROLES } from '../board/config.ts';
import { readBoard } from '../board/github.ts';
import { statusNamed, type Role } from '../board/model.ts';
import { audit, readIds, repoLabels, statusWorkflows, writeMoves } from '../board/write.ts';
import type { Gh } from '../git/github.ts';
import type { GitHubApi } from '../roles/github.ts';

export const MOMENTS = ['started', 'passed', 'failed'] as const;
export type Moment = (typeof MOMENTS)[number];
export interface Moves {
  /** A state of the board mapping, such as `rework`, or the name of a column. */
  status?: string;
  addLabels?: string[];
  removeLabels?: string[];
  /** A review on the pull request. */
  review?: 'request-changes' | 'approve';
}
export interface Rework {
  /** Who changes the code after a failed test. */
  by: 'person' | 'agent';
  /** Asks in the Inbox before an agent starts. */
  ask: boolean;
  /** How often an agent tries before a person takes over. */
  rounds: number;
}
export type Flow = { [M in Moment]?: Moves } & { rework: Rework };
export const NO_FLOW: Flow = { rework: { by: 'person', ask: true, rounds: 2 } };

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Reads `flow`, and names every entry that is wrong. */
export function parseFlow(raw: unknown): { flow: Flow; wrong: string[] } {
  const flow: Flow = { rework: { ...NO_FLOW.rework } }, wrong: string[] = [];
  if (raw === undefined) return { flow, wrong };
  if (!isMap(raw)) return { flow, wrong: ['flow names what happens when a test is started, passed or failed'] };
  for (const k of Object.keys(raw)) if (![...MOMENTS, 'rework'].includes(k)) wrong.push(`flow.${k} is not known (known: ${MOMENTS.join(', ')}, rework)`);
  for (const m of MOMENTS) {
    const v = raw[m];
    if (v === undefined) continue;
    if (!isMap(v)) { wrong.push(`flow.${m} must hold its fields`); continue; }
    for (const k of Object.keys(v)) if (!['status', 'addLabels', 'removeLabels', 'review'].includes(k)) wrong.push(`flow.${m}.${k} is not known (known: status, addLabels, removeLabels, review)`);
    if (v.status !== undefined && !(typeof v.status === 'string' && v.status.trim())) wrong.push(`flow.${m}.status is a board column`);
    for (const k of ['addLabels', 'removeLabels']) if (v[k] !== undefined && !(Array.isArray(v[k]) && (v[k] as unknown[]).every((x) => typeof x === 'string' && x.trim()))) wrong.push(`flow.${m}.${k} is a list of labels`);
    if (v.review !== undefined && !(m === 'failed' ? v.review === 'request-changes' : m === 'passed' && v.review === 'approve')) wrong.push(`flow.${m}.review is ${m === 'failed' ? 'request-changes' : m === 'passed' ? 'approve' : 'only for passed and failed'}`);
    flow[m] = v as Moves;
  }
  const r = raw.rework;
  if (r !== undefined) {
    if (!isMap(r)) wrong.push('flow.rework must hold its fields');
    else {
      for (const k of Object.keys(r)) if (!['by', 'ask', 'rounds'].includes(k)) wrong.push(`flow.rework.${k} is not known (known: by, ask, rounds)`);
      if (r.by !== undefined && r.by !== 'person' && r.by !== 'agent') wrong.push('flow.rework.by is person or agent');
      if (r.ask !== undefined && typeof r.ask !== 'boolean') wrong.push('flow.rework.ask is true or false');
      if (r.rounds !== undefined && !(Number.isInteger(r.rounds) && (r.rounds as number) >= 1 && (r.rounds as number) <= 5)) wrong.push('flow.rework.rounds is a whole number from 1 to 5');
      flow.rework = { ...NO_FLOW.rework, ...(r as Partial<Rework>) };
    }
  }
  return { flow, wrong };
}

/** Writes one moment, or the rework, into `.onecrew/qa.json` and leaves the rest of the file as it is. */
export function setFlow(root: string, part: Moment | 'rework', value: object | null): void {
  const file = join(root, '.onecrew', 'qa.json'), raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> : { version: 1, projects: {} };
  const flow = { ...(isMap(raw.flow) ? raw.flow : {}) };
  if (value && Object.keys(value).length) flow[part] = value; else delete flow[part];
  const { wrong } = parseFlow(flow);
  if (wrong.length) throw new Error(wrong.join('; '));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ ...raw, flow }, null, 2)}\n`);
}

/** The columns and labels a team can choose from, as they are on GitHub now. */
export function flowChoices(root: string, gh: Gh): { statuses: { value: string; label: string }[]; labels: string[]; problems: string[] } {
  const problems: string[] = [], { config } = readBoardConfig(root);
  if (!config) problems.push('This repository has no board mapping yet: onecrew board map --auto --project <owner>/<number>');
  let labels: string[] = [];
  try { labels = [...repoLabels(gh).values()]; } catch (e) { problems.push((e as Error).message); }
  return { statuses: (config?.statuses ?? []).map((s) => ({ value: s.role ?? s.name, label: s.name })), labels, problems };
}

export interface FlowIO { gh: Gh; api: GitHubApi; root: string; repo: string }
/** Makes the moves of one moment. What could not be done is said and stops nothing: the result of the test stands. */
export function follow(io: FlowIO, flow: Flow, moment: Moment, pull: { number: number }, issues: readonly number[], why: string): string[] {
  const m = flow[moment], said: string[] = [];
  if (!m) return said;
  const attempt = (what: string, run: () => void): void => { try { run(); } catch (e) { said.push(`${what}: ${(e as Error).message.split('\n')[0]}`); } };
  if (m.status && issues.length) attempt('The board was not changed', () => {
    const { config, problems } = readBoardConfig(io.root);
    if (!config) throw new Error(problems[0] ?? 'there is no board mapping');
    const to = (ROLES as readonly string[]).includes(m.status!) ? statusNamed(config, m.status as Role) : m.status!;
    if (!to) throw new Error(`no column stands for '${m.status}'; onecrew board map shows them`);
    const busy = statusWorkflows(io.gh, config.project);
    if (busy.length) throw new Error(`GitHub's own project workflows set the status too: ${busy.join(', ')}. Turn them off in the project's settings`);
    const board = readBoard(io.gh, config.project, config.statusField), ids = readIds(io.gh, config.project, config.statusField);
    if (!ids.options.has(to)) throw new Error(`the board has no column '${to}'`);
    for (const n of issues) {
      const from = board.snapshot.issues.find((i) => i.number === n)?.status;
      if (from === to) continue;
      if (!board.items.has(n)) { said.push(`#${n} is not on the board`); continue; }
      const [w] = writeMoves(io.gh, ids, board.items, [{ issue: n, from: from ?? '', to, event: 'by-hand', why, addLabels: [], removeLabels: [] }], new Map());
      if (w!.error) { said.push(`#${n} was not moved: ${w!.error}`); continue; }
      audit(io.root, { issue: n, from: from ?? null, to, by: 'onecrew qa', why });
      said.push(`#${n} moved to ${to}`);
    }
  });
  if (m.addLabels?.length || m.removeLabels?.length) attempt('The labels were not changed', () => {
    const known = repoLabels(io.gh);
    for (const [flag, list] of [['--add-label', m.addLabels ?? []], ['--remove-label', m.removeLabels ?? []]] as const) for (const want of list) {
      const l = known.get(want.toLowerCase());
      if (!l) { said.push(`the repository has no label '${want}'`); continue; }
      for (const [kind, n] of [['pr', pull.number] as const, ...issues.map((i) => ['issue', i] as const)]) attempt(`Label '${l}' on #${n}`, () => { io.gh([kind, 'edit', String(n), flag, l]); });
      said.push(`label ${l} ${flag === '--add-label' ? 'added' : 'removed'}`);
    }
  });
  if (m.review) attempt('No review was written', () => {
    io.api.call('POST', `repos/${io.repo}/pulls/${pull.number}/reviews`, { event: m.review === 'approve' ? 'APPROVE' : 'REQUEST_CHANGES', body: why });
    said.push(m.review === 'approve' ? 'approved the pull request' : 'asked for changes on the pull request');
  });
  return said;
}
