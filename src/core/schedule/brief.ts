/** A scheduled report on a person's own computer: what they may read, answered by an agent connected here. */
import { askerHere } from '../chat/cli.ts';
import { ChatService } from '../chat/service.ts';
import { ghAsync } from '../host/github-work.ts';
import { dataHome } from '../paths.ts';

export async function briefHere(root: string, task: string, home: string = dataHome()): Promise<{ text: string; costUsd?: number }> {
  const r = await new ChatService({ root, home, gh: ghAsync }).report(askerHere(root), task);
  return { text: reportText(r), ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}) };
}

/** The report as it is kept and sent: its text, what it is based on, and what could not be read. */
export const reportText = (r: { text: string; sources: readonly string[]; notes: readonly string[] }): string =>
  [r.text, ...(r.sources.length ? ['', 'From:', ...r.sources.map((s) => `- ${s}`)] : []), ...(r.notes.length ? ['', 'Could not be read:', ...r.notes.map((s) => `- ${s}`)] : [])].join('\n');
