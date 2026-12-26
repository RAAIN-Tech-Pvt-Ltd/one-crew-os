/** `onecrew history [text]`: every chat with a coding agent about this repository, newest first, outside the screen. */
import { AgentOpsStore } from '../agentops/store.ts';
import type { PaneProvider } from './adapters.ts';
import { accountEnv } from './connect.ts';
import { listOutside } from './external.ts';
import { ago, findChats, heldOutside, listChats } from './history.ts';
import { PaneStore } from './sessions.ts';

const MOST = 40;

export async function historyCommand(args: string[], root: string, out: (t: string) => void, json: boolean, find: typeof listOutside = listOutside): Promise<number> {
  const store = new PaneStore(root);
  const accounts = new AgentOpsStore().accounts().filter((a) => a.enabled);
  const outside = await Promise.all(accounts.map(async (a) => {
    const provider = a.provider as PaneProvider;
    const list = await find(provider, store.root, accountEnv(a.id)).catch(() => []);
    return [a.id, { provider, list: heldOutside(store, list) }] as const;
  }));
  const text = args.join(' ').trim();
  const chats = findChats(listChats(store, new Map(outside)), text);
  if (json) { out(JSON.stringify(chats, null, 2)); return 0; }
  if (!chats.length) {
    out(text ? `No chat holds '${text}' in its title or first request.` : accounts.length ? 'No chats about this repository yet: onecrew agent start <name>' : 'No agent account is connected, so there are no chats to list: onecrew account discover');
    return 0;
  }
  const wide = Math.max(...chats.slice(0, MOST).map((c) => c.account.length));
  for (const c of chats.slice(0, MOST)) out(`${ago(c.at, Date.now()).padEnd(10)} ${c.account.padEnd(wide)}  ${c.title || c.first || '(no title)'}`);
  if (chats.length > MOST) out(`and ${chats.length - MOST} older: add words to find one, or --json for all`);
  out('Open one on the screen: onecrew, then history');
  return 0;
}
