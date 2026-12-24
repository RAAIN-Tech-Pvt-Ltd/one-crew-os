/** An approved post with its accounts signed in, and a platform that answers by address. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { workspaceId } from '../../src/core/paths.ts';
import { approvePost } from '../../src/core/social/approval.ts';
import { tick, type Deps } from '../../src/core/social/tick.ts';
import type { AccountId } from '../../src/core/social/types.ts';
import { memorySecrets } from './secrets.ts';
import { social } from './social.ts';

export interface Asked { url: string; path: string; method: string; headers: Record<string, string>; json: Record<string, unknown>; body: unknown }
export interface Answer { status?: number; body?: unknown; headers?: Record<string, string> }
export async function approved(o: Parameters<typeof social>[0] & { refs?: Record<string, string>; settings?: object; platform: (a: Asked, all: Asked[]) => Answer | Error | undefined; expiresAt?: number }) {
  const s = social(o);
  if (o.settings) { mkdirSync(join(s.root, '.onecrew'), { recursive: true }); writeFileSync(join(s.root, '.onecrew', 'social.json'), JSON.stringify({ version: 1, ...o.settings })); }
  const secrets = memorySecrets(), asked: Asked[] = [], waits: number[] = [];
  for (const id of s.accounts) {
    s.store.putAccount({ id: id as AccountId, ref: o.refs?.[id] ?? 'urn:li:organization:77', label: id, connectedAt: s.now(), connectedBy: 'test', scopes: [], renews: false, ...(o.expiresAt ? { expiresAt: o.expiresAt } : {}) });
    secrets.set(`social.${workspaceId(s.root).slice(-10)}.${id.replace(':', '.')}`, JSON.stringify({ access: `token-${id}` }));
  }
  const deps: Deps = {
    ...s.deps, secrets, env: {}, sleep: async (ms) => { waits.push(ms); },
    fetch: async (url, init) => {
      let json: Record<string, unknown> = {};
      if (typeof init.body === 'string') { try { json = JSON.parse(init.body) as Record<string, unknown>; } catch { /* a form */ } }
      const a: Asked = { url, path: new URL(url).pathname, method: init.method ?? 'GET', headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])), json, body: init.body };
      asked.push(a);
      const r = o.platform(a, asked);
      if (r instanceof Error) throw r;
      const status = r ? (r.status ?? 200) : 404;
      return new Response(status === 204 ? null : JSON.stringify(r?.body ?? {}), { status, headers: r?.headers ?? {} });
    },
  };
  await tick(s.deps);
  const post = () => s.store.post('P-1');
  if (post().state !== 'waiting') throw new Error(`the post did not pass its checks: ${JSON.stringify(post().problems)}`);
  approvePost(deps, 'P-1', { who: { id: 'the person at this computer' }, via: 'test' });
  return { ...s, deps, asked, waits, secrets, post, tick: () => tick(deps), due: () => s.set('2027-01-10 09:01') };
}
