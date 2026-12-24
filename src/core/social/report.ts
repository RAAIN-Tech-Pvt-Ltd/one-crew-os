/** What the counts of published posts say: which reached the most people and which the fewest (issue 393). */
import { existsSync } from 'node:fs';
import { socialDir, SocialStore } from './store.ts';
import { latest, type Metrics, type Post, type Result } from './types.ts';

/** How long after it went out a post's counts are read; almost everyone who sees it sees it before then. */
export const COUNTED_DAYS = 30;
export const counted = (r: Result, now: number): boolean => r.state === 'published' && r.id !== undefined && now - r.at < COUNTED_DAYS * 86_400_000;

const NAMES = [['views', 'view'], ['likes', 'like'], ['comments', 'comment'], ['shares', 'share']] as const;
/** "1,204 views, 31 likes", with what the platform does not count left out. */
export const countsText = (m: Partial<Metrics>): string => NAMES.flatMap(([k, one]) => (m[k] === undefined ? [] : [`${m[k].toLocaleString('en-US')} ${m[k] === 1 ? one : k}`])).join(', ');
const sum = (list: (number | undefined)[]): number | undefined => { const n = list.filter((x) => x !== undefined); return n.length ? n.reduce((a, b) => a + b, 0) : undefined; };

/** At most four lines for the marketing role's weekly note: the posts that reached the most people, and the fewest, with what they were written from. */
export function bestAndWorst(posts: readonly Post[], now: number, most = 2): string[] {
  const out = posts.filter((p) => p.results.some((r) => counted(r, now)));
  if (!out.length) return [`Posts: none went out in the last ${COUNTED_DAYS} days.`];
  const ranked = out.map((p) => {
    const m = p.results.filter((r) => counted(r, now)).map((r) => r.metrics).filter((x) => x !== undefined);
    const total = { views: sum(m.map((x) => x.views)), likes: sum(m.map((x) => x.likes)), comments: sum(m.map((x) => x.comments)), shares: sum(m.map((x) => x.shares)) };
    return { p, total, reactions: (total.likes ?? 0) + (total.comments ?? 0) + (total.shares ?? 0) };
  }).filter((x) => Object.values(x.total).some((v) => v !== undefined)).sort((a, b) => (b.total.views ?? 0) - (a.total.views ?? 0) || b.reactions - a.reactions || a.p.slot - b.p.slot);
  if (!ranked.length) return [`Posts: ${out.length} went out in the last ${COUNTED_DAYS} days, and no platform gave counts for them.`];
  const cut = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1)}\u2026` : t);
  // A line of a role's note holds 200 characters, and the topic and the counts come before the sources.
  const line = (what: string) => ({ p, total }: (typeof ranked)[number]): string => cut(`${what} post: "${cut(p.topic, 60)}" (${p.id}), ${countsText(total)}. From ${latest(p)?.used.map((u) => u.ref).join(', ') || 'nothing it named'}.`, 200);
  // A post is on one side only, so with few posts there are fewer on each.
  const side = Math.min(most, Math.ceil(ranked.length / 2));
  return [...ranked.slice(0, side).map(line('Best')), ...ranked.slice(side).slice(-side).reverse().map(line('Weakest'))];
}

/** The company's posts, for a reader that only looks: where nobody posts, nothing is made. */
export function postsHere(root: string, home?: string): Post[] {
  if (!existsSync(socialDir(root, home))) return [];
  const store = new SocialStore(root, home);
  try { return store.posts(); } finally { store.close(); }
}
