/**
 * Completion of file and folder names for a command typed after `!`, inside the active project's folder.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** The line with its last word completed as far as every candidate agrees, and the candidates. */
export function completePath(line: string, dir: string): { line: string; hits: string[] } {
  const word = /[^\s!"']*$/.exec(line)?.[0] ?? '';
  const slash = word.lastIndexOf('/');
  const folder = word.slice(0, slash + 1);
  const start = word.slice(slash + 1);
  let hits: string[];
  try {
    hits = readdirSync(join(dir, folder), { withFileTypes: true }).filter((e) => e.name.startsWith(start)).map((e) => folder + e.name + (e.isDirectory() ? '/' : '')).sort();
  } catch {
    return { line, hits: [] };
  }
  if (!hits.length) return { line, hits };
  let common = hits[0]!;
  for (const h of hits) while (!h.startsWith(common)) common = common.slice(0, -1);
  return { line: line.slice(0, line.length - word.length) + common, hits };
}
