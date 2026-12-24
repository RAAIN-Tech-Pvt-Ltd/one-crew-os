/** X, through API v2. X charges for each post, more when it holds a link, so nothing here is sent twice. */
import { open } from 'node:fs/promises';
import { PlatformError, send } from './oauth.ts';
import { counts, type Job, type Publisher } from './platform.ts';

const API = 'https://api.x.com/2';
const CHUNK = 4 * 1024 * 1024;
const auth = (j: Pick<Job, 'token'>): Record<string, string> => ({ authorization: `Bearer ${j.token}` });
const ask = async (j: Pick<Job, 'fetch' | 'token'>, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<Record<string, unknown>> => (await send(j.fetch, `${API}/${path}`, { method, headers: { ...auth(j), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, [j.token])).body;
interface Info { state: string; check_after_secs?: number; error?: { message?: string } }

async function upload(j: Job, file: string, m: { type: string; bytes: number; alt: string }): Promise<string> {
  const video = m.type.startsWith('video/');
  const { id } = (await ask(j, 'media/upload/initialize', { media_type: m.type, total_bytes: m.bytes, media_category: video ? 'tweet_video' : 'tweet_image' })).data as { id: string };
  const f = await open(file);
  try {
    for (let at = 0, n = 0; at < m.bytes; at += CHUNK, n++) {
      const part = new Uint8Array(Math.min(CHUNK, m.bytes - at));
      await f.read(part, 0, part.length, at);
      const form = new FormData();
      form.set('segment_index', String(n));
      form.set('media', new Blob([part], { type: 'application/octet-stream' }), 'part');
      await send(j.fetch, `${API}/media/upload/${id}/append`, { method: 'POST', headers: auth(j), body: form, signal: AbortSignal.timeout(300_000) }, [j.token]);
    }
  } finally { await f.close(); }
  let info = ((await ask(j, `media/upload/${id}/finalize`, undefined, 'POST')).data as { processing_info?: Info }).processing_info;
  for (let i = 0; info && info.state !== 'succeeded'; i++) {
    if (info.state === 'failed') throw new PlatformError(`X could not use the file${info.error?.message ? `: ${info.error.message}` : ''}`, 422, 'media');
    if (i > 120) throw new Error('X is still preparing the file');
    await j.sleep(Math.max(1, info.check_after_secs ?? 5) * 1000);
    info = ((await ask(j, `media/upload?command=STATUS&media_id=${id}`)).data as { processing_info?: Info }).processing_info;
  }
  // The words for people who cannot see it; X takes them for pictures only.
  if (!video && m.alt) await ask(j, 'media/metadata', { id, metadata: { alt_text: { text: m.alt.slice(0, 1000) } } });
  return id;
}

interface Seen { id: string; text: string; created_at?: string; entities?: { urls?: { url: string; expanded_url: string; media_key?: string }[] } }
/** The text as it was written: X replaces links with its own and puts one for the media at the end. */
export function asWritten(p: Pick<Seen, 'text' | 'entities'>): string {
  let t = p.text;
  for (const u of p.entities?.urls ?? []) t = t.replace(u.url, u.media_key || /\/(photo|video)\/\d+$/.test(u.expanded_url) ? '' : u.expanded_url);
  return t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
}
const sameLinks = (t: string): string => t.normalize('NFC').replace(/(https?:\/\/[^\s/]+)\/(?=\s|$)/g, '$1').trim();
const address = (id: string): string => `https://x.com/i/status/${id}`;

export const xcom: Publisher = {
  uploadMedia: async (j) => { const out: string[] = []; for (const m of j.variant.media) out.push(await upload(j, j.file(m), m)); return out; },
  publish: async (j, media) => {
    const made = j.variant.media.some((m) => m.origin === 'generated');
    const { id } = (await ask(j, 'tweets', { text: j.variant.text, ...(media.length ? { media: { media_ids: media } } : {}), ...(made ? { made_with_ai: true } : {}) })).data as { id: string };
    return { id, url: address(id) };
  },
  find: async (j, since) => {
    const list = (await ask(j, `users/${j.account.ref}/tweets?${new URLSearchParams({ max_results: '10', 'tweet.fields': 'created_at,entities', exclude: 'retweets,replies' }).toString()}`)).data as Seen[] | undefined;
    const mine = (list ?? []).find((p) => sameLinks(asWritten(p)) === sameLinks(j.variant.text) && Date.parse(p.created_at ?? '') >= since - 60_000);
    return mine ? { id: mine.id, url: address(mine.id) } : undefined;
  },
  // X answers a post that is gone with no data and an error in the body.
  status: async (j, id) => { try { return (await ask(j, `tweets/${id}`)).data ? 'there' : 'gone'; } catch (e) { if (e instanceof PlatformError && e.status === 404) return 'gone'; throw e; } },
  remove: async (j, id) => { await ask(j, `tweets/${id}`, undefined, 'DELETE'); },
  metrics: async (j, id) => {
    const m = ((await ask(j, `tweets/${id}?tweet.fields=public_metrics`)).data as { public_metrics?: Record<string, number> } | undefined)?.public_metrics;
    return counts({ views: m?.impression_count, likes: m?.like_count, comments: m?.reply_count, shares: m && (m.retweet_count ?? 0) + (m.quote_count ?? 0) });
  },
};
