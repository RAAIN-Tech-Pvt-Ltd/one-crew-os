/**
 * The company's Slack as a connector: channels are its places, and a message with its thread is a thing in one. Slack says
 * who may see what: a private channel is open to its members, a public one to every full member of the workspace. A guest
 * sees only the channels they are in, and direct messages are never listed or read. It reads with the scopes of `SCOPES`.
 */
import { answered, SLACK_API, type Fetch } from '../delivery/services.ts';
import { slackText } from '../delivery/channels.ts';
import type { Connector, Resource } from './connector.ts';

export const SCOPES = ['channels:read', 'groups:read', 'channels:history', 'groups:history', 'users:read', 'chat:write'];
type Json = Record<string, unknown>;
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const CHANNEL = /^[CG][A-Z0-9]{6,20}$/, MESSAGE = /^([CG][A-Z0-9]{6,20}):(\d+\.\d+)$/;
/** Pages read of one listing, each up to 200 long, so a very large workspace is cut and never hangs. */
const PAGES = 25;
const iso = (ts: string): string => new Date(Number(ts) * 1000).toISOString();

export function slackConnector(token: string | undefined, fetch: Fetch, missing = ''): Connector {
  const call = async (method: string, params: Record<string, string>): Promise<Json> => answered('Slack', await fetch(`${SLACK_API}/${method}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: new URLSearchParams(params) }), token!);
  const all = async (method: string, params: Record<string, string>, key: string): Promise<unknown[]> => {
    const out: unknown[] = [];
    for (let cursor = '', n = 0; n < PAGES; n++) {
      const r = await call(method, { ...params, limit: '200', ...(cursor ? { cursor } : {}) });
      out.push(...(Array.isArray(r[key]) ? (r[key] as unknown[]) : []));
      cursor = String((r.response_metadata as Json | undefined)?.next_cursor ?? '');
      if (!cursor) break;
    }
    return out;
  };
  /** The person's Slack account, unless it was closed. */
  const member = async (id: string): Promise<Json | undefined> => { const u = (await call('users.info', { user: id })).user as Json | undefined; return u && !u.deleted ? u : undefined; };
  const guest = (u: Json): boolean => u.is_restricted === true || u.is_ultra_restricted === true;
  const line = (m: Json, place: string): Resource => ({ id: `${place}:${String(m.ts)}`, name: String(m.text ?? '').replace(/\s+/g, ' ').slice(0, 100) || '(no words)', place, changed: iso(String(m.latest_reply ?? m.ts)) });
  return {
    id: 'slack', label: 'Slack', eachItsOwn: false,
    status: () => (token ? { ready: true, says: 'the company\'s own Slack app' } : { ready: false, says: missing }),
    async places(p) {
      const me = p.contact?.slack, u = me ? await member(me) : undefined;
      if (!me || !u) return [];
      const named = (all: unknown[]): Resource[] => list(all).map((c) => ({ id: String(c.id), name: String(c.name) }));
      // Slack itself says which channels both the person and the app are in, so nothing is asked channel by channel.
      const theirs = named(await all('users.conversations', { user: me, types: 'public_channel,private_channel', exclude_archived: 'true' }, 'channels'));
      if (guest(u)) return theirs;
      const open = named(await all('conversations.list', { types: 'public_channel', exclude_archived: 'true' }, 'channels'));
      return [...theirs, ...open.filter((c) => !theirs.some((t) => t.id === c.id))];
    },
    items: async (place, since) => {
      // A reply changes its thread without a new message in the channel, so older messages are looked at too.
      const found = list(await call('conversations.history', { channel: place, limit: '200' }).then((r) => r.messages)).filter((m) => m.type === 'message' && !m.subtype).map((m) => line(m, place));
      return since === undefined ? found : found.filter((m) => Date.parse(m.changed!) > since);
    },
    content: async (id) => {
      const [, channel, ts] = MESSAGE.exec(id) ?? [];
      if (!channel || !ts) throw new Error(`${id} is not a message: write <channel>:<time>, as the list shows it`);
      return list(await all('conversations.replies', { channel, ts }, 'messages')).map((m) => `${String(m.user ?? m.username ?? 'someone')} ${iso(String(m.ts)).slice(0, 16)}: ${String(m.text ?? '')}`).join('\n');
    },
    async mayOpen(p, id) {
      const channel = MESSAGE.exec(id)?.[1] ?? (CHANNEL.test(id) ? id : undefined);
      if (!channel) return { ok: false, why: 'it is not a channel or a message in one' };
      const me = p.contact?.slack;
      if (!me) return { ok: false, why: `nobody said who ${p.id} is in Slack (onecrew company people contact ${p.id} --slack <member id>)` };
      const c = await call('conversations.info', { channel }).then((r) => r.channel as Json, () => undefined);
      if (!c || c.is_im || c.is_mpim) return { ok: false, why: 'the company\'s Slack app is not in it' };
      const u = await member(me);
      if (!u) return { ok: false, why: `${p.id} has no active Slack account` };
      if (!c.is_private && !guest(u)) return { ok: true, why: 'it is a public channel' };
      return (await all('conversations.members', { channel }, 'members')).includes(me) ? { ok: true, why: `${p.id} is in the channel` } : { ok: false, why: `${p.id} is not in the channel` };
    },
    add: async (place, o) => {
      const r = await call('chat.postMessage', { channel: place, text: `${slackText(o.text)}\n\nFrom ${o.by}, sent with OneCrew OS`, unfurl_links: 'false', unfurl_media: 'false' });
      return { id: `${place}:${String(r.ts)}`, name: o.text.slice(0, 100), place, changed: iso(String(r.ts)) };
    },
  };
}
