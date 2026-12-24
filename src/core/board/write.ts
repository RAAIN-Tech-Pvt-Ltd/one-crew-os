/**
 * The board's one writer. A move sets an issue's Status on the project and, for rework, adds or removes the label the
 * mapping names. Every write is one `gh` call through the user's own login, nothing here creates a status, a field or
 * a label, and a move is computed again from the live board each time, so running it twice writes nothing the second
 * time.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { workspacePaths } from '../paths.ts';
import type { Gh } from '../git/github.ts';
import type { ProjectRef } from './github.ts';
import { rankOf, type BoardConfig } from './model.ts';
import type { Drift } from './reconcile.ts';

export interface BoardIds {
  projectId: string;
  fieldId: string;
  /** Option name to option id, for the Status field. */
  options: Map<string, string>;
}

function json<T>(text: string, what: string): T {
  try { return JSON.parse(text) as T; } catch { throw new Error(`${what} returned output that is not JSON`); }
}

/** The ids a write needs: the project's, the Status field's and each option's. */
export function readIds(gh: Gh, project: ProjectRef, field: string): BoardIds {
  const view = json<{ id?: unknown }>(gh(['project', 'view', String(project.number), '--owner', project.owner, '--format', 'json']), `gh project view ${project.number}`);
  if (typeof view.id !== 'string') throw new Error(`project ${project.owner}/${project.number} gave no id`);
  const fields = json<{ fields?: { id?: unknown; name?: unknown; options?: { id?: unknown; name?: unknown }[] }[] }>(
    gh(['project', 'field-list', String(project.number), '--owner', project.owner, '--format', 'json']),
    `gh project field-list ${project.number}`,
  );
  const f = (fields.fields ?? []).find((x) => x.name === field);
  if (!f || typeof f.id !== 'string') throw new Error(`project ${project.owner}/${project.number} has no '${field}' field`);
  const options = new Map<string, string>();
  for (const o of f.options ?? []) if (typeof o.name === 'string' && typeof o.id === 'string') options.set(o.name, o.id);
  return { projectId: view.id, fieldId: f.id, options };
}

/**
 * GitHub's own project workflows that set Status. With one of them on, two writers fight over the same field, so the
 * owner decided (2026-12-14) that onecrew is the only one: they are named here and the write is refused until they are
 * off. Turning them off is done by a person, in the project's settings.
 */
const STATUS_WORKFLOWS = ['Item added to project', 'Item reopened', 'Item closed', 'Pull request merged', 'Code changes requested', 'Code review approved', 'Pull request linked to issue'];

export function statusWorkflows(gh: Gh, project: ProjectRef): string[] {
  const query = (kind: 'organization' | 'user') => `query($login:String!,$number:Int!){${kind}(login:$login){projectV2(number:$number){workflows(first:50){nodes{name enabled}}}}}`;
  let nodes: { name?: unknown; enabled?: unknown }[] | undefined;
  let last = '';
  for (const kind of ['organization', 'user'] as const) {
    try {
      const data = json<{ data?: Record<string, { projectV2?: { workflows?: { nodes?: { name?: unknown; enabled?: unknown }[] } } } | null> }>(
        gh(['api', 'graphql', '-f', `query=${query(kind)}`, '-f', `login=${project.owner}`, '-F', `number=${project.number}`]),
        'the project workflows query',
      );
      nodes = data.data?.[kind]?.projectV2?.workflows?.nodes;
      if (nodes) break;
    } catch (err) { last = (err as Error).message; }
  }
  if (!nodes) throw new Error(`could not read the project's built-in workflows${last ? ` (${last.split('\n')[0]})` : ''}`);
  return nodes.filter((n) => n.enabled === true && typeof n.name === 'string' && STATUS_WORKFLOWS.includes(n.name)).map((n) => n.name as string);
}

export interface Written {
  issue: number;
  from: string;
  to: string;
  labels: string[];
  /** What could not be done, said plainly: a missing label, a failed call. A move with an error did not happen. */
  error?: string;
  notes: string[];
}

/**
 * Labels the repository already has, keyed by lower case to their own spelling (GitHub treats names case-blind), so a
 * missing one is reported, not made.
 */
export function repoLabels(gh: Gh): Map<string, string> {
  const names = json<{ name?: unknown }[]>(gh(['label', 'list', '--limit', '500', '--json', 'name']), 'gh label list').map((l) => String(l.name ?? '')).filter(Boolean);
  return new Map(names.map((n) => [n.toLowerCase(), n]));
}

/** Writes the moves. Each is independent: one that fails is reported and the rest still go. */
export function writeMoves(gh: Gh, ids: BoardIds, items: Map<number, string>, moves: Drift[], labels: Map<string, string>): Written[] {
  return moves.map((m) => {
    const out: Written = { issue: m.issue, from: m.from, to: m.to, labels: [], notes: [] };
    const item = items.get(m.issue);
    const option = ids.options.get(m.to);
    if (!item) return { ...out, error: 'the issue is not on the project' };
    if (!option) return { ...out, error: `'${m.to}' is not an option of the field` };
    try {
      gh(['project', 'item-edit', '--id', item, '--project-id', ids.projectId, '--field-id', ids.fieldId, '--single-select-option-id', option]);
    } catch (err) {
      return { ...out, error: (err as Error).message.split('\n')[0] ?? 'the move failed' };
    }
    for (const want of m.addLabels) {
      const l = labels.get(want.toLowerCase());
      if (!l) { out.notes.push(`no label '${want}' in the repository, so none was added or made`); continue; }
      try { gh(['issue', 'edit', String(m.issue), '--add-label', l]); out.labels.push(`+${l}`); } catch (err) { out.notes.push(`adding '${l}' failed: ${(err as Error).message.split('\n')[0]}`); }
    }
    for (const l of m.removeLabels) {
      try { gh(['issue', 'edit', String(m.issue), '--remove-label', l]); out.labels.push(`-${l}`); } catch (err) { out.notes.push(`removing '${l}' failed: ${(err as Error).message.split('\n')[0]}`); }
    }
    return out;
  });
}

/**
 * A move a person asks for by name. It goes forward in the mapping's order; going back, or to or from a status the
 * mapping does not order, needs `force`, and each such move is written to the audit log.
 */
export function manualMove(config: BoardConfig, issue: number, from: string | null, to: string, force: boolean): { move: Drift; backward: boolean } {
  const here = from ? rankOf(config, from) : undefined;
  const there = rankOf(config, to);
  if (from === to) throw new Error(`#${issue} is already in ${to}`);
  const ordered = here !== undefined && there !== undefined;
  const backward = !ordered || there! <= here!;
  if (backward && !force) {
    throw new Error(ordered
      ? `${to} comes before ${from} on this board, so the move goes backward; pass --force to make it (it is recorded)`
      : `${from ?? 'no status'} -> ${to} is not in the mapping's order; pass --force to make it (it is recorded)`);
  }
  return { move: { issue, from: from ?? '', to, event: 'by-hand', why: 'moved by hand', addLabels: [], removeLabels: [] }, backward };
}

/** Where forced moves are recorded: with this workspace's records on this machine, never in the repository. */
export const auditFile = (root: string): string => join(workspacePaths(root).dir, 'board-moves.jsonl');

/** One line per forced move. */
export function audit(root: string, line: Record<string, unknown>): void {
  const file = auditFile(root);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...line })}\n`);
}
