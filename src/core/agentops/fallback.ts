/**
 * The free OpenCode models that keep work going when every paid account is at its limit. Which of them may be used is
 * the person's trust filter (`../routing/trust.ts`); nothing is assumed about where an unlisted model is hosted.
 */
import { envFor, type Account } from '../capacity/accounts.ts';
import { DEFAULT_FILTER, judgeFree, type FreeFilter, type FreeVerdict, type TrustedModel } from '../routing/trust.ts';
import { nodeSpawner, scrubbedEnv, type Spawner } from './providers.ts';

export const isFreeModel = (model: string): boolean => /[-:]free$/i.test(model);

export interface FreeSetting { filter: FreeFilter; trusted: TrustedModel[] }

/** A trust entry may name the model in full under `opencode`, or by the vendor part before the slash. */
export function judgeOpencode(model: string, setting: FreeSetting | undefined): FreeVerdict {
  const filter = setting?.filter ?? DEFAULT_FILTER;
  const whole = judgeFree('opencode', model, filter, setting?.trusted);
  const slash = model.indexOf('/');
  if (whole.origin !== 'origin unknown' || slash < 0) return whole;
  return judgeFree(model.slice(0, slash), model.slice(slash + 1), filter, setting?.trusted);
}

export interface FreeChoice { account: Account; model: string; origin: string }

/**
 * The free models to try, in order: each enabled OpenCode account's own models, or what its program lists, narrowed to
 * the free ones the filter allows. `refused` counts those the filter held back, so the person can be told.
 */
export async function freeChoices(accounts: Account[], setting: FreeSetting | undefined, cwd: string, spawner: Spawner = nodeSpawner): Promise<{ choices: FreeChoice[]; refused: number }> {
  const choices: FreeChoice[] = [];
  let refused = 0;
  for (const account of accounts.filter((a) => a.provider === 'opencode')) {
    let models = account.models ?? [];
    if (!models.length) {
      const listed = await spawner('opencode', ['models'], { cwd, env: envFor(account, scrubbedEnv()), input: '', timeoutMs: 60_000 });
      if (listed.code === 0) models = listed.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^\S+\/\S+$/.test(l));
    }
    for (const model of models.filter(isFreeModel)) {
      const verdict = judgeOpencode(model, setting);
      if (verdict.allowed) choices.push({ account, model, origin: verdict.origin });
      else refused += 1;
    }
  }
  return { choices, refused };
}
