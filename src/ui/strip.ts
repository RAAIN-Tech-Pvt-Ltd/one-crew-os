/**
 * The look of every row of tabs, the top bar and the sub-tabs under it alike: plain labels between dividers over a light
 * line, and the open tab marked only by its text colour. Without colour, brackets mark it instead, `[ Overview ]`, at
 * the same width, so opening a tab moves nothing either way.
 */
import type { Strip } from '../core/agentpane/pane.ts';
import { coloring } from './ansi.ts';

/** A tab's label as drawn: the same width open or not. */
export const tabLabel = (label: string, open: boolean, colour = coloring(), pad: 1 | 2 = 2): string => {
  const space = ' '.repeat(pad - 1);
  return open && !colour ? `[${space}${label}${space}]` : ` ${space}${label}${space} `;
};

/** The line under a row of tabs: a joint under each divider, light elsewhere. A dot between two tabs has no joint. */
export function underline(width: number, hits: readonly { from: number; to: number; dot?: boolean }[]): string {
  const joints = new Set(hits.filter((h) => !h.dot).map((h) => h.to + 1));
  return Array.from({ length: Math.max(0, width) }, (_, i) => (joints.has(i + 1) ? '┴' : '─')).join('');
}

export function chipStrip(chips: readonly { id: string; label: string }[], open: string, width: number): Strip {
  let text = '';
  const hits = chips.map((t) => {
    const label = tabLabel(t.label, t.id === open);
    const from = text.length + 1;
    text += `${label}│`;
    return { id: t.id, from, to: from + label.length - 1 };
  });
  const active = hits.find((h) => h.id === open) ?? { from: 1, to: 0 };
  return { text: text.slice(0, Math.max(0, width)), under: underline(width, hits), active: { from: active.from, to: active.to }, hits };
}
