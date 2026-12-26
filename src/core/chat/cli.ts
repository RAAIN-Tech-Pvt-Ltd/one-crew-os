/** `onecrew chat "<question>"`: the chat of the web app, in the terminal. */
import { signedInEmployee } from '../company/github-org.ts';
import { hasRegistry } from '../company/people.ts';
import { preferences, setWords } from '../company/preferences.ts';
import { dataHome } from '../paths.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { chatAccounts, chatAgent, setChatAgent } from './agent.ts';
import { ChatService, type ChatOptions } from './service.ts';

export const CHAT_HELP = `onecrew chat "<question>"   ask about the company, its records, documents and code; answered from what you may read, by your own coding agent, with the places it used
onecrew chat --as <assistant> "<question>"   ask one of the assistants; it still answers only from what you may read
onecrew chat instructions ["<words>"|none] [--assistant <name>|--jobs]   how the chat answers you, in your own words; for one assistant, or for the agents that run your jobs
onecrew chat history   what you asked and was answered; chat clear forgets it
onecrew chat agent [<account> [--model <name>] [--effort low|medium|high]]   what answers here; chat agent auto leaves the choice to onecrew`;

/** Whose access an answer is limited to on this computer: the employee GitHub vouches for, or nobody in a workspace without a registry. */
export const askerHere = (root: string, api: GitHubApi = ghApi): string | undefined => (hasRegistry(root) ? signedInEmployee(root, api).employee.id : undefined);

export async function chatCommand(args: string[], root: string, out: (t: string) => void, o: Partial<ChatOptions> & { api?: GitHubApi } = {}): Promise<number> {
  const home = o.home ?? dataHome(), chat = new ChatService({ ...o, root, home });
  const flag = (n: string): string | undefined => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  try {
    if (!args.length || args[0] === 'help') { out(CHAT_HELP); return args.length ? 0 : 2; }
    if (args[0] === 'agent') {
      if (args[1]) setChatAgent(root, home, args[1] === 'auto' ? {} : { account: args[1], model: flag('model') ?? '', effort: flag('effort') ?? '' }, false);
      const s = chatAgent(home), can = chatAccounts(root, home, false);
      out(s.account ? `The chat answers with ${[s.account, s.model, s.effort && `${s.effort} thinking`].filter(Boolean).join(', ')}.` : 'The chat uses whichever connected account has room.');
      out(can.length ? `Accounts: ${can.map((a) => a.id).join(', ')}` : 'No account is connected: onecrew account add claude --here');
      return 0;
    }
    const who = askerHere(root, o.api);
    if (args[0] === 'instructions') {
      const role = flag('assistant'), jobs = args.includes('--jobs'), rest = args.slice(1).filter((a, i, l) => !a.startsWith('--') && l[i - 1] !== '--assistant').join(' ').trim();
      if (role && !chat.assistants().some((a) => a.name === role)) throw new Error(`there is no assistant '${role}': ${chat.assistants().map((a) => a.name).join(', ')}`);
      // Kept for this computer, whoever GitHub says is at it: it is one person's own.
      if (rest) { const w = rest === 'none' ? '' : rest; setWords(home, undefined, role ? { role: { name: role, words: w } } : jobs ? { agents: w } : { chat: w }); }
      const p = preferences(home, undefined), now = role ? p.roles?.[role] : jobs ? p.agents : p.chat;
      out(now ? `${role ? `The assistant ${role}` : jobs ? 'The agents that run your jobs' : 'The chat'} is told: ${now}` : 'Nothing of your own is set.');
      return 0;
    }
    if (args[0] === 'clear' && args.length === 1) { chat.clear(who); out('The conversation is cleared.'); return 0; }
    if (args[0] === 'history' && args.length === 1) { const past = chat.view(who); if (!past.length) out('Nothing asked yet: onecrew chat "<question>"'); for (const e of past) out(`> ${e.question}\n${e.answer ?? '(no answer yet)'}\n`); return 0; }
    const as = flag('as'), r = chat.ask(who, args.filter((a, i) => !(as && (a === '--as' || args[i - 1] === '--as'))).join(' '), as);
    await r.done;
    const e = chat.view(who).find((x) => x.id === r.id)!;
    out(e.answer ?? '');
    if (e.sources?.length) out(`\nFrom:\n${e.sources.map((s) => `- ${s}`).join('\n')}`);
    for (const n of e.notes ?? []) out(`Not read: ${n}`);
    return e.state === 'answered' ? 0 : 1;
  } catch (e) { out((e as Error).message); return 1; }
}
