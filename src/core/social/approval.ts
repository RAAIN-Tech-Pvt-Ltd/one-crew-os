/**
 * Approving a post. It is asked for as one review item in the Inbox; every surface that answers the Inbox (terminal, web,
 * phone, chat) ends here. An approval belongs to the exact words and media, by their hash: any change needs a new one.
 * Only a person with the company's `external-communication` authority for the plan's scope may answer, and what they did is
 * kept in a trail where each entry carries the hash of the one before it.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { authorityFor } from '../company/decisions.ts';
import { AUDITOR, hasRegistry, verified } from '../company/people.ts';
import { appendAudit } from '../hub/audit.ts';
import { RoleStore, type Item } from '../roles/store.ts';
import { check, type Probe } from './checks.ts';
import { hashOf } from './hash.ts';
import { hasGenerated, mediaProblems } from './media.ts';
import { slotAfter } from './plans.ts';
import { socialSettings } from './settings.ts';
import { unreleasedNames } from './sources.ts';
import type { SocialStore } from './store.ts';
import { visibilityNotes } from './visibility.ts';
import { latest, type Approval, type Plan, type Post, type Used, type Variant, type Version } from './types.ts';

export const ACTION = 'external-communication';
/** The role whose Inbox items posts are: the one that owns what the company says in public. */
export const POST_ROLE = 'marketing';

export interface Who { id: string; authority?: string }
export interface Desk { root: string; store: SocialStore; home?: string; now: () => number; probe?: Probe }

const clock = (t: number): string => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const planFor = (store: SocialStore, post: Post): Plan | undefined => store.plans().find((p) => p.id === post.plan);
export const rulesOf = (root: string) => ({ banned: socialSettings(root).banned, unreleased: unreleasedNames(root) });

/** The post's version after this one, with its hash. */
export const nextVersion = (p: Post, by: string, now: number, variants: Variant[], used: Used[]): Version => ({ n: (latest(p)?.n ?? 0) + 1, at: now, by, variants, used, hash: hashOf(variants) });

/** A post as the approver reads it: everything that would be published, account by account. */
export function preview(root: string, post: Post): string[] {
  const v = latest(post);
  if (!v) return [];
  return [
    `would publish at ${clock(post.slot)} to ${v.variants.map((x) => x.account).join(', ')}: ${post.topic}`,
    ...visibilityNotes(root, post).map((n) => `Note: ${n}`),
    ...v.variants.flatMap((x) => ['', x.account, ...(x.title ? [x.title] : []), x.text, ...x.media.map((m) => `[${m.type}${m.origin === 'generated' ? ', made by a generator' : ''}: ${m.alt}]`)]),
    '', `Version ${v.n}, ${v.hash.slice(0, 12)}. Written from: ${v.used.map((u) => u.ref).join(', ') || 'nothing it named'}${hasGenerated(v.variants) ? '. It holds made media' : ''}`,
  ];
}

// ---- the Inbox item ----------------------------------------------------------------------------------------------

/** Puts the post in the Inbox, or brings its item up to date after a new version. */
export function askForApproval(d: Desk, id: string): Item {
  const post = d.store.post(id);
  const item = new RoleStore(d.root, d.home).putReview('post', id, { role: POST_ROLE, title: `Post for approval: ${post.topic}`, text: [`For ${clock(post.slot)}, to ${post.accounts.join(', ')}.`] }, d.now());
  if (post.item !== item.id) d.store.changePost(id, (p) => ({ ...p, item: item.id }), d.now());
  return item;
}
function closeItem(d: Desk, post: Post, status: 'done' | 'rejected' | 'read', result: string, who?: Who, reason?: string): void {
  if (post.item) new RoleStore(d.root, d.home).settleReview(post.item, { status, result, ...(who ? { by: who.id, ...(who.authority ? { authority: who.authority } : {}) } : {}), ...(reason ? { reason } : {}) }, d.now());
}

export const note = (d: Desk, who: string, what: string, post: Post, outcome: 'ok' | 'refused', detail: string): void => { appendAudit(d.store.trail, { who, what, scope: `${post.id} v${latest(post)?.n ?? 0}`, outcome, detail }, d.now()); };

// ---- who may answer ----------------------------------------------------------------------------------------------

/**
 * The person as the registry knows them, or a refusal. Without a registry there is one person at this computer, and the
 * profile they state, if any, is still held to the company's list.
 */
export function mayAnswer(root: string, plan: Plan | undefined, who: Who | undefined): Who {
  const needs = authorityFor(root, ACTION) ?? [];
  const refuse = (why: string): never => { throw new Error(`refused: posts are approved by ${needs.join(' or ')}; ${why}`); };
  if (!hasRegistry(root)) {
    if (who?.authority && !needs.includes(who.authority)) refuse(`${who.id} is ${who.authority}`);
    return who ?? { id: 'the person at this computer' };
  }
  if (!who?.id) return refuse('say who you are (--by <your id>)');
  const person = verified(root, who.id)!;
  if (person.employee.status !== 'active') return refuse(`${person.employee.id} is being offboarded`);
  if (person.authority === AUDITOR || !needs.includes(person.authority)) return refuse(`${person.employee.id} is ${person.authority}`);
  const department = plan?.scope?.startsWith('department:') ? plan.scope.slice('department:'.length) : undefined;
  if (department && person.authority !== 'company_owner' && person.department.toLowerCase() !== department.toLowerCase()) return refuse(`${person.employee.id} belongs to ${person.department}, and this post is for ${department}`);
  return { id: person.employee.id, authority: person.authority };
}

/** The approvals that count for a post as it is now: for its latest version, from people who may not be the plan's owner when two are needed. */
function counted(root: string, plan: Plan | undefined, post: Post): Approval[] {
  const two = socialSettings(root).approvers === 2;
  const hash = latest(post)?.hash;
  const by = new Map(post.approvals.filter((a) => a.hash === hash && !(two && a.by === plan?.owner)).map((a) => [a.by, a]));
  return [...by.values()];
}

// ---- the answers ---------------------------------------------------------------------------------------------------

export interface AnswerInput { who?: Who; /** Where the answer was given: terminal, web, phone, slack. */ via: string; /** The version the person saw; another one is refused. */ hash?: string }

/** One person's yes to the version they saw. With two approvers the post waits for the second. */
export function approvePost(d: Desk, id: string, a: AnswerInput): Post {
  const post = d.store.post(id);
  const plan = planFor(d.store, post);
  const two = socialSettings(d.root).approvers === 2;
  const v = latest(post);
  let who: Who;
  try {
    if (two && !hasRegistry(d.root)) throw new Error('refused: two approvers are required, and without an employee registry they cannot be told apart (onecrew company people add)');
    who = mayAnswer(d.root, plan, a.who);
    if (post.state !== 'waiting' || !v) throw new Error(`refused: ${id} is ${post.state}, so there is nothing to approve`);
    if (a.hash && !v.hash.startsWith(a.hash)) throw new Error(`refused: ${id} changed since you saw it; read version ${v.n} first`);
    if (two && who.id === plan?.owner) throw new Error(`refused: two people approve a post here, and ${who.id} owns its plan`);
    if (post.approvals.some((x) => x.by === who.id && x.hash === v.hash)) throw new Error(`refused: ${who.id} already approved this version; it waits for a second person`);
  } catch (e) { note(d, a.who?.id ?? 'unknown', 'approve', post, 'refused', (e as Error).message); throw e; }
  const approval: Approval = { by: who.id, ...(who.authority ? { authority: who.authority } : {}), at: d.now(), hash: v.hash, via: a.via };
  const next = d.store.changePost(id, (p) => {
    if (latest(p)?.hash !== v.hash || p.state !== 'waiting') throw new Error(`refused: ${id} changed since you saw it`);
    const more: Post = { ...p, approvals: [...p.approvals, approval] };
    if (counted(d.root, plan, more).length < (two ? 2 : 1)) return { ...more, state: 'waiting' };
    // A new version may be sent again where the one before it did not arrive.
    return { ...more, state: 'approved', ...(p.results.length ? { slot: Math.max(p.slot, d.now()) } : {}), results: p.results.filter((r) => r.state !== 'failed' && r.state !== 'held') };
  }, d.now(), `approved by ${who.id} from ${a.via}`);
  note(d, who.id, 'approve', post, 'ok', v.hash);
  if (next.state === 'approved') closeItem(d, next, 'done', `goes out ${clock(next.slot)}`, who);
  return next;
}

/** No to a post: it is not published, and its slot stays empty. */
export function rejectPost(d: Desk, id: string, reason: string, a: AnswerInput): Post {
  if (!reason.trim()) throw new Error('say why: the plan\'s owner reads it');
  const post = d.store.post(id);
  const who = mayAnswer(d.root, planFor(d.store, post), a.who);
  if (!['drafting', 'blocked', 'waiting', 'approved'].includes(post.state)) throw new Error(`refused: ${id} is ${post.state}`);
  const next = d.store.changePost(id, (p) => ({ ...p, state: 'rejected', approvals: [] }), d.now(), `rejected by ${who.id}: ${reason.trim()}`);
  note(d, who.id, 'reject', post, 'ok', reason.trim());
  closeItem(d, next, 'rejected', 'not published', who, reason.trim());
  return next;
}

/** Asks for another version: the next tick writes it with the person's words, and it needs a new approval. */
export function askForChange(d: Desk, id: string, words: string, a: AnswerInput): Post {
  if (!words.trim()) throw new Error('say what to change');
  const post = d.store.post(id);
  const who = mayAnswer(d.root, planFor(d.store, post), a.who);
  if (!['blocked', 'waiting', 'approved'].includes(post.state)) throw new Error(`refused: ${id} is ${post.state}`);
  const next = d.store.changePost(id, (p) => ({ ...p, state: 'drafting', approvals: [], problems: [words.trim()] }), d.now(), `${who.id} asked to change: ${words.trim()}`);
  note(d, who.id, 'change', post, 'ok', words.trim());
  closeItem(d, next, 'read', 'being written again', who, words.trim());
  return next;
}

/** A person's own wording for one account. It is checked like any other and needs an approval, also after an earlier one. */
export async function editPost(d: Desk, id: string, by: string, account: string, change: { text?: string; title?: string }): Promise<Post> {
  const post = d.store.post(id);
  const v = latest(post);
  if (!v || !['blocked', 'waiting', 'approved'].includes(post.state)) throw new Error(`${id} is ${post.state}, so it cannot be edited`);
  if (!v.variants.some((x) => x.account === account)) throw new Error(`${id} does not go to ${account}: ${post.accounts.join(', ')}`);
  const variants = v.variants.map((x) => (x.account === account ? { ...x, ...(change.text !== undefined ? { text: change.text.trim() } : {}), ...(change.title !== undefined ? { title: change.title.trim() } : {}) } : x));
  const problems = [...await check(variants, rulesOf(d.root), d.probe ? { probe: d.probe } : {}), ...mediaProblems(variants)];
  const next = d.store.changePost(id, ({ problems: _, ...p }) => {
    if (latest(p)?.hash !== v.hash) throw new Error(`${id} changed meanwhile; read it again`);
    return { ...p, state: problems.length ? 'blocked' : 'waiting', approvals: [], ...(problems.length ? { problems } : {}), versions: [...p.versions, nextVersion(p, by, d.now(), variants, v.used)] };
  }, d.now(), `edited by ${by}`);
  note(d, by, 'edit', next, 'ok', latest(next)!.hash);
  if (next.state === 'waiting') askForApproval(d, id);
  return next;
}

// ---- the slot ------------------------------------------------------------------------------------------------------

/** Posts whose slot came without an approval: each moves to the plan's next free slot, or is skipped, as the plan says. */
export function settleLate(d: Desk): { moved: string[]; skipped: string[] } {
  const out = { moved: [] as string[], skipped: [] as string[] };
  for (const post of d.store.posts()) {
    // One that was sent already, and did not arrive everywhere, is not late: a person decides about it.
    if (!['drafting', 'blocked', 'waiting'].includes(post.state) || post.slot > d.now() || post.results.length) continue;
    const plan = planFor(d.store, post);
    const slot = plan?.late === 'next' && !plan.paused ? slotAfter(plan, Math.max(d.now(), plan.lastSlot ?? 0)) : undefined;
    if (slot === undefined) {
      const next = d.store.changePost(post.id, (p) => ({ ...p, state: 'skipped' }), d.now(), 'skipped: not approved by its time');
      closeItem(d, next, 'read', 'skipped: not approved by its time');
      out.skipped.push(post.id);
      continue;
    }
    d.store.changePlan(plan!.id, (p) => ({ ...p, lastSlot: slot }));
    d.store.changePost(post.id, (p) => ({ ...p, slot }), d.now(), `moved to ${clock(slot)}: not approved by its time`);
    if (post.state === 'waiting') askForApproval(d, post.id);
    out.moved.push(post.id);
  }
  return out;
}

// ---- what a publisher asks ----------------------------------------------------------------------------------------

/**
 * The version that may be published now, or a refusal. The publisher calls this right before it sends anything, so a post
 * that was changed in any way, by any route, never goes out on an old approval: the words are hashed again, and so is
 * every media file on disk.
 */
export function publishable(d: Desk, id: string): Version {
  const post = d.store.post(id);
  const v = latest(post);
  const no = (why: string): never => { note(d, 'publisher', 'publish', post, 'refused', why); throw new Error(`refused: ${id} is not published: ${why}`); };
  if (!v || !['approved', 'published'].includes(post.state)) return no(`it is ${post.state}, not approved`);
  if (hashOf(v.variants) !== v.hash) return no('its words differ from the approved ones');
  const enough = socialSettings(d.root).approvers;
  if (counted(d.root, planFor(d.store, post), post).length < enough) return no(`this version has fewer than ${enough} approval${enough === 1 ? '' : 's'}`);
  for (const m of v.variants.flatMap((x) => x.media)) {
    const file = join(d.store.mediaDir, m.file);
    if (!existsSync(file) || createHash('sha256').update(readFileSync(file)).digest('hex') !== m.sha256) return no(`${m.from} differs from the approved file`);
  }
  return v;
}
