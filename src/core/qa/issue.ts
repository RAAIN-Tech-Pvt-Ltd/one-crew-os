/** What an issue says that a test needs: its acceptance criteria and the steps that show a bug. */

/** Whitespace collapsed and a trailing full stop dropped, so a criterion matches however it was wrapped. */
export const normalize = (text: string): string => String(text).replace(/\s+/g, ' ').trim().replace(/\.$/, '');

/** The list items under a heading, or under a line of its own that ends in a colon; null when the issue has neither. */
export function itemsUnder(body: string | null | undefined, heading: RegExp): string[] | null {
  const lines = String(body ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => { const m = /^(?:#{1,5}\s*(.+?)\s*:?|(\S.*?)\s*:)\s*$/.exec(line.trim()); return m !== null && heading.test((m[1] ?? m[2])!); });
  if (start < 0) return null;
  const items: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,5}\s/.test(line.trim())) break;
    const item = /^\s{0,3}(?:[-*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(line);
    if (item) items.push(normalize(item[1]!));
    else if (items.length && /^\s{2,}\S/.test(line)) items[items.length - 1] = normalize(`${items.at(-1)} ${line}`);
  }
  return items;
}
/** The heading may be short, or end in a note: `Acceptance`, `Acceptance criteria (for the plan)`; bug reports say `Done when:`. */
export const issueCriteria = (body: string | null | undefined): string[] | null => itemsUnder(body, /^(acceptance( criteria)?|done when)( \(.*\))?$/i);
export const issueSteps = (body: string | null | undefined): string[] | null => itemsUnder(body, /^(steps to reproduce|how to reproduce|reproduction|to reproduce|steps)$/i);
