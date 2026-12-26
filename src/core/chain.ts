/**
 * Append-only files whose lines vouch for one another: each entry names the hash of the one before it, so an edited or
 * removed line shows. They are committed, and two branches both add to them. Git keeps both sides' lines
 * (`merge=union`), so an entry may have more than one next entry, and the first entry after a merge names every line
 * nothing follows yet. What no file can show is that its very last entries were cut off.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface Linked { prev: string | string[]; hash: string }
export type ChainCheck = { ok: true } | { ok: false; line: number; reason: string };

const FIRST = 'genesis';
const before = (e: Linked): string[] => (Array.isArray(e.prev) ? e.prev : [e.prev]);

/** The entries of a file, each once: a merge can bring the same line in from both sides. */
export function readChain<T extends Linked>(file: string): T[] {
  if (!existsSync(file)) return [];
  return unique(readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as T));
}

function unique<T extends Linked>(entries: T[]): T[] {
  const seen = new Set<string>();
  return entries.filter((e) => { const line = JSON.stringify(e); if (seen.has(line)) return false; seen.add(line); return true; });
}

/** What the next entry names: the last entry, or after a merge the last entry of each side. */
export function tips(entries: readonly Linked[]): string | string[] {
  const followed = new Set(entries.flatMap(before));
  const last = entries.map((e) => e.hash).filter((h) => !followed.has(h));
  return last.length > 1 ? last : last[0] ?? FIRST;
}

/** Walks the whole file and names the first entry that was edited, or whose entry before it is gone or came later. */
export function checkChain<T extends Linked>(entries: readonly T[], hashOf: (e: Omit<T, 'hash'>) => string): ChainCheck {
  const known = new Set([FIRST]);
  for (const [i, e] of entries.entries()) {
    if (!before(e).length || before(e).some((h) => !known.has(h))) return { ok: false, line: i + 1, reason: 'the entry before it is missing (a line was removed, reordered or edited)' };
    const { hash, ...rest } = e;
    if (hashOf(rest) !== hash) return { ok: false, line: i + 1, reason: 'it was edited after it was written' };
    known.add(hash);
  }
  return { ok: true };
}

export function addLine(file: string, entry: Linked): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

/** Tells git to keep both sides' lines of these files when branches meet, in the folder's own `.gitattributes`. */
export function keepBothSides(dir: string, files: readonly string[]): void {
  const at = join(dir, '.gitattributes');
  if (existsSync(at)) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(at, `# Two branches both add to these files: git keeps the lines of both.\n${files.map((f) => `${f} merge=union\n`).join('')}`);
}
