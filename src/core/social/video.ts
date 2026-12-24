/**
 * YouTube and TikTok. Both make a video public by receiving all of it, so what is kept with the platform is the upload
 * itself: an upload that broke goes on from what arrived, and one whose answer was lost is asked what became of it.
 */
import { open } from 'node:fs/promises';
import { PlatformError, send } from './oauth.ts';
import { counts, Hold, type Job, type Published, type Publisher } from './platform.ts';
import { videoRules } from './visibility.ts';

const MINUTE = 60_000, MB = 1024 * 1024;
const bytesOf = async (file: string, from: number, length: number): Promise<Uint8Array<ArrayBuffer>> => { const f = await open(file); try { const part = new Uint8Array(length); await f.read(part, 0, length, from); return part; } finally { await f.close(); } };

// ---- YouTube -------------------------------------------------------------------------------------------------------

const YT = 'https://www.googleapis.com';
/** A multiple of 256 KB, as YouTube asks. */
const YT_CHUNK = 8 * MB;
interface YtVideo { id?: string; status?: { privacyStatus?: string; uploadStatus?: string } }
const watch = (v: YtVideo): Published => ({ id: v.id!, url: `https://www.youtube.com/watch?v=${v.id}`, ...(v.status?.privacyStatus && v.status.privacyStatus !== 'public' ? { visibility: v.status.privacyStatus === 'private' ? 'the channel itself' : 'people with the link' } : {}) });

/** One request to an upload. 308 means that more is wanted, and `next` is the first byte that has not arrived. */
async function put(j: Job, session: string, range: string, body: Uint8Array<ArrayBuffer>): Promise<{ done?: YtVideo; next: number }> {
  const res = await j.fetch(session, { method: 'PUT', headers: { authorization: `Bearer ${j.token}`, 'content-range': range }, body, signal: AbortSignal.timeout(300_000), redirect: 'manual' });
  if (res.status === 308) { const m = /-(\d+)$/.exec(res.headers.get('range') ?? ''); return { next: m ? Number(m[1]) + 1 : 0 }; }
  if (res.status === 200 || res.status === 201) return { done: (await res.json()) as YtVideo, next: 0 };
  const said = ((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message;
  throw new PlatformError(`YouTube answered ${res.status}${said ? `: ${said.slice(0, 300)}` : ''}`, res.status, '');
}
const where = (j: Job, session: string): ReturnType<typeof put> => put(j, session, `bytes */${j.variant.media[0]!.bytes}`, new Uint8Array(0));

export const youtube: Publisher = {
  uploadMedia: async (j) => {
    // An upload that was started goes on; one YouTube forgot is started again.
    if (j.refs?.[0]) { try { await where(j, j.refs[0]); return j.refs; } catch (e) { if (!(e instanceof PlatformError && e.status < 500)) throw e; } }
    const m = j.variant.media[0]!;
    const r = await send(j.fetch, `${YT}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
      method: 'POST', headers: { authorization: `Bearer ${j.token}`, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(m.bytes), 'x-upload-content-type': m.type },
      // Whether a video is made for children is the company's own statement, so it is left to the channel's setting.
      body: JSON.stringify({ snippet: { title: (j.variant.title ?? j.topic).slice(0, 100), description: j.variant.text }, status: { privacyStatus: 'public', ...(m.origin === 'generated' ? { containsSyntheticMedia: true } : {}) } }),
    }, [j.token]);
    const session = r.headers.get('location');
    if (!session || new URL(session).protocol !== 'https:' || !new URL(session).hostname.endsWith('.googleapis.com')) throw new Error('YouTube gave no address to upload to');
    return [session];
  },
  publish: async (j, [session]) => {
    const m = j.variant.media[0]!;
    let { done, next } = await where(j, session!);
    for (let broke = 0; !done;) {
      const last = Math.min(next + YT_CHUNK, m.bytes) - 1;
      try { ({ done, next } = await put(j, session!, `bytes ${next}-${last}/${m.bytes}`, await bytesOf(j.file(m), next, last - next + 1))); broke = 0; } catch (e) {
        if (++broke > 4 || (e instanceof PlatformError && e.status < 500)) throw e;
        await j.sleep(2 ** broke * 1000);
        // Nothing is assumed about the part that broke: YouTube says how much it has.
        ({ done, next } = await where(j, session!));
      }
    }
    return watch(done);
  },
  find: async (j) => {
    if (!j.refs?.[0]) return undefined;
    try { const { done } = await where(j, j.refs[0]); return done ? watch(done) : undefined; } catch (e) { if (e instanceof PlatformError && e.status === 404) return undefined; throw e; }
  },
  status: async (j, id) => (((await send(j.fetch, `${YT}/youtube/v3/videos?part=status&id=${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${j.token}` } }, [j.token])).body.items as unknown[] | undefined)?.length ? 'there' : 'gone'),
  remove: async (_j, id) => { throw new Error(`taking a video down needs a wider permission than posting does, so do it in YouTube Studio: https://studio.youtube.com/video/${id}/edit`); },
  metrics: async (j, id) => {
    const m = ((await send(j.fetch, `${YT}/youtube/v3/videos?part=statistics&id=${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${j.token}` } }, [j.token])).body.items as { statistics?: Record<string, string> }[] | undefined)?.[0]?.statistics;
    return counts({ views: m?.viewCount, likes: m?.likeCount, comments: m?.commentCount, shares: undefined });
  },
};

// ---- TikTok --------------------------------------------------------------------------------------------------------

const TT = 'https://open.tiktokapis.com/v2/post/publish';
const TT_CHUNK = 10 * MB;
const ask = async (j: Pick<Job, 'fetch' | 'token'>, path: string, body: unknown = {}): Promise<Record<string, unknown>> => (await send(j.fetch, `${TT}/${path}/`, { method: 'POST', headers: { authorization: `Bearer ${j.token}`, 'content-type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body) }, [j.token])).body.data as Record<string, unknown>;
interface Creator { creator_username?: string; privacy_level_options?: string[]; comment_disabled?: boolean; duet_disabled?: boolean; stitch_disabled?: boolean; max_video_post_duration_sec?: number }

/** What became of an upload. TikTok works on it after it has arrived, so for a while the answer is "not yet". */
async function outcome(j: Job, publishId: string, private_: boolean): Promise<Published | undefined> {
  const s = (await ask(j, 'status/fetch', { publish_id: publishId })) as { status?: string; fail_reason?: string; publicaly_available_post_id?: (string | number)[] };
  if (s.status === 'FAILED') {
    if (['internal', 'video_pull_failed', 'publish_cancelled'].includes(s.fail_reason ?? '')) return undefined;
    throw new PlatformError(`TikTok did not take the video: ${s.fail_reason ?? 'no reason given'}`, 422, s.fail_reason ?? '');
  }
  if (s.status === 'SEND_TO_USER_INBOX') return { id: publishId, visibility: 'nobody yet: it waits in the account\'s TikTok inbox to be posted by hand' };
  if (s.status !== 'PUBLISH_COMPLETE') throw new Hold('TikTok is still working on the video', j.now() + 5 * MINUTE);
  const post = s.publicaly_available_post_id?.[0];
  const user = post === undefined ? undefined : ((await ask(j, 'creator_info/query').catch(() => ({}))) as Creator).creator_username;
  return { id: post === undefined ? publishId : String(post), ...(post !== undefined && user ? { url: `https://www.tiktok.com/@${user}/video/${post}` } : {}), ...(private_ ? { visibility: 'the account itself' } : {}) };
}

export const tiktok: Publisher = {
  // TikTok starts posting when the last part arrives, so the upload belongs to `publish` and nothing is sent here.
  uploadMedia: async () => [],
  publish: async (j) => {
    const m = j.variant.media[0]!, rules = videoRules(j.app);
    const c = (rules.draft ? {} : await ask(j, 'creator_info/query')) as Creator;
    if (c.max_video_post_duration_sec && (m.seconds ?? 0) > c.max_video_post_duration_sec) throw new PlatformError(`this TikTok account takes videos of up to ${c.max_video_post_duration_sec} seconds`, 422, 'duration');
    const level = rules.audited ? ['PUBLIC_TO_EVERYONE', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'].find((l) => c.privacy_level_options?.includes(l)) : 'SELF_ONLY';
    const size = m.bytes < 5 * MB ? m.bytes : Math.min(TT_CHUNK, m.bytes), count = Math.max(1, Math.floor(m.bytes / size));
    const source = { source_info: { source: 'FILE_UPLOAD', video_size: m.bytes, chunk_size: size, total_chunk_count: count } };
    const s = (await ask(j, rules.draft ? 'inbox/video/init' : 'video/init', rules.draft ? source : {
      post_info: { title: j.variant.text, privacy_level: level, disable_comment: c.comment_disabled === true, disable_duet: c.duet_disabled === true, disable_stitch: c.stitch_disabled === true, is_aigc: m.origin === 'generated' }, ...source,
    })) as { publish_id: string; upload_url: string };
    j.remember([s.publish_id]);
    for (let n = 0; n < count; n++) {
      // The last part takes what is left over.
      const from = n * size, last = n === count - 1 ? m.bytes - 1 : from + size - 1;
      const part = await bytesOf(j.file(m), from, last - from + 1);
      for (let tries = 0; ; tries++) {
        try { await send(j.fetch, s.upload_url, { method: 'PUT', headers: { 'content-type': m.type, 'content-range': `bytes ${from}-${last}/${m.bytes}` }, body: part, signal: AbortSignal.timeout(300_000) }); break; } catch (e) {
          // 416 means this part arrived although its answer did not.
          if (e instanceof PlatformError && e.status === 416) break;
          if (tries >= 3 || (e instanceof PlatformError && e.status < 500)) throw e;
          await j.sleep(3000);
        }
      }
    }
    for (let i = 0; ; i++) {
      await j.sleep(5000);
      try { const done = await outcome(j, s.publish_id, level === 'SELF_ONLY'); if (done) return done; throw new Error('TikTok had trouble with the video'); } catch (e) { if (!(e instanceof Hold) || i >= 20) throw e; }
    }
  },
  find: async (j) => (j.refs?.[0] ? outcome(j, j.refs[0], !videoRules(j.app).audited) : undefined),
  status: async () => { throw new Error('TikTok tells an app nothing about a post after it is out; look at the account'); },
  remove: async () => { throw new Error('TikTok lets no app take a post down; do it in the TikTok app'); },
  metrics: async (j, id) => {
    // Until a video is public TikTok has no number for it, only for its upload.
    if (!/^\d+$/.test(id)) throw new Error('TikTok gives counts for public videos only');
    const r = (await send(j.fetch, 'https://open.tiktokapis.com/v2/video/query/?fields=id,view_count,like_count,comment_count,share_count', { method: 'POST', headers: { authorization: `Bearer ${j.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ filters: { video_ids: [id] } }) }, [j.token])).body.data as { videos?: Record<string, number>[] } | undefined;
    const m = r?.videos?.[0];
    return counts({ views: m?.view_count, likes: m?.like_count, comments: m?.comment_count, shares: m?.share_count });
  },
};
