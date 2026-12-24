/** LinkedIn company pages, through the versioned Posts, Images and Videos APIs. */
import { open } from 'node:fs/promises';
import { linkedinHeaders, PlatformError, send } from './oauth.ts';
import { counts, type Job, type Publisher } from './platform.ts';

const API = 'https://api.linkedin.com/rest';
const RESERVED = /[\\|{}@[\]()<>#*_~]/g;
const escape = (t: string): string => t.replace(RESERVED, '\\$&');
/** LinkedIn reads a post's text as its own small format, so marks are escaped and a hashtag is written as one. */
export const commentary = (text: string): string => text.split(/((?<![\p{L}\p{N}_&/])#[\p{L}\p{N}_]+)/u).map((part, i) => (i % 2 ? `{hashtag|\\#|${escape(part.slice(1))}}` : escape(part))).join('');

const ask = async (j: Pick<Job, 'fetch' | 'token'>, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => send(j.fetch, `${API}/${path}`, { method, headers: { ...linkedinHeaders(j.token), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, [j.token]);

async function image(j: Job, file: string): Promise<string> {
  const v = (await ask(j, 'images?action=initializeUpload', { initializeUploadRequest: { owner: j.account.ref } })).body.value as { uploadUrl: string; image: string };
  const f = await open(file);
  try { await send(j.fetch, v.uploadUrl, { method: 'PUT', headers: { authorization: `Bearer ${j.token}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array(await f.readFile()), signal: AbortSignal.timeout(300_000) }, [j.token]); } finally { await f.close(); }
  await ready(j, 'images', v.image);
  return v.image;
}
async function video(j: Job, file: string, bytes: number): Promise<string> {
  const v = (await ask(j, 'videos?action=initializeUpload', { initializeUploadRequest: { owner: j.account.ref, fileSizeBytes: bytes, uploadCaptions: false, uploadThumbnail: false } })).body.value as { video: string; uploadToken: string; uploadInstructions: { uploadUrl: string; firstByte: number; lastByte: number }[] };
  const parts: string[] = [];
  const f = await open(file);
  try {
    for (const p of v.uploadInstructions) {
      const part = new Uint8Array(p.lastByte - p.firstByte + 1);
      const { bytesRead } = await f.read(part, 0, part.length, p.firstByte);
      const r = await send(j.fetch, p.uploadUrl, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: part.subarray(0, bytesRead), signal: AbortSignal.timeout(300_000) }, [j.token]);
      parts.push(r.headers.get('etag') ?? '');
    }
  } finally { await f.close(); }
  await ask(j, 'videos?action=finalizeUpload', { finalizeUploadRequest: { video: v.video, uploadToken: v.uploadToken, uploadedPartIds: parts } });
  await ready(j, 'videos', v.video);
  return v.video;
}
/** A post that names a file LinkedIn is still preparing is refused, so this waits for it. */
async function ready(j: Job, kind: 'images' | 'videos', urn: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const { status } = (await ask(j, `${kind}/${encodeURIComponent(urn)}`)).body as { status?: string };
    if (status === 'AVAILABLE') return;
    if (status === 'PROCESSING_FAILED') throw new PlatformError('LinkedIn could not use the file', 422, status);
    await j.sleep(5000);
  }
  throw new Error('LinkedIn is still preparing the file');
}

const address = (urn: string): string => `https://www.linkedin.com/feed/update/${urn}/`;
export const linkedin: Publisher = {
  uploadMedia: async (j) => { const out: string[] = []; for (const m of j.variant.media) out.push(m.type.startsWith('video/') ? await video(j, j.file(m), m.bytes) : await image(j, j.file(m))); return out; },
  publish: async (j, media) => {
    const files = j.variant.media;
    const content = !media.length ? undefined : files[0]!.type.startsWith('video/') ? { media: { id: media[0], title: (j.variant.title ?? j.topic).slice(0, 200) } }
      : media.length === 1 ? { media: { id: media[0], altText: files[0]!.alt.slice(0, 4000) } } : { multiImage: { images: media.map((id, i) => ({ id, altText: files[i]!.alt.slice(0, 4000) })) } };
    const r = await ask(j, 'posts', { author: j.account.ref, commentary: commentary(j.variant.text), visibility: 'PUBLIC', distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] }, ...(content ? { content } : {}), lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false });
    const id = r.headers.get('x-restli-id');
    if (!id) throw new Error('LinkedIn did not say which post it made');
    return { id, url: address(id) };
  },
  find: async (j, since) => {
    const list = (await ask(j, `posts?${new URLSearchParams({ author: j.account.ref, q: 'author', count: '10', sortBy: 'CREATED' }).toString()}`)).body.elements as { id: string; commentary?: string; createdAt?: number }[] | undefined;
    const mine = (list ?? []).find((p) => p.commentary === commentary(j.variant.text) && (p.createdAt ?? 0) >= since - 60_000);
    return mine ? { id: mine.id, url: address(mine.id) } : undefined;
  },
  status: async (j, id) => { try { await ask(j, `posts/${encodeURIComponent(id)}`); return 'there'; } catch (e) { if (e instanceof PlatformError && e.status === 404) return 'gone'; throw e; } },
  remove: async (j, id) => { await ask(j, `posts/${encodeURIComponent(id)}`, undefined, 'DELETE'); },
  metrics: async (j, id) => {
    const one = id.startsWith('urn:li:ugcPost:') ? 'ugcPosts' : 'shares';
    const list = (await ask(j, `organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(j.account.ref)}&${one}=List(${encodeURIComponent(id)})`)).body.elements as { totalShareStatistics?: Record<string, number> }[] | undefined;
    if (!list) throw new Error('LinkedIn gave no statistics');
    // LinkedIn leaves out a post that nobody has seen or answered.
    const m = list[0]?.totalShareStatistics ?? { impressionCount: 0, likeCount: 0, commentCount: 0, shareCount: 0 };
    return counts({ views: m.impressionCount, likes: m.likeCount, comments: m.commentCount, shares: m.shareCount });
  },
};
