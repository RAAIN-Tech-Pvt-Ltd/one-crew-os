/**
 * Messages from onecrew to a colleague or a team channel (issue 81): a line about a work item, an issue or a finding,
 * sent through the company's own app or bot. The first message to anyone new waits for a person's yes, whoever wrote it;
 * an agent's first message waits in the Inbox. What people answer comes back through the company's hub into the Inbox.
 */
import { join } from 'node:path';
import { employees, hasRegistry, type Channel, type Employee } from '../company/people.ts';
import { config } from '../delivery/router.ts';
import { realSeams } from '../delivery/send.ts';
import { chatServices, LONGEST, TELL, type Fetch } from '../delivery/services.ts';
import { gotReplies, hubAddress, noteOnHub, repliesOnHub, type PostsHub } from '../hub/client.ts';
import { originRepo, secretIn, workspaceName } from '../hub/report.ts';
import type { Http } from '../hub/signin.ts';
import { dataHome, workspacePaths } from '../paths.ts';
import { addNote, RoleStore, type Answerer, type Item } from '../roles/store.ts';
import { readJson, writeJsonAtomic } from '../state.ts';
import type { SecretStore } from '../storage/types.ts';
import { secretNamed, secretStore } from '../storage/vault.ts';
import { storeFor } from '../work/brief.ts';

/** The role whose Inbox items messages are: the one that keeps people in touch. */
export const MESSAGE_ROLE = 'chief-of-staff';
/** Delivery targets that are a place people talk in. */
const PLACES = ['slack', 'teams', 'discord', 'telegram', 'email'];

export interface Sent { id: string; at: number; by: string; agent: boolean; text: string; /** `maya on slack`, or a delivery target's name. */ to: string; key: string; state: 'waiting' | 'sent' | 'failed' | 'rejected'; error?: string; item?: string }
interface Kept { next: number; sent: Sent[]; known: string[] }
export interface MessageDesk { root: string; home?: string; now?: () => number; fetch?: Fetch; hub?: Http; env?: NodeJS.ProcessEnv; secrets?: SecretStore; /** Posts to a delivery target; a test puts its own here. */ post?: (target: string, text: string) => void }

const KEEP = 300;
const file = (d: MessageDesk): string => join(workspacePaths(d.root, d.home).dir, 'messages', 'messages.json');
const read = (d: MessageDesk): Kept => ({ next: 1, sent: [], known: [], ...readJson<Partial<Kept>>(file(d), {}) });
const write = (d: MessageDesk, k: Kept): void => writeJsonAtomic(file(d), { version: 1, ...k, sent: k.sent.slice(-KEEP) }, 0o600);
const now = (d: MessageDesk): number => d.now?.() ?? Date.now();
export const messages = (d: MessageDesk): Sent[] => read(d).sent;
const change = (d: MessageDesk, id: string, o: Partial<Sent>): Sent => { const k = read(d), m = k.sent.find((x) => x.id === id); if (!m) throw new Error(`no message ${id}`); Object.assign(m, o); write(d, k); return m; };

// ---- what it says --------------------------------------------------------------------------------------------------

/** What a message is about, in one line with where to open it: a work item, an Inbox item, an issue or pull request, or an address. */
export function aboutLine(d: MessageDesk, about: string): string {
  if (/^https:\/\/\S+$/.test(about)) return about;
  if (/^W-\d+$/i.test(about)) {
    const it = storeFor(d.root, null).load().items[about.toUpperCase()];
    if (!it) throw new Error(`no work item ${about}`);
    return `${it.id}: ${it.title}${it.pull?.url ?? it.ref ? ` ${it.pull?.url ?? it.ref}` : ''}`;
  }
  if (/^I-\d+$/i.test(about)) {
    const it = new RoleStore(d.root, d.home).items().find((i) => i.id === about.toUpperCase());
    if (!it) throw new Error(`no Inbox item ${about}`);
    // Its title only: the detail and the evidence stay in the Inbox, as with every other message onecrew sends.
    return `${it.id} (${it.severity}): ${it.title}`;
  }
  const n = /^#?(\d+)$/.exec(about)?.[1], repo = n ? originRepo(d.root) : undefined;
  if (n && !repo) throw new Error('this folder has no GitHub repository, so give the whole address');
  if (!n) throw new Error(`'${about}' is not a work item (W-3), an Inbox item (I-0004), an issue or pull request (#12) or an https address`);
  return `https://github.com/${repo}/issues/${n}`;
}

/** The words as they go out. A text that carries a secret is refused, not cut. */
export function compose(d: MessageDesk, text: string, about?: string): string {
  const all = [text.trim(), ...(about ? [aboutLine(d, about)] : [])].filter(Boolean).join('\n');
  if (!all) throw new Error('say something: onecrew message "<text>" --to <who>');
  const found = secretIn(all);
  if (found) throw new Error(`refused: the message carries ${found}`);
  return all;
}

// ---- who it goes to ------------------------------------------------------------------------------------------------

interface Recipient { key: string; label: string; person?: { e: Employee; on: Channel }; target?: string; longest: number }

/** An employee on a service they and the company use, or a delivery target people read. */
export function recipient(d: MessageDesk, to: string, on?: string): Recipient {
  const e = employees(d.root).find((x) => x.id === to);
  if (e && e.status !== 'active') throw new Error(`${to} is ${e.status === 'offboarding' ? 'leaving the company' : 'no longer here'}, so nothing is sent to them`);
  if (e) {
    const services = chatServices(d.root), can = (Object.keys(e.contact ?? {}) as Channel[]).filter((ch) => services[ch]);
    if (on && !can.includes(on as Channel)) throw new Error(`${to} cannot be reached on ${on}: ${services[on as Channel] ? `their ${on} id is not known (onecrew company people contact ${to} --${on} <their id>)` : `${on} is not connected (onecrew message service ${on} --secret-env <NAME>)`}`);
    const ch = (on as Channel | undefined) ?? can[0];
    if (!ch) throw new Error(`${to} has no chat id for a connected service. Connect one with onecrew message service <name> and say who they are there with onecrew company people contact ${to}, or use --open <app>`);
    return { key: `${ch}:${e.id}`, label: `${e.id} on ${ch}`, person: { e, on: ch }, longest: LONGEST[ch] };
  }
  const t = config(d.root).targets.find((x) => x.name === to);
  if (!t) throw new Error(`nobody here is called '${to}': give an employee id, or a delivery target from onecrew deliver targets`);
  if (!PLACES.includes(t.kind)) throw new Error(`${to} is a ${t.kind} target, which nobody reads as a message; use one of ${PLACES.join(', ')}`);
  return { key: `target:${to}`, label: `${to} (${t.kind})`, target: to, longest: t.kind === 'discord' ? LONGEST.discord : 4000 };
}

const signature = (by: string, agent: boolean): string => (agent ? 'Written by an agent, sent with OneCrew OS' : `From ${by}, sent with OneCrew OS`);
const whole = (m: Pick<Sent, 'text' | 'by' | 'agent'>): string => `${m.text}\n\n${signature(m.by, m.agent)}`;

const postsHub = (d: MessageDesk): PostsHub | undefined => {
  const home = d.home ?? dataHome(), url = hubAddress(home);
  return url ? { url, home, secrets: d.secrets ?? secretStore(home, d.env), ...(d.hub ? { http: d.hub } : {}) } : undefined;
};

/** Sends one message that a person agreed to, or that goes to someone they agreed to before. */
async function dispatch(d: MessageDesk, m: Sent): Promise<Sent> {
  try {
    const i = m.key.indexOf(':'), via = m.key.slice(0, i), who = m.key.slice(i + 1);
    const r = via === 'target' ? recipient(d, who) : recipient(d, who, via);
    if (r.target) (d.post ?? ((name, text) => { realSeams(d.root, d.home).send(config(d.root).targets.find((t) => t.name === name)!, text, d.root); }))(r.target, whole(m));
    else {
      const { e, on } = r.person!, service = chatServices(d.root)[on]!, home = d.home ?? dataHome();
      const secret = secretNamed(service.secretEnv, d.env ?? process.env, () => d.secrets ?? secretStore(home, d.env));
      if (!secret) throw new Error(`the secret ${service.secretEnv} is missing: set it in the environment, or keep it with onecrew social secret set ${service.secretEnv}`);
      const h = postsHub(d);
      // Without a hub the message still goes; only an answer cannot come back.
      const open = h ? await noteOnHub(h, { workspace: workspaceName(d.root), message: m.id, to: e.id }).catch(() => false) : false;
      if (on === 'whatsapp' && !open) throw new Error(`WhatsApp lets a company write only to someone who wrote to its number in the last day, and ${e.id} has not; use --open whatsapp to send it yourself`);
      await TELL[on]({ to: e.contact![on]!, service, secret, fetch: d.fetch ?? fetch }, whole(m));
    }
  } catch (e) { return change(d, m.id, { state: 'failed', error: (e as Error).message }); }
  const k = read(d);
  if (!k.known.includes(m.key)) { k.known.push(m.key); write(d, k); }
  return change(d, m.id, { state: 'sent', at: now(d) });
}

export interface Outgoing { text: string; to: string; on?: string; about?: string; by?: string; agent?: boolean; /** A person read it and said yes. */ yes?: boolean }
/** What happened: sent, kept in the Inbox for a person's yes, or only shown because this recipient is new. */
export async function sendMessage(d: MessageDesk, o: Outgoing): Promise<{ is: 'sent' | 'failed' | 'inbox' | 'preview'; label: string; text: string; message?: Sent }> {
  const r = recipient(d, o.to, o.on), agent = o.agent === true;
  if (!agent && !o.by && hasRegistry(d.root)) throw new Error('say who you are: --by <your id>, which the message is signed with');
  const text = compose(d, o.text, o.about), by = o.by ?? 'the person at this computer';
  if (whole({ text, by, agent }).length > r.longest) throw new Error(`that is too long for ${r.label}: ${r.longest} characters at most`);
  const known = read(d).known.includes(r.key);
  if (!known && !agent && !o.yes) return { is: 'preview', label: r.label, text: whole({ text, by, agent }) };
  const k = read(d);
  const m: Sent = { id: `M-${k.next++}`, at: now(d), by, agent, text, to: r.label, key: r.key, state: 'waiting' };
  k.sent.push(m);
  write(d, k);
  if (!known && agent) {
    const item = new RoleStore(d.root, d.home).putReview('message', m.id, { role: MESSAGE_ROLE, title: `An agent asks to write to ${r.label}`, text: ['It is the first message to them. After your yes, later ones go out by themselves.'] }, now(d));
    return { is: 'inbox', label: r.label, text, message: change(d, m.id, { item: item.id }) };
  }
  const done = await dispatch(d, m);
  return { is: done.state === 'sent' ? 'sent' : 'failed', label: r.label, text, message: done };
}

// ---- the Inbox -----------------------------------------------------------------------------------------------------

/** What approving a waiting message would send. */
export const messageLines = (d: MessageDesk, id: string): string[] => { const m = messages(d).find((x) => x.id === id); return m ? [`would send to ${m.to}:`, '', ...whole(m).split('\n')] : []; };

export async function answerMessage(d: MessageDesk, it: Item, yes: boolean, o: { who?: Answerer; reason?: string } = {}): Promise<Item> {
  const m = messages(d).find((x) => x.id === it.message);
  if (!m || (m.state !== 'waiting' && m.state !== 'failed')) throw new Error(`${it.id} is already answered`);
  const reason = o.reason?.trim();
  if (!yes && !reason) throw new Error('say why, so the agent does not ask again');
  const done = yes ? await dispatch(d, m) : change(d, m.id, { state: 'rejected' });
  const store = new RoleStore(d.root, d.home), by = o.who ? { by: o.who.by, ...(o.who.authority ? { authority: o.who.authority } : {}) } : {};
  store.settleReview(it.id, done.state === 'sent' ? { status: 'done', result: `sent to ${m.to}`, ...by } : done.state === 'failed' ? { status: 'failed', result: done.error!, ...by } : { status: 'rejected', result: 'not sent', reason: reason!, ...by }, now(d));
  if (done.state === 'failed') throw new Error(done.error);
  return store.items().find((i) => i.id === it.id)!;
}

/** Fetches what people answered from the hub into the Inbox. Quiet when there is no hub or nobody is signed in to it. */
export async function takeReplies(d: MessageDesk): Promise<{ from: string; via: string; words: string; message: string }[]> {
  const h = postsHub(d);
  if (!h || !messages(d).some((m) => m.state === 'sent' && !m.key.startsWith('target:'))) return [];
  let waiting: Awaited<ReturnType<typeof repliesOnHub>>;
  try { waiting = await repliesOnHub(h, workspaceName(d.root)); } catch { return []; }
  const store = new RoleStore(d.root, d.home);
  for (const r of waiting) {
    const m = messages(d).find((x) => x.id === r.message);
    addNote(store, MESSAGE_ROLE, `${r.from} answered on ${r.via}: ${r.words.replace(/\s+/g, ' ').slice(0, 80)}`, [r.words, ...(m ? [`Your message ${m.id}: ${m.text.split('\n')[0]!.slice(0, 200)}`] : []), `Answer with: onecrew message "<text>" --to ${r.from}`], now(d));
  }
  if (waiting.length) await gotReplies(h, waiting.map((r) => r.id)).catch(() => undefined);
  return waiting.map(({ from, via, words, message }) => ({ from, via, words, message }));
}
