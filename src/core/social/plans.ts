/** Post plans: what a plan may say, its slots, and the posts that are due to be drafted. */
import { isAbsolute, normalize } from 'node:path';
import { hasRegistry, verified } from '../company/people.ts';
import { nextSlot, parseCadence } from '../schedule/schedule.ts';
import type { SocialStore } from './store.ts';
import { ACCOUNT, type AccountId, type MediaWanted, type Plan, type Post, type Source } from './types.ts';

export const LEAD_MINUTES = 24 * 60;

export interface PlanInput { topic: string; sources: Source[]; accounts: string[]; at: string; tone?: string; leadMinutes?: number; late?: string; media?: MediaWanted; owner?: string; scope?: string }

/** A path inside the repository, written with forward slashes. */
export function inside(path: string, what: string): string {
  const p = normalize(path.trim()).replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p === '.' || isAbsolute(p) || p.startsWith('..')) throw new Error(`${what} '${path}' must be a file inside this repository`);
  return p;
}

export function planFrom(root: string, i: PlanInput, now: number): Omit<Plan, 'id'> {
  const topic = i.topic.trim();
  if (!topic || topic.length > 300) throw new Error('say what the posts are about, in 1 to 300 characters');
  const accounts = [...new Set(i.accounts.map((a) => a.trim()))];
  if (!accounts.length) throw new Error('name at least one account: --to x:<name>, linkedin:<name>, ...');
  for (const a of accounts) if (!ACCOUNT.test(a)) throw new Error(`'${a}' is not an account: write <platform>:<name>, such as linkedin:mycompany`);
  const cadence = parseCadence(i.at);
  if (cadence.kind === 'interval') throw new Error(`'${i.at}': a plan posts at most daily; use daily, weekdays, weekly, monthly or once`);
  if (cadence.kind === 'once' && cadence.at <= now) throw new Error(`'${i.at}' has passed`);
  const leadMinutes = i.leadMinutes ?? LEAD_MINUTES;
  if (!Number.isInteger(leadMinutes) || leadMinutes < 30 || leadMinutes > 14 * 24 * 60) throw new Error('the lead time is 30 minutes to 14 days');
  if (i.late !== undefined && i.late !== 'next' && i.late !== 'skip') throw new Error('--late is next (moves to the next slot) or skip');
  if (i.scope !== undefined && i.scope !== 'company' && !/^department:\S.{0,60}$/.test(i.scope)) throw new Error('--scope is company or department:<name>');
  if (hasRegistry(root)) verified(root, i.owner);
  const sources = i.sources.length ? i.sources : [{ kind: 'search', query: topic } satisfies Source];
  for (const s of sources) if (s.kind === 'document') s.path = inside(s.path, 'the document');
  const media = i.media && {
    ...i.media,
    ...(i.media.assets ? { assets: i.media.assets.map((a) => inside(a, 'the asset')) } : {}),
    ...(i.media.clips ? { clips: i.media.clips.map((c) => ({ ...c, file: inside(c.file, 'the video') })) } : {}),
  };
  return {
    topic, sources, accounts: accounts as AccountId[], at: i.at.trim().toLowerCase(), leadMinutes, late: i.late === 'skip' ? 'skip' : 'next', createdAt: now,
    ...(i.tone?.trim() ? { tone: i.tone.trim().slice(0, 200) } : {}), ...(media && Object.keys(media).length ? { media } : {}),
    ...(i.owner ? { owner: i.owner } : {}), ...(i.scope && i.scope !== 'company' ? { scope: i.scope } : {}),
  };
}

/** The first slot after `from`, or undefined when a one-time plan has had its slot. */
export function slotAfter(plan: Pick<Plan, 'at'>, from: number): number | undefined {
  const c = parseCadence(plan.at);
  if (c.kind === 'once') return c.at > from ? c.at : undefined;
  return nextSlot(c, new Date(from)).getTime();
}

/** The next slot of a plan that still waits for a post, for listings; undefined when it has none left. */
export const upcoming = (plan: Plan, now: number): number | undefined => slotAfter(plan, Math.max(now, plan.lastSlot ?? 0));

/** Makes a draft job for every slot whose lead time has begun. A slot that has passed gets none: the computer was off. */
export function createDue(store: SocialStore, now: number): Post[] {
  const made: Post[] = [];
  for (const plan of store.plans()) {
    if (plan.paused) continue;
    for (let from = Math.max(now, plan.lastSlot ?? 0), n = 0; n < 14; n++) {
      const slot = slotAfter(plan, from);
      if (slot === undefined || slot - plan.leadMinutes * 60_000 > now) break;
      const post = store.addPost(plan, slot, now);
      if (post) made.push(post);
      from = slot;
    }
  }
  return made;
}
