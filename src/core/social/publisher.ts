/**
 * Publishing (issue 389): what must be true whatever the platform. Only the approved version goes out, once, at its time,
 * within the company's own limits, and the record says where. What a platform needs of its own is in its adapter.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addNote, RoleStore } from '../roles/store.ts';
import { inQuiet, quietEnds } from '../schedule/quiet.ts';
import { closeOnHub, hostOnHub, hubAddress } from '../hub/client.ts';
import type { Http } from '../hub/signin.ts';
import { dataHome } from '../paths.ts';
import { secretStore } from '../storage/vault.ts';
import { accessToken, type AccountDesk } from './accounts.ts';
import { mayAnswer, note, planFor, POST_ROLE, publishable, type Who } from './approval.ts';
import { linkedin } from './linkedin.ts';
import { facebook, instagram } from './meta.ts';
import { Hold, type Job, type Published, type Publisher, type Signed } from './platform.ts';
import { mediaProblems } from './media.ts';
import { PlatformError } from './oauth.ts';
import { slotAfter } from './plans.ts';
import { DAILY, socialSettings } from './settings.ts';
import { latest, NeedsPerson, platformOf, type Account, type AccountId, type Platform, type Post, type Result, type Variant } from './types.ts';
import { tiktok, youtube } from './video.ts';
import { xcom } from './x.ts';

export const PUBLISHERS: Record<Platform, Publisher> = { linkedin, x: xcom, facebook, instagram, youtube, tiktok };

export interface PublishDesk extends AccountDesk { hub?: Http; sleep?: (ms: number) => Promise<void> }

const MINUTE = 60_000, DAY = 86_400_000;
/** How long after a failure it is tried again; after the last one a person is told. */
const BACKOFF = [5, 15, 60, 240].map((m) => m * MINUTE);
const settled = (r: Result | undefined): boolean => r !== undefined && (r.state === 'published' || r.state === 'removed' || (r.state === 'failed' && r.retryAt === undefined));
const midnight = (t: number): number => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(); };
/** A network that broke, a platform that is down: the request may or may not have arrived. */
const unclear = (e: unknown): boolean => !(e instanceof Hold) && !(e instanceof NeedsPerson) && (!(e instanceof PlatformError) || e.status >= 500 || e.status === 408);
export const signed = (d: PublishDesk, account: Account, token: string): Signed => ({ account, token, fetch: d.fetch ?? fetch, now: d.now, sleep: d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))) });

/** Public addresses for this post's pictures, through the company hub, and how to close them all. */
function pictures(d: PublishDesk): { host: Job['host']; close: () => Promise<void> } {
  const home = d.home ?? dataHome(), url = hubAddress(home), opened: string[] = [];
  const hub = url ? { url, home, secrets: d.secrets ?? secretStore(home, d.env), ...(d.hub ? { http: d.hub } : {}) } : undefined;
  return {
    host: async (m) => {
      if (!hub) throw new NeedsPerson('this platform fetches pictures from a public address, which the company hub gives: onecrew hub address https://<your hub>');
      // A hub that is away or signed out is put right by a person, and the post waits for it.
      const url = await hostOnHub(hub, readFileSync(join(d.store.mediaDir, m.file))).catch((e: Error) => { throw new NeedsPerson(`the hub gave no address for the picture: ${e.message}`); });
      opened.push(url);
      return url;
    },
    // One that cannot be closed now closes by itself within the hour.
    close: async () => { for (const url of opened) await closeOnHub(hub!, url).catch(() => undefined); },
  };
}

/** How many posts went to an account today, on this computer's clock. */
const sentToday = (d: PublishDesk, account: AccountId): number => d.store.posts().flatMap((p) => p.results).filter((r) => r.account === account && r.state === 'published' && midnight(r.at) === midnight(d.now())).length;

/** Publishes one variant, or keeps why it did not. `sending` is written before the request, so a crash shows as "maybe sent". */
async function toAccount(d: PublishDesk, id: string, v: Variant): Promise<void> {
  const before = d.store.post(id).results.find((r) => r.account === v.account);
  if (settled(before) || (before?.retryAt ?? 0) > d.now()) return;
  const attempts = before?.attempts ?? 0;
  const keep = (r: Omit<Result, 'account' | 'at' | 'attempts'> & { attempts?: number; at?: number }, what?: string): void => {
    d.store.changePost(id, (p) => ({ ...p, results: [...p.results.filter((x) => x.account !== v.account), { account: v.account, at: d.now(), attempts, ...r }] }), d.now(), what);
  };
  const done = (p: Published): void => {
    keep({ state: 'published', ...p }, `published on ${v.account}${p.url ? `: ${p.url}` : ''}${p.visibility ? `, seen by ${p.visibility} only` : ''}`);
    note(d, 'publisher', 'publish', d.store.post(id), 'ok', `${v.account} ${p.id}`);
  };
  const hold = (why: string, until: number): void => keep({ state: 'held', reason: why, retryAt: until, ...(before?.refs ? { refs: before.refs } : {}), ...(before?.state === 'sending' ? { state: 'sending' as const, at: before.at } : {}) }, before?.reason === why ? undefined : `waiting for ${v.account}: ${why}`);
  /** `retry` is false for a refusal that would only be repeated; `sending` keeps that an earlier request may have arrived. */
  const fail = (e: Error, retry: boolean, sending = false): void => {
    const again = retry && attempts < BACKOFF.length ? d.now() + BACKOFF[attempts]! : undefined;
    keep({ state: sending && again ? 'sending' : 'failed', attempts: attempts + 1, reason: e.message.slice(0, 300), ...(again ? { retryAt: again, ...(before?.refs ? { refs: before.refs } : {}) } : {}), ...(sending && again ? { at: before?.state === 'sending' ? before.at : d.now() } : {}) }, `${v.account}: ${e.message.slice(0, 200)}${again ? '' : '; it is not tried again'}`);
  };

  const adapter = PUBLISHERS[platformOf(v.account)];
  let job: Job;
  const shown = pictures(d);
  const remember = (refs: string[]): void => { d.store.changePost(id, (p) => ({ ...p, results: p.results.map((r) => (r.account === v.account ? { ...r, refs } : r)) }), d.now()); };
  try {
    job = { ...signed(d, d.store.account(v.account), await accessToken(d, v.account)), topic: d.store.post(id).topic, file: (m) => join(d.store.mediaDir, m.file), variant: v, app: socialSettings(d.root).apps?.[platformOf(v.account)], remember, host: shown.host, ...(before?.refs ? { refs: before.refs } : {}) };
    // An earlier request whose answer never came: look before anything is sent again.
    if (before?.state === 'sending') { const there = await adapter.find(job, before.at); if (there) { done(there); return; } }
    const cap = socialSettings(d.root).daily[platformOf(v.account)] ?? DAILY[platformOf(v.account)];
    if (sentToday(d, v.account) >= cap) throw new Hold(`${cap} posts went there today, the most your settings allow`, midnight(d.now()));
    await adapter.room?.(job);
  } catch (e) {
    if (e instanceof Hold) hold(e.message, e.until);
    // Signed out or not connected: it waits for a person, who was told in the Inbox, and goes out once they signed in.
    else if (e instanceof NeedsPerson) hold(e.message, d.now() + 15 * MINUTE);
    else fail(e as Error, true, before?.state === 'sending');
    return;
  }

  let media: string[];
  try { media = await adapter.uploadMedia(job); } catch (e) {
    if (e instanceof Hold) hold(e.message, e.until);
    else if (e instanceof NeedsPerson) hold(e.message, d.now() + 15 * MINUTE);
    else fail(e as Error, unclear(e) || (e as PlatformError).status === 429, before?.state === 'sending');
    return;
  } finally { await shown.close(); }
  // Read again at the last moment: nothing that changed while the media went up is published on the old approval.
  publishable(d, id);
  keep({ state: 'sending', attempts: attempts + 1, ...(media.length ? { refs: media } : {}) });
  job = { ...job, ...(media.length ? { refs: media } : {}) };
  const since = d.now();
  try { done(await adapter.publish(job, media)); } catch (e) {
    const refs = d.store.post(id).results.find((r) => r.account === v.account)?.refs;
    const kept = refs ? { refs } : {};
    // The platform has it and is still working on it, so the next look asks what came of it.
    if (e instanceof Hold) { keep({ state: 'sending', attempts: attempts + 1, at: since, reason: e.message, retryAt: e.until, ...kept }, `waiting for ${v.account}: ${e.message}`); return; }
    if (e instanceof PlatformError && e.status === 429) { keep({ state: 'held', reason: e.message.slice(0, 300), retryAt: d.now() + Math.max(15 * MINUTE, (e.retryAfter ?? 0) * 1000), ...kept }, `waiting for ${v.account}: ${e.message.slice(0, 200)}`); return; }
    if (!unclear(e)) { fail(e as Error, false); return; }
    // It may be out already. Often it shows at once; if not, the next look decides, and only then is it sent again.
    const there = await adapter.find({ ...job, ...kept }, since).catch(() => undefined);
    if (there) { done(there); return; }
    const why = (e as Error).message.slice(0, 200);
    if (attempts < BACKOFF.length) keep({ state: 'sending', attempts: attempts + 1, at: since, reason: why, retryAt: d.now() + BACKOFF[attempts]!, ...kept }, `${v.account}: no clear answer (${why})`);
    else keep({ state: 'failed', attempts: attempts + 1, reason: `no answer came, so look at the account before sending it again: ${why}` }, `${v.account}: no clear answer (${why}); it is not tried again`);
  }
}

/** Puts a post's end on record once nothing is left to try, and tells the Inbox about an account it did not reach. */
function settle(d: PublishDesk, id: string): 'published' | 'blocked' | undefined {
  const post = d.store.post(id), v = latest(post)!;
  if (!v.variants.every((x) => settled(post.results.find((r) => r.account === x.account)))) return undefined;
  const failed = post.results.filter((r) => r.state === 'failed');
  const state = failed.length === v.variants.length ? 'blocked' : 'published';
  d.store.changePost(id, (p) => ({ ...p, state, ...(state === 'blocked' ? { problems: failed.map((r) => `${r.account}: ${r.reason}`) } : {}) }), d.now());
  if (failed.length) addNote(new RoleStore(d.root, d.home), POST_ROLE, `The post "${post.topic}" did not reach ${failed.map((r) => r.account).join(', ')}`, [...failed.map((r) => `${r.account}: ${r.reason}`), `Once that is fixed, send it there again with: onecrew social retry ${id}`], d.now());
  return state;
}

/** Publishes every approved post whose time has come. Each post is handled by one process at a time. */
export async function publishDue(d: PublishDesk): Promise<{ published: string[]; failed: string[]; late: string[] }> {
  const out = { published: [] as string[], failed: [] as string[], late: [] as string[] };
  const quiet = socialSettings(d.root).quiet;
  if (d.store.paused || (quiet && inQuiet(quiet, new Date(d.now())) && quietEnds(quiet, new Date(d.now())))) return out;
  for (const { id } of d.store.posts().filter((p) => p.state === 'approved' && p.slot <= d.now())) {
    if (!d.store.take(id, d.now(), 60)) continue;
    try {
      const post = d.store.post(id);
      if (post.state !== 'approved' || missed(d, post)) { if (post.state === 'approved') out.late.push(id); continue; }
      const v = publishable(d, id);
      const wrong = mediaProblems(v.variants);
      if (wrong.length) throw new Error(wrong.join('; '));
      for (const x of v.variants) await toAccount(d, id, x);
      const end = settle(d, id);
      if (end === 'published') out.published.push(id);
      if (end === 'blocked') out.failed.push(id);
    } catch (e) {
      // The approved content is not what is here any more, so nobody may send it as it is: a person looks at it.
      d.store.changePost(id, (p) => ({ ...p, state: 'blocked', problems: [(e as Error).message] }), d.now(), `not published: ${(e as Error).message}`);
      addNote(new RoleStore(d.root, d.home), POST_ROLE, `The post "${d.store.post(id).topic}" was not published`, [(e as Error).message, `Read it with: onecrew social show ${id}`], d.now());
      out.failed.push(id);
    } finally { d.store.release(id); }
  }
  return out;
}

/** An approved post this computer slept through for a day is news no more: it takes the plan's next date, or is skipped. */
function missed(d: PublishDesk, post: Post): boolean {
  if (post.results.length || d.now() - post.slot <= DAY) return false;
  const plan = planFor(d.store, post);
  const slot = plan?.late === 'next' && !plan.paused ? slotAfter(plan, Math.max(d.now(), plan.lastSlot ?? 0)) : undefined;
  if (slot !== undefined) {
    d.store.changePlan(plan!.id, (p) => ({ ...p, lastSlot: slot }));
    d.store.changePost(post.id, (p) => ({ ...p, slot }), d.now(), 'moved to the next date: this computer was not running at its time');
  } else {
    d.store.changePost(post.id, (p) => ({ ...p, state: 'skipped' }), d.now(), 'skipped: this computer was not running at its time');
    addNote(new RoleStore(d.root, d.home), POST_ROLE, `The approved post "${post.topic}" was skipped`, ['Nothing was running on this computer within a day of its time.'], d.now());
  }
  return true;
}

/** Tries the accounts a post did not reach once more. What already went out stays as it is. */
export function retryPost(d: PublishDesk, id: string): Post {
  const post = d.store.post(id);
  if (!post.results.some((r) => r.state === 'failed' || r.state === 'held')) throw new Error(`${id} has nothing to send again`);
  return d.store.changePost(id, ({ problems: _, ...p }) => ({ ...p, state: 'approved', slot: Math.max(p.slot, d.now()), results: p.results.filter((r) => r.state !== 'failed' && r.state !== 'held') }), d.now(), 'asked to send it again where it did not arrive');
}

/** Takes a published post down, because a person asked. */
export async function removePost(d: PublishDesk, id: string, o: { account?: string; who?: Who }): Promise<string[]> {
  const post = d.store.post(id);
  const who = mayAnswer(d.root, planFor(d.store, post), o.who);
  const there = post.results.filter((r) => r.state === 'published' && r.id && (!o.account || r.account === o.account));
  if (!there.length) throw new Error(`${id} is not published${o.account ? ` on ${o.account}` : ''}`);
  for (const r of there) {
    const adapter = PUBLISHERS[platformOf(r.account)];
    await adapter.remove(signed(d, d.store.account(r.account), await accessToken(d, r.account)), r.id!);
    d.store.changePost(id, (p) => ({ ...p, results: p.results.map((x) => (x.account === r.account ? { ...x, state: 'removed' } : x)) }), d.now(), `${who.id} took it down on ${r.account}`);
    note(d, who.id, 'remove', post, 'ok', `${r.account} ${r.id}`);
  }
  return there.map((r) => r.account);
}
/** Whether each published post is still on its platform. */
export async function lookPost(d: PublishDesk, id: string): Promise<{ account: AccountId; is: 'there' | 'gone' }[]> {
  const post = d.store.post(id), out: { account: AccountId; is: 'there' | 'gone' }[] = [];
  for (const r of post.results.filter((x) => x.state === 'published' && x.id)) out.push({ account: r.account, is: await PUBLISHERS[platformOf(r.account)].status(signed(d, d.store.account(r.account), await accessToken(d, r.account)), r.id!) });
  return out;
}
