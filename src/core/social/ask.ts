/**
 * Asking the approvers of a post where they are, and taking the answers they gave there. Who is asked is worked out from
 * the employee registry each time: people who may approve this post and have an id for a service the company connected.
 * An answer from a chat is applied like one typed here, with the same check of who the person is and of the version.
 */
import { join } from 'node:path';
import { employees, type Channel, type Employee } from '../company/people.ts';
import { ASK, type AskService, type PostAskMessage } from '../delivery/post-approval.ts';
import { chatServices, TELL, type ChatService, type Fetch } from '../delivery/services.ts';
import { askOnHub, chatAnswers, hubAddress, settleChatAnswer, type PostsHub } from '../hub/client.ts';
import type { Http } from '../hub/signin.ts';
import { workspaceName } from '../hub/report.ts';
import { dataHome } from '../paths.ts';
import type { SecretStore } from '../storage/types.ts';
import { secretNamed, secretStore } from '../storage/vault.ts';
import { approvePost, askForChange, mayAnswer, planFor, rejectPost, type Desk } from './approval.ts';
import { socialSettings } from './settings.ts';
import { visibilityNotes } from './visibility.ts';
import { latest, type Plan } from './types.ts';

/** A chat service's secret, from the environment or this computer's secret store. */
const secretOf = (d: AskDesk, name: string): string | undefined => secretNamed(name, d.env ?? process.env, () => d.secrets ?? secretStore(d.home ?? dataHome(), d.env));

export interface AskDesk extends Desk { secrets?: SecretStore; fetch?: Fetch; hub?: Http; env?: NodeJS.ProcessEnv }

const postsHub = (d: AskDesk, url: string): PostsHub => ({ url, home: d.home ?? dataHome(), secrets: d.secrets ?? secretStore(d.home ?? dataHome(), d.env), ...(d.hub ? { http: d.hub } : {}) });

/** The people who may approve a post, by asking the same rule their answer is checked with. */
export function approversOf(root: string, plan: Plan | undefined): Employee[] {
  const two = socialSettings(root).approvers === 2;
  return employees(root).filter((e) => { if (two && e.id === plan?.owner) return false; try { mayAnswer(root, plan, { id: e.id }); return true; } catch { return false; } });
}

/** The connected services whose buttons can answer a post. */
const servicesFor = (root: string): [AskService, ChatService][] => Object.entries(chatServices(root)).filter(([ch]) => ch in ASK) as [AskService, ChatService][];

const inWords = (t: number): string => new Date(t).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' });
const MAX_TRIES = 5;

/** Sends the post to each approver not asked about this version yet. A service that fails is tried again at later ticks. */
export async function askApprovers(d: AskDesk, id: string): Promise<{ asked: string[]; failed: string[] }> {
  const out = { asked: [] as string[], failed: [] as string[] };
  const post = d.store.post(id);
  const v = latest(post);
  const channels = servicesFor(d.root);
  if (post.state !== 'waiting' || !v || !channels.length) return out;
  const plan = planFor(d.store, post);
  const people = approversOf(d.root, plan);
  const todo = people.flatMap((e) => channels.flatMap(([ch, service]) => {
    const to = e.contact?.[ch];
    const before = post.asked?.[`${ch}:${e.id}`];
    return to && !(before?.hash === v.hash && (before.sent || before.tries >= MAX_TRIES)) ? [{ e, ch, service, to, tries: before?.hash === v.hash ? before.tries : 0, invited: before?.hash === v.hash && before.invited === true }] : [];
  }));
  if (!todo.length) return out;
  const home = d.home ?? dataHome();
  const hub = hubAddress(home);
  let key: string | undefined, noKey = '', reachable: string[] = [];
  if (hub) { try { ({ key, reachable } = await askOnHub(postsHub(d, hub), { workspace: workspaceName(d.root), post: id, hash: v.hash, topic: post.topic, approvers: people.map((e) => e.id) })); } catch (e) { noKey = (e as Error).message; } }
  const message: PostAskMessage = {
    topic: post.topic, when: inWords(post.slot), warnings: visibilityNotes(d.root, post), ...(key ? { key } : {}),
    parts: v.variants.map((x) => ({ account: x.account, ...(x.title ? { title: x.title } : {}), text: x.text, media: x.media.map((m) => ({ path: join(d.store.mediaDir, m.file), type: m.type, alt: m.alt, made: m.origin === 'generated' })) })),
    where: `Answer in OneCrew OS: ${hub ? `${hub}/inbox, or ` : ''}onecrew social approve ${id}`,
  };
  for (const { e, ch, service, to, tries, invited } of todo) {
    const open = key !== undefined && reachable.includes(e.id);
    if (invited && !open) continue;
    const secret = secretOf(d, service.secretEnv);
    let error = '', how: 'sent' | 'invited' = 'sent';
    try {
      if (!secret) throw new Error(`its secret ${service.secretEnv} is missing: set it in the environment, or keep it with onecrew social secret set ${service.secretEnv}`);
      how = await ASK[ch]({ to, ask: message, service, secret, open, fetch: d.fetch ?? fetch });
    } catch (x) { error = (x as Error).message; }
    d.store.changePost(id, (p) => ({ ...p, asked: { ...p.asked, [`${ch}:${e.id}`]: { hash: v.hash, tries: tries + 1, ...(error ? {} : { [how]: true }) } } }), d.now(), error ? (tries === 0 ? `not sent to ${e.id} on ${ch}: ${error}` : undefined) : how === 'invited' ? `asked ${e.id} to write on ${ch} first` : `sent to ${e.id} on ${ch}${key ? '' : `, without buttons${noKey ? `: ${noKey}` : ''}`}`);
    (error ? out.failed : out.asked).push(`${e.id} on ${ch}`);
  }
  return out;
}

/** Applies the answers given in chat. Each is checked here again; what became of it goes back to the hub. */
export async function takeAnswers(d: AskDesk): Promise<{ applied: string[]; refused: string[] }> {
  const out = { applied: [] as string[], refused: [] as string[] };
  const home = d.home ?? dataHome();
  const hub = hubAddress(home);
  if (!hub || !servicesFor(d.root).length) return out;
  let waiting: Awaited<ReturnType<typeof chatAnswers>>;
  // Without a live sign-in the answers wait on the hub until there is one.
  try { waiting = await chatAnswers(postsHub(d, hub), workspaceName(d.root)); } catch { return out; }
  for (const { key, post, hash, answer } of waiting) {
    const a = { who: { id: answer.by }, via: answer.via, hash };
    let refused = '';
    try {
      if (answer.action === 'approve') approvePost(d, post, a);
      else if (latest(d.store.post(post))?.hash !== hash) throw new Error(`refused: ${post} changed since you saw it`);
      else if (answer.action === 'change') askForChange(d, post, answer.words ?? '', a);
      else rejectPost(d, post, answer.words ?? '', a);
      out.applied.push(`${post}: ${answer.action} by ${answer.by}`);
    } catch (e) { refused = (e as Error).message; out.refused.push(`${post}: ${refused}`); }
    let state = 'gone';
    try { state = d.store.post(post).state; } catch { /* the post is not here any more */ }
    // WhatsApp shows nothing when a button is pressed, so the computer that applied the answer writes back.
    const ch = answer.via as Channel, service = ch === 'whatsapp' ? chatServices(d.root).whatsapp : undefined, to = employees(d.root).find((e) => e.id === answer.by)?.contact?.[ch];
    const secret = service && secretOf(d, service.secretEnv);
    if (service && to && secret) await TELL[ch]({ to, service, secret, fetch: d.fetch ?? fetch }, refused ? `Not counted: ${refused.replace(/^refused: /, '')}.` : `Done: your answer to ${post} counts (${answer.action}).`).catch(() => undefined);
    await settleChatAnswer(postsHub(d, hub), { key, by: answer.by, outcome: refused ? 'refused' : 'applied', ...(refused ? { detail: refused } : {}), close: state !== 'waiting' }).catch(() => undefined);
  }
  return out;
}
