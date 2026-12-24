/**
 * One short question to the smallest model a person has, through the same runner as any other work: it reads only, and
 * what it spends is in the usage report under its own name. Used to name the kind of a request when a person turned
 * that on, and to summarize a conversation that is handed over.
 */
import { classifyPrompt, readClassified, type Classifier } from '../routing/kinds.ts';
import { READ_ONLY_ARGS } from './review.ts';
import { runTask, type Deps } from './runner.ts';

/** The answer, or null when no account could give one; the caller always has a way on without it. */
export async function askSmall(deps: Deps, prompt: string, cwd: string, what: 'kind' | 'summary'): Promise<string | null> {
  const outcome = await runTask(deps, { prompt, cwd, itemId: `onecrew:${what}`, model: 'light', signals: { kind: 'trivial' }, readOnly: true, argsFor: (p) => (p === 'other' || p === 'opencode' ? [] : READ_ONLY_ARGS[p]), brief: true });
  return outcome.status === 'done' ? outcome.text : null;
}

/** The small model that names a kind, or undefined unless the person turned it on. */
export function classifierOf(deps: Deps, cwd: string): Classifier | undefined {
  if (!deps.store.settings().askKind) return undefined;
  return async (request) => readClassified(await askSmall(deps, classifyPrompt(request), cwd, 'kind') ?? '');
}
