/**
 * Cards a view does not show because they lack a value its filter asks for: an issue with no Priority is on the project
 * and on no priority board, and nothing on GitHub says so. A card a filter leaves out on purpose is not reported.
 */
import type { Gh } from '../git/github.ts';
import type { ProjectRef } from './github.ts';

export interface Hidden { issue: number; view: string; missing: string }
type Card = Record<string, unknown> & { content?: { number?: unknown; type?: unknown } };

/** The fields a filter needs a value in: `priority:P0,P1` needs one, `-status:Done`, `no:assignee` and `is:open` do not. */
export function needed(filter: string): string[] {
  const out = new Set<string>();
  for (const m of filter.matchAll(/(^|\s)(-?)([\w-]+|"[^"]+"):("[^"]*"|\S)/g)) {
    const name = m[3]!.replaceAll('"', '').toLowerCase();
    if (!m[2] && !['is', 'no', 'has', 'repo', 'reason', 'updated', 'last-updated', 'label', 'assignee'].includes(name)) out.add(name);
  }
  return [...out];
}

const plain = (s: string): string => s.toLowerCase().replaceAll(/[\s_-]/g, '');

export function hiddenCards(cards: readonly Card[], views: readonly { name: string; filter: string }[], fields: readonly string[]): Hidden[] {
  const out: Hidden[] = [];
  for (const card of cards) {
    if (card.content?.type !== 'Issue' || typeof card.content.number !== 'number') continue;
    const has = new Set(Object.entries(card).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k]) => plain(k)));
    for (const v of views) {
      for (const want of needed(v.filter)) {
        const field = fields.find((f) => plain(f) === plain(want));
        if (field && !has.has(plain(field))) out.push({ issue: card.content.number, view: v.name, missing: field });
      }
    }
  }
  return out;
}

export function readCards(gh: Gh, project: ProjectRef): Card[] {
  return (JSON.parse(gh(['project', 'item-list', String(project.number), '--owner', project.owner, '--format', 'json', '--limit', '1000'])) as { items?: Card[] }).items ?? [];
}

/** One line for each view and field, so forty cards without a priority are one thing to read. */
export function hiddenLines(hidden: readonly Hidden[]): string[] {
  const groups = new Map<string, number[]>();
  for (const h of hidden) { const k = `the view ${h.view} does not show cards with no ${h.missing}`; groups.set(k, [...(groups.get(k) ?? []), h.issue]); }
  return [...groups].map(([k, n]) => `${k}: ${n.slice(0, 12).map((x) => `#${x}`).join(' ')}${n.length > 12 ? ` and ${n.length - 12} more` : ''}`);
}
