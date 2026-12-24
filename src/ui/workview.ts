/** The work map as a table: what is next, and what can be done with each item. Pure; every action is a typed command. */
import { blank, line, summary, table, type Action, type ViewRow } from './table.ts';

export interface WorkLine { id: string; title: string; status: string; priority?: number }

// Titles are other people's text: shown on one line, never acted on.
const clean = (t: string): string => t.replace(/[\u0000-\u001f\u007f]/g, ' ');
const ID = /^[\w.-]+$/;

export function workActions(t: WorkLine): Action[] {
  if (!ID.test(t.id) || t.status === 'done') return [];
  if (t.status === 'in-progress') return [{ label: 'done', command: `work done ${t.id}` }, { label: 'note', command: 'work note ""' }];
  return [{ label: 'start', command: `work start ${t.id}` }, { label: 'top', command: `work move ${t.id} top` }, { label: 'block', command: `work block ${t.id} ` }];
}

export function workTable(items: readonly WorkLine[], width: number): ViewRow[] {
  return table(
    [{ head: 'ID', width: 8 }, { head: 'P', width: 3 }, { head: 'STATUS', width: 11 }, { head: 'TITLE' }],
    items.map((t) => ({
      cells: [{ t: t.id, c: 'yellow' as const }, t.priority === undefined ? '' : `P${t.priority}`, { t: t.status, c: t.status === 'in-progress' ? 'green' as const : t.status === 'blocked' ? 'red' as const : 'gray' as const }, clean(t.title)],
      actions: workActions(t),
    })),
    width,
  );
}

/** `most` limits the overview to what is next; the All items sub-tab shows every one. */
export function workViewRows(items: readonly WorkLine[], width: number, most = items.length): ViewRow[] {
  if (!items.length) return summary('No open work items', 'darkgray', [{ label: 'Add item', command: 'work add ""' }, { label: 'Sync', command: 'work sync', run: true }], width);
  const doing = items.filter((t) => t.status === 'in-progress').length;
  const blocked = items.filter((t) => t.status === 'blocked').length;
  return [
    ...summary(`${items.length} open  ·  ${doing} in progress  ·  ${blocked} blocked`, 'green', [{ label: 'Add item', command: 'work add ""' }, { label: 'Sync', command: 'work sync', run: true }], width),
    blank(),
    ...workTable(items.slice(0, most), width),
    ...(items.length > most ? [line(`  and ${items.length - most} more on All items`, 'darkgray', width)] : []),
  ];
}
