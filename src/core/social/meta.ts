/**
 * Facebook Pages and Instagram business accounts, through Meta's Graph API. Both keep a post in parts first and make it
 * public with one call, and both can say whether a part was made public, so a lost answer is never sent twice.
 */
import { open } from 'node:fs/promises';
import { GRAPH, PlatformError, send } from './oauth.ts';
import { counts, Hold, type Job, type Published, type Publisher } from './platform.ts';
import { URL_IN_TEXT } from './platforms.ts';

type Who = Pick<Job, 'fetch' | 'token'>;
const ask = async (j: Who, path: string, body?: Record<string, unknown> | FormData, method = body === undefined ? 'GET' : 'POST'): Promise<Record<string, unknown>> =>
  (await send(j.fetch, `${GRAPH}/${path}`, { method, headers: { authorization: `Bearer ${j.token}`, ...(body === undefined || body instanceof FormData ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }), signal: AbortSignal.timeout(120_000) }, [j.token])).body;
interface Insight { name: string; values?: { value?: number }[]; total_value?: { value?: number } }
const insight = (list: Insight[] | undefined, name: string): number | undefined => { const i = list?.find((x) => x.name === name); return i?.total_value?.value ?? i?.values?.[0]?.value; };
const total = (edge: string): string => `${edge}.limit(0).summary(total_count)`;
/** A post that is gone answers 400 with the code 100, not 404. */
const gone = (e: unknown): boolean => e instanceof PlatformError && (e.status === 404 || (e.status === 400 && e.code === '100'));
const isVideo = (j: Job): boolean => j.variant.media[0]?.type.startsWith('video/') === true;
const HOUR = 3_600_000;

/** Sends a video from this computer in one request; Meta says how much of it arrived when it broke, and takes the rest. */
async function sendVideo(j: Job, url: string, status: () => Promise<number>): Promise<void> {
  const m = j.variant.media[0]!, f = await open(j.file(m));
  try {
    for (let from = 0, tries = 0; ; tries++) {
      const part = new Uint8Array(m.bytes - from);
      await f.read(part, 0, part.length, from);
      try { await send(j.fetch, url, { method: 'POST', headers: { authorization: `OAuth ${j.token}`, offset: String(from), file_size: String(m.bytes) }, body: part, signal: AbortSignal.timeout(900_000) }, [j.token]); return; } catch (e) {
        if (tries >= 3 || (e instanceof PlatformError && e.status < 500)) throw e;
        await j.sleep(5000);
        from = await status();
      }
    }
  } finally { await f.close(); }
}

// ---- Facebook ------------------------------------------------------------------------------------------------------

interface VideoStatus { status?: { video_status?: string; uploading_phase?: { status?: string; bytes_transferred?: number; bytes_transfered?: number }; publishing_phase?: { status?: string; publish_status?: string } } }
const reel = (id: string): Published => ({ id, url: `https://www.facebook.com/reel/${id}` });
const page = (id: string): Published => ({ id, url: `https://www.facebook.com/${id}` });

export const facebook: Publisher = {
  uploadMedia: async (j) => {
    if (isVideo(j)) {
      if (j.refs?.[0]) return j.refs;
      const s = (await ask(j, `${j.account.ref}/video_reels`, { upload_phase: 'start' })) as { video_id: string; upload_url: string };
      await sendVideo(j, s.upload_url, async () => { const p = ((await ask(j, `${s.video_id}?fields=status`)) as VideoStatus).status?.uploading_phase; return p?.bytes_transferred ?? p?.bytes_transfered ?? 0; });
      return [s.video_id];
    }
    const out: string[] = [];
    for (const m of j.variant.media) {
      const f = await open(j.file(m)), form = new FormData();
      try { form.set('source', new Blob([new Uint8Array(await f.readFile())], { type: m.type }), m.file); } finally { await f.close(); }
      form.set('published', 'false');
      form.set('alt_text_custom', m.alt.slice(0, 1000));
      out.push(String((await ask(j, `${j.account.ref}/photos`, form)).id));
    }
    return out;
  },
  publish: async (j, media) => {
    if (isVideo(j)) { await ask(j, `${j.account.ref}/video_reels`, { video_id: media[0], upload_phase: 'finish', video_state: 'PUBLISHED', description: j.variant.text }); return reel(media[0]!); }
    // With no picture of its own, the first link gets its preview.
    const link = media.length ? undefined : j.variant.text.match(URL_IN_TEXT)?.[0];
    return page(String((await ask(j, `${j.account.ref}/feed`, { message: j.variant.text, ...(link ? { link } : {}), ...(media.length ? { attached_media: media.map((id) => ({ media_fbid: id })) } : {}) })).id));
  },
  find: async (j, since) => {
    if (isVideo(j)) { const s = j.refs?.[0] ? ((await ask(j, `${j.refs[0]}?fields=status`)) as VideoStatus).status : undefined; return s?.publishing_phase?.status === 'complete' || s?.publishing_phase?.publish_status === 'published' ? reel(j.refs![0]!) : undefined; }
    const list = (await ask(j, `${j.account.ref}/feed?${new URLSearchParams({ fields: 'id,message,created_time', limit: '10' }).toString()}`)).data as { id: string; message?: string; created_time?: string }[] | undefined;
    const mine = (list ?? []).find((p) => p.message === j.variant.text && Date.parse((p.created_time ?? '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) >= since - 60_000);
    return mine ? page(mine.id) : undefined;
  },
  status: async (j, id) => { try { await ask(j, `${id}?fields=id`); return 'there'; } catch (e) { if (gone(e)) return 'gone'; throw e; } },
  remove: async (j, id) => { await ask(j, id, undefined, 'DELETE'); },
  metrics: async (j, id) => {
    // A reel is a video of its own; every other post is named by the page and the post.
    const m = (await ask(j, `${id}?${new URLSearchParams({ fields: id.includes('_') ? `${total('reactions')},${total('comments')},shares,insights.metric(post_media_view)` : `views,${total('likes')},${total('comments')}` }).toString()}`)) as { views?: number; shares?: { count?: number }; insights?: { data?: Insight[] } } & Partial<Record<'reactions' | 'likes' | 'comments', { summary?: { total_count?: number } }>>;
    // Facebook leaves the shares out while there are none.
    return counts({ views: m.views ?? insight(m.insights?.data, 'post_media_view'), likes: (m.reactions ?? m.likes)?.summary?.total_count, comments: m.comments?.summary?.total_count, shares: id.includes('_') ? (m.shares?.count ?? 0) : undefined });
  },
};

// ---- Instagram -----------------------------------------------------------------------------------------------------

/** Waits until Instagram has fetched and prepared a part. It asks to be looked at once a minute at most. */
async function ready(j: Job, id: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const { status_code: s, status } = (await ask(j, `${id}?fields=status_code,status`)) as { status_code?: string; status?: string };
    if (s === 'FINISHED' || s === 'PUBLISHED') return;
    if (s === 'ERROR' || s === 'EXPIRED') throw new PlatformError(`Instagram could not use the file${status ? `: ${status}` : ''}`, 422, s);
    await j.sleep(60_000);
  }
  throw new Error('Instagram is still preparing the file');
}
const byId = async (j: Who, id: string): Promise<Published> => {
  // The post is out already, so an address that cannot be read now is only a missing address.
  const url = await ask(j, `${id}?fields=permalink`).then((b) => b.permalink, () => undefined);
  return { id, ...(typeof url === 'string' ? { url } : {}) };
};

export const instagram: Publisher = {
  room: async (j) => {
    const [l] = (await ask(j, `${j.account.ref}/content_publishing_limit?fields=config,quota_usage`)).data as { quota_usage?: number; config?: { quota_total?: number } }[];
    const most = l?.config?.quota_total ?? 50;
    // The count is of the last 24 hours, so room comes back bit by bit: it looks again in an hour.
    if ((l?.quota_usage ?? 0) >= most) throw new Hold(`Instagram takes ${most} posts in 24 hours, and they are used up`, j.now() + HOUR);
  },
  uploadMedia: async (j) => {
    // A part kept from an earlier try can still be made public, and only once.
    if (j.refs?.[0]) { try { await ready(j, j.refs[0]); return j.refs; } catch (e) { if (!(e instanceof PlatformError)) throw e; } }
    const make = async (o: Record<string, unknown>): Promise<string> => String((await ask(j, `${j.account.ref}/media`, o)).id);
    const { media, text } = j.variant;
    if (isVideo(j)) {
      const s = (await ask(j, `${j.account.ref}/media`, { media_type: 'REELS', upload_type: 'resumable', caption: text })) as { id: string; uri?: string };
      await sendVideo(j, s.uri ?? `https://rupload.facebook.com/ig-api-upload/${GRAPH.split('/').at(-1)}/${s.id}`, async () => 0);
      await ready(j, s.id);
      return [s.id];
    }
    const picture = async (i: number): Promise<Record<string, unknown>> => ({ image_url: await j.host(media[i]!), alt_text: media[i]!.alt.slice(0, 1000) });
    let id: string;
    if (media.length === 1) id = await make({ ...(await picture(0)), caption: text });
    else {
      const children: string[] = [];
      for (let i = 0; i < media.length; i++) { const child = await make({ ...(await picture(i)), is_carousel_item: true }); await ready(j, child); children.push(child); }
      id = await make({ media_type: 'CAROUSEL', children: children.join(','), caption: text });
    }
    await ready(j, id);
    return [id];
  },
  publish: async (j, [container]) => byId(j, String((await ask(j, `${j.account.ref}/media_publish`, { creation_id: container })).id)),
  find: async (j, since) => {
    if (!j.refs?.[0]) return undefined;
    // The part itself says whether it was made public; the list then says which post it became.
    const s: Record<string, unknown> = await ask(j, `${j.refs[0]}?fields=status_code`).catch((e: unknown) => { if (gone(e)) return {}; throw e; });
    if (s.status_code !== 'PUBLISHED') return undefined;
    const list = (await ask(j, `${j.account.ref}/media?fields=caption,permalink,timestamp&limit=10`)).data as { id: string; caption?: string; permalink?: string; timestamp?: string }[] | undefined;
    const mine = (list ?? []).find((p) => p.caption === j.variant.text && Date.parse((p.timestamp ?? '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) >= since - 60_000);
    return mine ? { id: mine.id, ...(mine.permalink ? { url: mine.permalink } : {}) } : { id: j.refs[0] };
  },
  status: async (j, id) => { try { await ask(j, `${id}?fields=id`); return 'there'; } catch (e) { if (gone(e)) return 'gone'; throw e; } },
  remove: async (j, id) => { await ask(j, id, undefined, 'DELETE'); },
  metrics: async (j, id) => {
    const m = (await ask(j, `${id}/insights?metric=views,likes,comments,shares`)).data as Insight[] | undefined;
    return counts({ views: insight(m, 'views'), likes: insight(m, 'likes'), comments: insight(m, 'comments'), shares: insight(m, 'shares') });
  },
};
