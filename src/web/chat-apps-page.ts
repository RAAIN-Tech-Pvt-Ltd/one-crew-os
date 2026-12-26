/**
 * The chat apps on the Connections page: Teams, Discord, WhatsApp and Telegram connected with what a person pastes once,
 * and who each person is there. The company server gives this to those who run the company; a person's own computer to
 * its owner. `onecrew message connect` and `onecrew company people contact` do the same in the terminal.
 */
import { CHANNELS, deciding, employees, hasRegistry, setContact, type Channel, type Contact } from '../core/company/people.ts';
import { proveActor } from '../core/company/signin-rule.ts';
import { chatServices, type Fetch } from '../core/delivery/services.ts';
import { chatAppStates, connectChatApp, disconnectChatApp, isChatApp, linkMe, myLinks, teamsPackage, testChat, type ChatApp, type ChatAppsDesk } from '../core/host/chat-apps.ts';
import { ghApi, type GitHubApi } from '../core/roles/github.ts';
import type { WebAction } from './server.ts';

export interface ChatAppsPage { root: string; home: string; /** On a company server: who is signed in. */ me?: string; origin?: string; company?: () => string; fetch?: Fetch; api?: GitHubApi; secrets?: ChatAppsDesk['secrets'] }

export function chatAppsApi(o: ChatAppsPage): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const desk: ChatAppsDesk = { root: o.root, home: o.home, ...(o.origin ? { origin: o.origin } : {}), ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.secrets ? { secrets: o.secrets } : {}) };
  const app = (v: unknown): ChatApp => { if (!isChatApp(v)) throw new Error('choose Teams, Discord, WhatsApp or Telegram'); return v; };
  /** Whose answer a chat message is, and what the company writes with, is for those who run its sign-in. */
  const runs = (b: Record<string, unknown>): string | undefined => {
    if (!hasRegistry(o.root)) return undefined;
    const by = o.me ?? proveActor(o.root, typeof b.by === 'string' && b.by ? b.by : 'me', o.api ?? ghApi), a = deciding(o.root, by);
    if (!['company_owner', 'system_administrator'].includes(a.authority)) throw new Error(`refused: this is for a company owner or system administrator; ${a.employee.id} is ${a.authority}`);
    return a.employee.id;
  };
  return {
    endpoints: {
      'chat-links': () => ({ apps: o.me ? myLinks(desk, o.me) : [] }),
      'chat-apps': () => {
        const pack = o.origin ? teamsPackage(o.root, o.origin, o.company?.() ?? '') : undefined;
        return {
          apps: chatAppStates(desk), ...(o.origin ? { origin: o.origin } : {}), ...(pack ? { teamsApp: pack.toString('base64') } : {}),
          connected: Object.keys(chatServices(o.root)),
          people: employees(o.root).filter((e) => e.status === 'active').map((e) => ({ id: e.id, contact: e.contact ?? {} })),
        };
      },
    },
    actions: {
      // Everyone links themselves: the code goes to the person signed in, and the service says who sent it.
      'chat-link': { run: (b) => { if (!o.me) throw new Error('link yourself on the company server'); return linkMe(desk, app(b.app), o.me, Date.now()); } },
      'chat-app-connect': { confirm: true, run: async (b) => { runs(b); return { said: await connectChatApp(desk, app(b.app), b) }; } },
      'chat-app-remove': { confirm: true, run: async (b) => { runs(b); return { said: await disconnectChatApp(desk, app(b.app)) }; } },
      'chat-app-test': { run: async (b) => {
        const ch = CHANNELS.find((c) => c === b.app), who = runs(b);
        if (!ch) throw new Error('choose a chat app');
        if (!who) throw new Error('add yourself on the People page first, so that it is known who you are there');
        return { said: await testChat(desk, ch, who) };
      } },
      'people-contact': { run: (b) => {
        runs(b);
        const given = Object.fromEntries(CHANNELS.flatMap((c: Channel) => (typeof b[c] === 'string' ? [[c, (b[c] as string).trim()]] : []))) as Contact, id = String(b.id ?? '');
        if (!Object.keys(given).length) throw new Error('fill in at least one');
        return { said: `${setContact(o.root, id, given).id} is saved.` };
      } },
    },
  };
}
