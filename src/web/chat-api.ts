/** The chat's reads and writes for one person, the same on their own computer and on a company server. */
import type { ChatService } from '../core/chat/service.ts';
import type { WebAction } from './server.ts';

/** Shorter than the time a computer that shows a company server's pages waits for an answer. */
const HOLD_MS = 12_000;
const word = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export function chatApi(chat: ChatService, who: () => string | undefined): { read: (q: URLSearchParams) => object; follow: (q: URLSearchParams) => Promise<object>; source: (q: URLSearchParams) => object; actions: Record<string, WebAction> } {
  const count = (q: URLSearchParams, n: string): number => Math.max(0, Math.trunc(Number(q.get(n)) || 0));
  return {
    // `talk` names a conversation, `new` one not begun yet; without it the latest is shown.
    read: (q) => {
      const me = who();
      chat.ahead(me);
      const talks = chat.talks(me), asked = word(q.get('talk')), talk = asked === 'new' ? undefined : talks.some((t) => t.id === asked) ? asked : talks[0]?.id;
      return { ...(talk ? { talk } : {}), talks, messages: talk ? chat.view(me, talk) : [], assistants: chat.assistants() };
    },
    follow: (q) => chat.follow(who(), q.get('id') ?? '', { rev: count(q, 'rev'), gen: count(q, 'gen'), have: count(q, 'have') }, HOLD_MS),
    source: (q) => chat.source(who(), q.get('id') ?? '', q.get('n') ?? ''),
    actions: {
      'chat-ask': { run: (b) => { const talk = word(b.talk), instead = word(b.instead), r = chat.ask(who(), b.question, word(b.as), { ...(talk ? { talk } : {}), ...(instead ? { instead } : {}) }); void r.done; return { id: r.id, talk: r.talk, state: r.state }; } },
      'chat-stop': { run: (b) => { chat.stop(who(), word(b.id) ?? ''); return { said: 'Stopped.' }; } },
      'chat-clear': { run: (b) => { const talk = word(b.talk); chat.clear(who(), talk); return { said: talk ? 'The conversation is deleted.' : 'All conversations are deleted.' }; } },
    },
  };
}
