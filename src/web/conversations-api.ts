/** A person's own agent conversations on the company server: only ever theirs, as the sign-in says who asks. */
import { conversation } from '../core/agentpane/conversation.ts';
import { dropTalk, talkBy, talksOf } from '../core/host/conversations.ts';
import type { WebAction } from './server.ts';

export function conversationsApi(home: string, me: string): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  return {
    endpoints: {
      'my-conversations': () => ({ conversations: talksOf(home, me) }),
      'my-conversation': (q) => {
        const t = talkBy(home, me, q.get('key') ?? '');
        return { ...t, entries: t.id === 'notes' ? [] : conversation(t.text.split('\n')) };
      },
    },
    actions: {
      'conversation-delete': { confirm: true, run: (b) => {
        if (!dropTalk(home, me, typeof b.key === 'string' ? b.key : '')) throw new Error('it is no longer here');
        return { said: 'Deleted from the server' };
      } },
    },
  };
}
