/**
 * What the schedule does for posts, every 15 minutes while there is a plan: it makes the posts whose lead time began and
 * writes them. A post is worked on by one tick at a time.
 */
import { join } from 'node:path';
import type { SecretStore } from '../storage/types.ts';
import { reportEnding } from './accounts.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import { dataHome } from '../paths.ts';
import { addNote, RoleStore } from '../roles/store.ts';
import { readSchedule, writeSchedule } from '../schedule/file.ts';
import type { Job } from '../schedule/schedule.ts';
import type { Probe } from './checks.ts';
import { draft, modelWriter, type Writer } from './draft.ts';
import { askForApproval, nextVersion, POST_ROLE, rulesOf, settleLate } from './approval.ts';
import { MediaBox, mediaProblems, type MediaTools } from './media.ts';
import { readMetrics } from './metrics.ts';
import { publishDue } from './publisher.ts';
import { counted } from './report.ts';
import { askApprovers, takeAnswers, type AskDesk } from './ask.ts';
import { createDue } from './plans.ts';
import { factsFor, type Fact } from './sources.ts';
import type { SocialStore } from './store.ts';
import { latest, platformOf, type Plan, type Post, type Variant, type Version } from './types.ts';

export const SOCIAL_JOB = 'social-posts';

/** Keeps the schedule's one job for posts in line with the plans: there while there is a plan, an open post or one whose counts are still read, gone after. */
export function syncJob(root: string, store: SocialStore, now: number): 'added' | 'removed' | undefined {
  const file = readSchedule(root);
  const has = file.jobs.some((j) => j.id === SOCIAL_JOB);
  const want = store.plans().length > 0 || store.posts().some((p) => ['drafting', 'waiting', 'approved'].includes(p.state) || p.results.some((r) => counted(r, now)));
  if (has === want) return undefined;
  const job: Job = { id: SOCIAL_JOB, check: 'social', at: 'every 15m' };
  writeSchedule(root, { ...file, jobs: want ? [...file.jobs, job] : file.jobs.filter((j) => j.id !== SOCIAL_JOB) });
  return want ? 'added' : 'removed';
}

export interface Deps {
  root: string;
  store: SocialStore;
  home?: string;
  now: () => number;
  /** Replaced in tests; the model set for the kind `content` otherwise. */
  writer?: (post: Post) => Writer;
  probe?: Probe;
  media?: MediaTools;
  /** The network, replaced in tests. */
  fetch?: AskDesk['fetch'];
  hub?: AskDesk['hub'];
  env?: NodeJS.ProcessEnv;
  secrets?: SecretStore;
  /** A company server's address, where the platforms come back to. */
  origin?: string;
  /** Waits while a platform prepares a file. */
  sleep?: (ms: number) => Promise<void>;
}

/** Tells the plan's owner, in the Inbox, what stopped a post. */
function tellOwner(d: Deps, plan: Plan, post: Post, title: string, lines: string[]): void {
  addNote(new RoleStore(d.root, d.home), POST_ROLE, title, [...lines, `Post ${post.id}, plan ${plan.id}${plan.owner ? `, owned by ${plan.owner}` : ''}. Read it with: onecrew social show ${post.id}`], d.now());
}

/** The words with their pictures and videos. A file that cannot be used is a problem for a person, like a failed check. */
export async function attachMedia(d: Deps, plan: Pick<Plan, 'media' | 'topic'>, variants: Variant[], alt: string): Promise<{ variants: Variant[]; problems: string[] }> {
  const box = new MediaBox(d.root, d.store.mediaDir, d.media);
  try {
    const problems: string[] = [];
    const out: Variant[] = [];
    for (const v of variants) {
      try { out.push({ ...v, media: await box.forPlatform(platformOf(v.account), plan.media, plan.topic, alt || plan.topic) }); } catch (e) { out.push(v); problems.push(`${v.account}: ${(e as Error).message}`); }
    }
    return { variants: out, problems: problems.length ? problems : mediaProblems(out) };
  } finally { box.close(); }
}

/**
 * Writes one post, or writes it again after a person asked for a change. The post then waits for its approval, or is
 * blocked with the reasons. When no model could write, it stays to be written at the next tick.
 */
export async function writePost(d: Deps, id: string): Promise<'waiting' | 'blocked' | 'later' | 'busy'> {
  const { root, store } = d;
  if (!store.take(id, d.now(), 30)) return 'busy';
  try {
    const post = store.post(id);
    const plan = store.plan(post.plan);
    const before = store.posts().filter((p) => p.plan === plan.id && p.id !== id && p.createdAt < post.createdAt).at(-1);
    let facts: Fact[] = [], missing: string[];
    // A refusal, such as an owner who left the company, is a reason a person has to deal with.
    try { ({ facts, missing } = factsFor(root, plan, { ...(d.home ? { home: d.home } : {}), now: d.now(), ...(before ? { since: before.createdAt } : {}) })); } catch (e) { missing = [(e as Error).message]; }
    const change = post.state === 'drafting' ? post.problems?.[0] : undefined;
    const last = latest(post);
    const finish = (state: 'waiting' | 'blocked', problems: string[], version?: Version): void => {
      store.changePost(id, ({ problems: _, ...p }) => ({ ...p, state, approvals: [], ...(problems.length ? { problems } : {}), versions: version ? [...p.versions, version] : p.versions }), d.now(), state === 'waiting' ? `written, version ${version!.n}` : 'stopped by the checks');
    };
    if (!facts.length) {
      finish('blocked', missing.length ? missing : ['there is nothing to write from']);
      tellOwner(d, plan, post, `The post "${post.topic}" has nothing to be written from`, missing);
      return 'blocked';
    }
    const ops = new AgentOpsStore(join(d.home ?? dataHome(), 'agentops'));
    let made;
    try {
      made = await draft({ plan: { ...plan, accounts: post.accounts }, facts, rules: rulesOf(root), ...(change ? { change } : {}), ...(last ? { before: last.variants } : {}) }, d.writer?.(post) ?? modelWriter(root, ops, id), { ...(d.probe ? { probe: d.probe } : {}), attach: (v, alt) => attachMedia(d, plan, v, alt) });
    } catch (e) {
      const why = `not written yet: ${(e as Error).message}`;
      if (post.history.at(-1)?.what !== why) store.changePost(id, (p) => p, d.now(), why);
      return 'later';
    }
    finish(made.problems.length ? 'blocked' : 'waiting', made.problems, made.variants.length ? nextVersion(post, 'model', d.now(), made.variants, made.used) : undefined);
    if (made.problems.length) { tellOwner(d, plan, post, `The post "${post.topic}" did not pass its checks`, made.problems); return 'blocked'; }
    askForApproval(d, id);
    return 'waiting';
  } finally { store.release(id); }
}

export interface Ticked { planned: string[]; written: string[]; blocked: string[]; moved: string[]; skipped: string[]; answered: string[]; asked: string[]; published: string[]; failed: string[]; counted: string[] }

export async function tick(d: Deps): Promise<Ticked> {
  reportEnding(d);
  // Answers first: one given in time counts, even when this tick runs a little after the slot.
  const answers = await takeAnswers(d);
  // A post that missed its slot takes the plan's next one before a new post is made for it.
  const late = settleLate(d);
  const done: Ticked = { planned: createDue(d.store, d.now()).map((p) => p.id), written: [], blocked: [], ...late, answered: [...answers.applied, ...answers.refused], asked: [], published: [], failed: [], counted: [] };
  for (const p of d.store.posts().filter((x) => x.state === 'drafting')) {
    const r = await writePost(d, p.id);
    if (r === 'waiting') done.written.push(p.id);
    if (r === 'blocked') done.blocked.push(p.id);
  }
  for (const p of d.store.posts().filter((x) => x.state === 'waiting')) { const r = await askApprovers(d, p.id); if (r.asked.length) done.asked.push(`${p.id} (${r.asked.join(', ')})`); }
  const out = await publishDue(d);
  done.counted.push(...await readMetrics(d));
  done.published.push(...out.published);
  done.failed.push(...out.failed);
  done.moved.push(...out.late.filter((id) => d.store.post(id).state === 'approved'));
  done.skipped.push(...out.late.filter((id) => d.store.post(id).state === 'skipped'));
  return done;
}

export function tickedText(t: Ticked): string {
  const parts = [['answered in chat', t.answered], ['planned', t.planned], ['written', t.written], ['stopped by the checks', t.blocked], ['moved to the next date', t.moved], ['skipped', t.skipped], ['asked in chat', t.asked], ['published', t.published], ['not published', t.failed]] as const;
  return parts.filter(([, ids]) => ids.length).map(([what, ids]) => `${what}: ${ids.join(', ')}`).join('\n') || 'nothing is due';
}
