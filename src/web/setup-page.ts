/**
 * The Setup page's data and actions: the same `runSetup` the terminal runs, held as a conversation by `SetupSession`.
 * Each answer goes to the question setup is asking; nothing here knows what any step is.
 */
import { SetupSession } from '../core/setup-session.ts';
import type { SetupSessionOptions } from '../core/setup-session.ts';
import type { WebAction } from './server.ts';

export function setupPageApi(o: SetupSessionOptions): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction>; session: SetupSession } {
  const session = new SetupSession(o);
  const text = (b: Record<string, unknown>, k: string): string => { const v = b[k]; if (v !== undefined && typeof v !== 'string') throw new Error(`${k} must be text`); return v ?? ''; };
  return {
    session,
    endpoints: { setup: () => session.view() },
    actions: {
      'setup-start': {
        run: async (b) => {
          const scope = text(b, 'scope');
          if (scope && scope !== 'repository' && scope !== 'company') throw new Error('scope is repository or company');
          session.start({ ...(scope ? { scope: scope as 'repository' | 'company' } : {}), yes: b.yes === true });
          return session.settled();
        },
      },
      'setup-answer': {
        run: async (b) => {
          session.answer(text(b, 'answer'), typeof b.seq === 'number' ? b.seq : undefined);
          return session.settled();
        },
      },
      'setup-cancel': {
        run: async () => { session.cancel(); return session.settled(2000); },
      },
    },
  };
}
