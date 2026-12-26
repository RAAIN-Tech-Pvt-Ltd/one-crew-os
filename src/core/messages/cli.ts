/** `onecrew message`: a line to a colleague or a channel, without leaving the work. */
import { CHANNELS, employees, type Channel } from '../company/people.ts';
import { proveActor } from '../company/signin-rule.ts';
import { chatServices, setChatService, type ChatService } from '../delivery/services.ts';
import { CHAT_APPS, connectChatApp, disconnectChatApp, isChatApp } from '../host/chat-apps.ts';
import { parseFlags } from '../flags.ts';
import { dataHome } from '../paths.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { openAddress } from '../social/loopback.ts';
import { compose, messages, sendMessage, takeReplies, type MessageDesk } from './messages.ts';
import { APPS, appLink, type App } from './open.ts';

export const MESSAGE_HELP = `onecrew message "<text>" --to <who> [--about <what>]   write to a colleague (an employee id) or a channel (a delivery target)
      --about        W-3 a work item, I-0004 an Inbox item, #12 an issue or pull request, or an https address
      --on <service> ${CHANNELS.join(', ')}; without it, the first one they can be reached on
      --by <id>      who you are, which the message is signed with
      --yes          the first message to anyone new is shown first and goes out with this
onecrew message "<text>" --open <app> [--to <who>] [--about <what>]   open ${APPS.join(', ')} with the words in it, and send it yourself
onecrew message list           what was sent, and what waits for a yes in the Inbox
onecrew message replies        fetch what people answered into the Inbox (the schedule does this too)
onecrew message services       the chat services the company connected
onecrew message service <name> --secret-env <NAME> [--app-id <id> --tenant-id <id>] [--phone-id <id> [--template <name> --lang <code>]]
onecrew message service <name> --remove
onecrew message connect <discord|telegram|whatsapp|teams>   try what its own page gave you and connect it: --token-env <NAME>, and for
      whatsapp --app-id <id> --app-secret-env <NAME> [--number <+number>], for teams --app-id <id> --tenant-id <id>
onecrew message disconnect <name>`;

export interface MessageIO extends Omit<MessageDesk, 'root'> { out: (t: string) => void; open?: (url: string) => void; copy?: (text: string) => Promise<unknown>; api?: GitHubApi }

export async function messageCommand(args: string[], root: string, io: MessageIO): Promise<number> {
  const { out } = io, env = io.env ?? process.env;
  try {
    const f = parseFlags(args, ['yes', 'remove', 'help']);
    const [first, name] = f.pos;
    if (!first || first === 'help' || f.has('help')) { out(MESSAGE_HELP); return first || f.has('help') ? 0 : 2; }
    if (first === 'list' && f.pos.length === 1) {
      const all = messages({ ...io, root }).slice(-30).reverse();
      for (const m of all) out(`${m.id.padEnd(6)} ${m.state.padEnd(8)} ${m.to.padEnd(24)} ${m.text.split('\n')[0]!.slice(0, 80)}${m.error ? `  (${m.error})` : m.state === 'waiting' && m.item ? `  (onecrew inbox show ${m.item})` : ''}`);
      if (!all.length) out('No messages yet: onecrew message "<text>" --to <who>');
      return 0;
    }
    if (first === 'replies' && f.pos.length === 1) {
      const got = await takeReplies({ ...io, root });
      for (const r of got) out(`${r.from} on ${r.via}: ${r.words}`);
      out(got.length ? `${got.length === 1 ? 'It is' : 'They are'} in the Inbox.` : 'No new replies. They come through the company\'s hub: onecrew hub help.');
      return 0;
    }
    if (first === 'services' && f.pos.length === 1) {
      const all = Object.entries(chatServices(root));
      for (const [ch, s] of all) out(`${ch.padEnd(10)} secret ${s.secretEnv}`);
      if (!all.length) out('No chat service is connected. onecrew message service slack --secret-env SLACK_BOT_TOKEN connects one; the steps are in the messages guide.');
      return 0;
    }
    if (first === 'connect' || first === 'disconnect') {
      if (!isChatApp(name)) throw new Error(`name one of ${CHAT_APPS.join(', ')}; Slack is connected on the company server's Connections page`);
      if (env.CLAUDECODE || env.ONECREW_AGENT) throw new Error('refused: a person connects a chat service; run this yourself, in a terminal');
      const desk = { root, home: io.home ?? dataHome(), env, ...(io.fetch ? { fetch: io.fetch } : {}), ...(io.secrets ? { secrets: io.secrets } : {}) };
      if (first === 'disconnect') { out(await disconnectChatApp(desk, name)); return 0; }
      // Read from the environment, so that no secret is in the shell's history.
      const from = (flag: string): string => { const v = f.one(flag); if (!v) throw new Error(`--${flag} names the environment variable that holds it, never the value`); const s = env[v]?.trim(); if (!s) throw new Error(`the environment variable ${v} is empty`); return s; };
      const token = from('token-env');
      out(await connectChatApp(desk, name, { token, secret: token, ...(name === 'whatsapp' ? { appSecret: from('app-secret-env') } : {}), appId: f.one('app-id'), tenantId: f.one('tenant-id'), number: f.one('number'), account: f.one('account') }));
      return 0;
    }
    if (first === 'service') {
      if (!(CHANNELS as readonly string[]).includes(name ?? '')) throw new Error(`name one of ${CHANNELS.join(', ')}`);
      if (env.CLAUDECODE || env.ONECREW_AGENT) throw new Error('refused: a person connects a chat service; run this yourself, in a terminal');
      const given = Object.fromEntries(Object.entries({ secretEnv: 'secret-env', appId: 'app-id', tenantId: 'tenant-id', phoneId: 'phone-id', template: 'template', lang: 'lang' }).flatMap(([k, flag]) => (f.one(flag) ? [[k, f.one(flag)!]] : [])));
      setChatService(root, name as Channel, f.has('remove') ? undefined : given as unknown as ChatService);
      out(f.has('remove') ? `${name} is not connected any more.` : `${name} is connected. Keep its secret with: onecrew social secret set ${given.secretEnv}`);
      return 0;
    }
    if (f.pos.length > 1) throw new Error('put the text in quotes: onecrew message "<text>" --to <who>');
    const app = f.one('open'), to = f.one('to'), about = f.one('about'), agent = !!(env.CLAUDECODE || env.ONECREW_AGENT);
    if (app !== undefined) {
      if (!(APPS as readonly string[]).includes(app)) throw new Error(`--open takes ${APPS.join(', ')}`);
      if (agent) throw new Error('refused: --open puts words in a person\'s own app; an agent uses --to, which asks first');
      const e = employees(root).find((x) => x.id === to), text = compose({ ...io, root }, first, about);
      const { url, paste } = appLink(app as App, text, { ...(e?.email ?? (to?.includes('@') ? to : undefined) ? { email: e?.email ?? to! } : {}), ...(e?.contact?.whatsapp ?? (to && /^\+\d+$/.test(to) ? to : undefined) ? { phone: e?.contact?.whatsapp ?? to! } : {}) });
      const copied = paste && io.copy ? await io.copy(text).then(() => true, () => false) : false;
      if (paste) out(copied ? `The words are on your clipboard: paste them in ${app}.` : `${app} takes no words from outside, so copy them:\n\n${text}\n`);
      (io.open ?? openAddress)(url);
      out(`Opened ${app}. Nothing is sent until you press Send there.`);
      return 0;
    }
    if (!to) throw new Error('say who it is for: --to <employee id or delivery target>, or --open <app> to send it yourself');
    const by = proveActor(root, f.one('by'), io.api ?? ghApi);
    const r = await sendMessage({ ...io, root }, { text: first, to, agent, ...(f.one('on') ? { on: f.one('on')! } : {}), ...(about ? { about } : {}), ...(by ? { by } : {}), ...(f.has('yes') ? { yes: true } : {}) });
    if (r.is === 'preview') { out(`To ${r.label}, for the first time:\n\n${r.text}\n\nNothing was sent. To send it, add --yes.`); return 0; }
    if (r.is === 'inbox') { out(`${r.message!.id} waits for a person's yes in the Inbox (${r.message!.item}): it is the first message to ${r.label}.`); return 0; }
    if (r.is === 'failed') { out(`Not sent to ${r.label}: ${r.message!.error}`); return 1; }
    out(`${r.message!.id} sent to ${r.label}.`);
    return 0;
  } catch (e) { out((e as Error).message); return 1; }
}
