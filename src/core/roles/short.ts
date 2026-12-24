/**
 * Keeping what a role writes short (ADR 0014, issue 272). An agent's output is held to `LIMITS` by `check`; the
 * engine's own readers are written to the same limits here. Nothing is cut silently: a shortened list says how many
 * lines it left out and where the whole text is.
 */
import { DEFAULT_LIMITS, type Limits } from './store.ts';

const NOTHING = '  - nothing found';

/** A company report's sections that found something, each entry as `heading: entry`. */
export function found(lines: readonly string[]): string[] {
  const out: string[] = [];
  let heading = '';
  for (const l of lines) {
    if (!l.startsWith('  - ')) { heading = l; continue; }
    if (l !== NOTHING) out.push(`${heading}: ${l.slice(4)}`);
  }
  return out;
}

/** At most `most` lines; the rest replaced by one line that counts them and says where to read them. */
export function cap(lines: readonly string[], most: number, where: string): string[] {
  if (lines.length <= most) return [...lines];
  const kept = lines.slice(0, most - 1);
  return [...kept, `${lines.length - kept.length} more: ${where}`];
}

/**
 * A company report as a role's brief: its header and the sections that found nothing are left out, and what is left
 * fits a brief. The whole report stays one command away.
 */
export function companyBrief(role: string, lines: readonly string[], LIMITS: Limits = DEFAULT_LIMITS): string[] {
  const [, ...body] = lines;
  // A line that is neither an entry nor a section heading says something on its own, such as "No decisions recorded."
  const notes = body.filter((l, i) => !l.startsWith('  - ') && !body[i + 1]?.startsWith('  - ') && !l.startsWith('Proposed follow-up'));
  const rows = [...notes, ...found(body)].map((l) => (l.length > LIMITS.line ? `${l.slice(0, LIMITS.line - 1)}…` : l));
  if (!rows.length) return [`${role}: nothing found in the company records.`];
  return cap(rows, LIMITS.brief, `onecrew company brief ${role}`);
}
