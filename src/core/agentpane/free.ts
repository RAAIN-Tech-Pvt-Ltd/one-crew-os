/**
 * A deck session that stops at its account's limit is offered a free model (#82). Nothing moves by itself: a deck
 * session is the person's conversation, and OpenCode does not ask before each tool the way Claude Code does in the deck,
 * so the person types `continue free`. The free model is the first one the trust filter allows, as for `dispatch`.
 */
import { classifyFailure } from '../capacity/failure.ts';
import { freeChoices, isFreeModel, judgeOpencode, type FreeChoice } from '../agentops/fallback.ts';
import { nodeSpawner, type Spawner } from '../agentops/providers.ts';
import type { AgentOpsStore } from '../agentops/store.ts';

/** Whether what a turn printed when it failed says the account is at a limit, not that something else went wrong. */
export function stoppedAtLimit(text: string, now: number = Date.now()): boolean {
  return ['session-limit', 'weekly-limit', 'rate-limit'].includes(classifyFailure(text, now).kind);
}

export const freeOffer = (account: string): string =>
  `! ${account} is at its limit. Type continue free to carry this session on to a free model on OpenCode, which does not ask before each tool.`;

/** The free model to carry a session on, or what is missing for one. */
export async function pickFree(ops: AgentOpsStore, cwd: string, spawner: Spawner = nodeSpawner): Promise<{ choice: FreeChoice } | { problem: string }> {
  const accounts = ops.accounts().filter((a) => a.enabled && a.provider === 'opencode');
  if (!accounts.length) return { problem: 'no OpenCode account to carry on with: account add opencode [name], then sign it in' };
  const { choices, refused } = await freeChoices(accounts, ops.settings().freeModels, cwd, spawner);
  if (choices[0]) return { choice: choices[0] };
  return {
    problem: refused
      ? `${refused} free model(s) are not on your trusted list. Trust one with: onecrew usage free-models --trust <provider:model> --hosting eu|us --source <page>`
      : 'no free model found on your OpenCode accounts',
  };
}

/** Why a free model named for an OpenCode session may not be used, or undefined when it may. */
export function refusedFree(ops: AgentOpsStore, model: string | undefined): string | undefined {
  if (!model || !isFreeModel(model)) return undefined;
  const verdict = judgeOpencode(model, ops.settings().freeModels);
  return verdict.allowed ? undefined : `${model} (${verdict.origin}) is ${verdict.reason}. Trust it with onecrew usage free-models, or choose another model with /model`;
}
