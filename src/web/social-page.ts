/**
 * The web app's side of company posts: the Posts page (issue 392) and the accounts on the Connections page (issue 388). Each read and change is
 * the function the `social` command calls, so the page allows and refuses exactly what the terminal does.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { hasRegistry } from '../core/company/people.ts';
import { proveActor } from '../core/company/signin-rule.ts';
import { ghApi, type GitHubApi } from '../core/roles/github.ts';
import { appFor, appHelp, beginConnect, disconnect, finishConnect, setApp } from '../core/social/accounts.ts';
import { ACTION, approvePost, askForChange, editPost, rejectPost, type AnswerInput } from '../core/social/approval.ts';
import { authorityFor } from '../core/company/decisions.ts';
import { accountState } from '../core/social/cli.ts';
import { typeOf } from '../core/social/media.ts';
import { planFrom, slotAfter } from '../core/social/plans.ts';
import { removePost, retryPost } from '../core/social/publisher.ts';
import { visibilityNotes } from '../core/social/visibility.ts';
import { waitForReturn } from '../core/social/loopback.ts';
import { socialDir, SocialStore } from '../core/social/store.ts';
import { syncJob, type Deps } from '../core/social/tick.ts';
import { latest, PLATFORMS, type Plan, type Post } from '../core/social/types.ts';
import type { WebAction } from './server.ts';

const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} is required`); return v.trim(); };

const DAY = 86_400_000;
/** The dates a plan has ahead that no post was made for yet, as far as the calendar shows. */
function ahead(p: Plan, now: number): number[] {
  const out: number[] = [];
  for (let t = p.paused ? undefined : slotAfter(p, Math.max(now, p.lastSlot ?? 0)); t !== undefined && t < now + 42 * DAY && out.length < 60; t = slotAfter(p, t)) out.push(t);
  return out;
}
/** A post as the page shows it: the version that is approved or waits, with an address for each file. */
function shown(root: string, p: Post): object {
  const v = latest(p);
  return {
    id: p.id, plan: p.plan, topic: p.topic, state: p.state, slot: p.slot, accounts: p.accounts, problems: p.problems ?? [], notes: visibilityNotes(root, p),
    ...(v ? { version: v.n, hash: v.hash, by: v.by, used: v.used.map((u) => u.ref) } : {}),
    variants: (v?.variants ?? []).map((x) => ({ account: x.account, ...(x.title ? { title: x.title } : {}), text: x.text, media: x.media.map((m) => ({ url: `/api/media/${m.file}`, type: m.type, alt: m.alt, made: m.origin === 'generated', ...(m.width && m.height ? { width: m.width, height: m.height } : {}) })) })),
    approvals: p.approvals.map((a) => ({ by: a.by, at: a.at, via: a.via })),
    results: p.results.map((r) => ({ account: r.account, state: r.state, at: r.at, ...(r.url ? { url: r.url } : {}), ...(r.reason ? { reason: r.reason } : {}), ...(r.visibility ? { visibility: r.visibility } : {}), ...(r.metrics ? { metrics: r.metrics } : {}) })),
    history: p.history,
  };
}

export function socialPageApi(o: { root: string; api?: GitHubApi; /** A company server: who is signed in, and its address. */ me?: string; origin?: string } & Partial<Omit<Deps, 'root' | 'store'>>): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction>; files: { media: (name: string) => { file: string; type: string } | undefined } } {
  const { root, api, me, ...rest } = o;
  /** The store is opened for each request: another process, the schedule's, uses it too. */
  const withStore = async <T>(run: (d: Deps) => Promise<T> | T): Promise<T> => { const store = new SocialStore(root, rest.home); try { return await run({ now: Date.now, ...rest, root, store }); } finally { store.close(); } };
  const who = (b: Record<string, unknown>): { id: string } | undefined => {
    if (me) return { id: me };
    const id = typeof b.by === 'string' && b.by.trim() ? proveActor(root, b.by.trim(), api ?? ghApi) : undefined;
    return id ? { id } : undefined;
  };
  /** The sign-in that is open in the person's browser now, and what came of the last one. */
  let going: { account: string; url: string; returns: boolean; error?: string } | undefined;
  /** An answer to the version the person has on the screen: one that changed meanwhile is refused. */
  const answer = (b: Record<string, unknown>): AnswerInput => { const w = who(b); return { via: 'web', hash: text(b.hash, 'the version you saw'), ...(w ? { who: w } : {}) }; };
  const company = (): object => (hasRegistry(root) ? { asksWho: me === undefined, approvers: authorityFor(root, ACTION) ?? [] } : { asksWho: false });
  return {
    // Only what a post holds is shown: the name is a file of the media folder and nothing else.
    files: { media: (name) => {
      if (!/^[\w-]+\.[a-z0-9]{2,5}$/.test(name)) return undefined;
      const file = join(socialDir(root, rest.home), 'media', name);
      return existsSync(file) ? { file, type: typeOf(file) } : undefined;
    } },
    endpoints: {
      'social-posts': () => withStore((d) => ({
        now: d.now(), paused: d.store.paused, ...company(), connected: d.store.accounts().map((a) => a.id),
        plans: d.store.plans().map((p) => ({ id: p.id, topic: p.topic, accounts: p.accounts, at: p.at, paused: p.paused === true, late: p.late, ...(p.owner ? { owner: p.owner } : {}), ahead: ahead(p, d.now()) })),
        posts: d.store.posts().map((p) => shown(root, p)),
      })),
      'social-post': (q) => withStore((d) => ({ ...company(), post: shown(root, d.store.post(q.get('id') ?? '')) })),
      'social-accounts': () => withStore((d) => ({
        accounts: d.store.accounts().map((a) => ({ id: a.id, label: a.label, state: accountState(a), ended: a.ended !== undefined, plans: d.store.plans().filter((p) => p.accounts.includes(a.id)).length })),
        platforms: PLATFORMS.map((p) => { const h = appHelp(d, p); try { appFor(d, p); return { platform: p, ready: true, ...h }; } catch (e) { return { platform: p, ready: false, missing: (e as Error).message, ...h }; } }),
        asksWho: hasRegistry(root) && me === undefined, ...(going ? { going } : {}),
      })),
    },
    actions: {
      'social-approve': { confirm: true, run: (b) => withStore((d) => { const p = approvePost(d, text(b.id, 'the post'), answer(b)); return { said: p.state === 'approved' ? `${p.id} is approved` : `${p.id} waits for a second person` }; }) },
      'social-change': { run: (b) => withStore((d) => { const p = askForChange(d, text(b.id, 'the post'), text(b.words, 'what to change'), answer(b)); return { said: `${p.id} is written again within 15 minutes` }; }) },
      'social-reject': { run: (b) => withStore((d) => { const p = rejectPost(d, text(b.id, 'the post'), text(b.words, 'why'), answer(b)); return { said: `${p.id} is rejected` }; }) },
      'social-edit': { run: (b) => withStore(async (d) => { const w = who(b); const p = await editPost(d, text(b.id, 'the post'), w?.id ?? 'the person at this computer', text(b.account, 'the account'), { text: text(b.text, 'the text'), ...(typeof b.title === 'string' && b.title.trim() ? { title: b.title.trim() } : {}) }); return { said: p.state === 'waiting' ? `${p.id} waits for an approval of your words` : `${p.id} did not pass its checks` }; }) },
      'social-retry': { run: (b) => withStore((d) => { const p = retryPost(d, text(b.id, 'the post')); return { said: `${p.id} is sent again within 15 minutes` }; }) },
      'social-remove': { confirm: true, run: (b) => withStore(async (d) => { const w = who(b); return { said: `Taken down on ${(await removePost(d, text(b.id, 'the post'), { ...(typeof b.account === 'string' ? { account: b.account } : {}), ...(w ? { who: w } : {}) })).join(', ')}` }; }) },
      'social-pause': { run: (b) => withStore((d) => { if (typeof b.on !== 'boolean') throw new Error('on is true or false'); d.store.paused = b.on; return { said: b.on ? 'Nothing is published until you resume' : 'Approved posts go out at their time again' }; }) },
      'social-plan-add': { run: (b) => withStore((d) => {
        const list = (v: unknown): string[] => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : []);
        const w = who(b);
        const plan = d.store.addPlan(planFrom(root, {
          topic: text(b.topic, 'what the posts are about'), accounts: list(b.accounts), at: text(b.at, 'when'),
          sources: list(b.documents).map((path) => ({ kind: 'document', path })),
          ...(typeof b.tone === 'string' && b.tone.trim() ? { tone: b.tone.trim() } : {}), ...(w ? { owner: w.id } : {}),
          media: { ...(b.brand === true ? { brand: true } : {}), ...(b.generate === true ? { generate: true } : {}) },
        }, d.now()));
        const scheduled = syncJob(root, d.store, d.now());
        return { said: `${plan.id} is planned${scheduled ? '. The schedule now looks for posts every 15 minutes' : ''}` };
      }) },
      'social-plan-pause': { run: (b) => withStore((d) => { if (typeof b.on !== 'boolean') throw new Error('on is true or false'); const p = d.store.changePlan(text(b.id, 'the plan'), ({ paused: _, ...x }) => ({ ...x, ...(b.on ? { paused: true } : {}) })); return { said: `${p.id} is ${b.on ? 'paused' : 'on again'}` }; }) },
      'social-plan-remove': { confirm: true, run: (b) => withStore((d) => { const id = text(b.id, 'the plan'); d.store.removePlan(id); syncJob(root, d.store, d.now()); return { said: `${id} is removed; its posts stay` }; }) },
      'social-app': { run: (b) => withStore((d) => {
        const p = PLATFORMS.find((x) => x === b.platform);
        if (!p) throw new Error(`platform is one of ${PLATFORMS.join(', ')}`);
        setApp(d, p, { clientId: text(b.clientId, 'the client ID'), ...(typeof b.clientSecret === 'string' ? { secret: b.clientSecret } : {}) }, who(b));
        return { said: `The ${p} app is kept` };
      }) },
      'social-connect': { run: (b) => withStore((d) => {
        const account = text(b.account, 'the account');
        const s = beginConnect(d, account, { ...(typeof b.page === 'string' && b.page.trim() ? { page: b.page.trim() } : {}), ...(who(b) ? { who: who(b)! } : {}) });
        const mine = { account, url: s.url, returns: s.returns || s.redirect.startsWith(`${o.origin}/`) };
        going = mine;
        if (s.returns) waitForReturn(s.redirect, (address) => withStore((x) => finishConnect(x, address)), { said: (a) => `${a.id} is connected to ${a.label}.` })
          .then(() => { if (going === mine) going = undefined; }, (e: Error) => { if (going === mine) going = { ...mine, error: e.message }; });
        return { url: s.url, returns: mine.returns, said: 'Sign in on the page that opens' };
      }) },
      'social-finish': { run: (b) => withStore(async (d) => { const a = await finishConnect(d, text(b.address, 'the address'), me); going = undefined; return { said: `${a.id} is connected to ${a.label}` }; }) },
      'social-disconnect': { confirm: true, run: (b) => withStore(async (d) => {
        const id = text(b.account, 'the account'), r = await disconnect(d, id, who(b));
        return { said: r.revoked ? `${id} is disconnected` : `${id} is forgotten here; also remove the app in your settings there` };
      }) },
    },
  };
}
