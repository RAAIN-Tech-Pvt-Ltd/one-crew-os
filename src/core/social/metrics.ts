/**
 * How many people a post reached (issue 393): what each platform counts for a post, read once a day for 30 days and kept
 * with the post, so that a plan's next posts can follow what worked. The counts are the platform's own and mean what it
 * says they mean; a platform that gives none leaves them out, never as zero.
 */
import { accessToken } from './accounts.ts';
import { PUBLISHERS, signed, type PublishDesk } from './publisher.ts';
import { counted } from './report.ts';
import { platformOf } from './types.ts';

const DAY = 86_400_000;

/** Reads the counts that are a day old or were never read. A read that fails keeps the last ones, with why, and is tried again the next day. */
export async function readMetrics(d: PublishDesk): Promise<string[]> {
  const read: string[] = [];
  for (const post of d.store.posts()) {
    for (const r of post.results.filter((x) => counted(x, d.now()) && d.now() - (x.metrics?.at ?? x.at) >= DAY)) {
      const adapter = PUBLISHERS[platformOf(r.account)];
      let found: object;
      try {
        found = await adapter.metrics(signed(d, d.store.account(r.account), await accessToken(d, r.account)), r.id!);
        read.push(`${post.id} ${r.account}`);
      } catch (e) { const { at: _, ...last } = r.metrics ?? { at: 0 }; found = { ...last, missing: (e as Error).message.slice(0, 200) }; }
      d.store.changePost(post.id, (p) => ({ ...p, results: p.results.map((x) => (x.account === r.account ? { ...x, metrics: { at: d.now(), ...found } } : x)) }), d.now());
    }
  }
  return read;
}
