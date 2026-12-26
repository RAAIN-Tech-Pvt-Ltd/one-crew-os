/**
 * Taking a result where the person wants it: their Inbox, a GitHub issue, a document in the company Drive, or a chat
 * app. Jobs and assistants use the same few lines, on a computer and on a company server. A place that does not take it
 * is told in the Inbox with the reason, so a result is never lost without a word.
 */
import { CHANNELS, employees, type Channel } from '../company/people.ts';
import type { Places } from '../company/preferences.ts';
import { chatServices, LONGEST, TELL, type Fetch } from '../delivery/services.ts';
import { passes } from '../drive/access.ts';
import { DOC } from '../drive/api.ts';
import { driveOf, person } from '../drive/cli.ts';
import { withhold } from '../knowledge/index.ts';
import type { SecretStore } from '../storage/types.ts';
import { secretNamed, secretStore } from '../storage/vault.ts';

export interface Result { /** `job:nightly` or `role:ceo`. */ of: string; title: string; lines: string[]; at: number; /** There is something to look at: it did something, or it failed. */ found: boolean }
export interface Hands {
  inbox: (title: string, lines: string[]) => void;
  /** Opens the issue as the person may, and says where it is. */
  issue: (repo: string, title: string, body: string) => Promise<string> | string;
  drive: (folder: string, name: string, text: string) => Promise<string>;
  chat: (app: Channel, text: string) => Promise<string>;
}
export const CHAT_NAMES: Record<Channel, string> = { slack: 'Slack', teams: 'Microsoft Teams', telegram: 'Telegram', whatsapp: 'WhatsApp', discord: 'Discord' };
const stamp = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ');
export const plain = (r: Pick<Result, 'title' | 'lines'>): string => withhold([r.title, '', ...r.lines].join('\n')).text.trim();

/** Hands one result over and says what was done with it, a line for each place. */
export async function handOver(to: Places, r: Result, h: Hands): Promise<string[]> {
  if (!r.found && !to.always) return [];
  const text = plain(r), done: string[] = [], failed: string[] = [];
  const go = async (what: string, f: () => Promise<string> | string): Promise<void> => { try { done.push(await f()); } catch (e) { failed.push(`${what}: ${(e as Error).message.split('\n')[0]!.slice(0, 300)}`); } };
  if (to.repo) await go(`An issue in ${to.repo}`, () => h.issue(to.repo!, r.title, text));
  if (to.folder) await go('Google Drive', () => h.drive(to.folder!, `${r.title} ${stamp(r.at)}`, text));
  for (const app of to.apps ?? []) await go(CHAT_NAMES[app], () => h.chat(app, text));
  if (to.inbox !== false || failed.length) h.inbox(r.title, [...withhold(r.lines.join('\n')).text.split('\n'), ...done, ...failed.map((f) => `Not delivered to ${f}`)].filter((l) => l.trim()));
  return [...done, ...failed.map((f) => `Not delivered to ${f}`)];
}

export interface Desk { root: string; home: string; who: string | undefined; env?: NodeJS.ProcessEnv; secrets?: SecretStore; fetch?: Fetch }
/** The company Drive and one person's chat apps; both need to know which employee it is for. */
export const companyHands = (d: Desk): Pick<Hands, 'drive' | 'chat'> => ({
  drive: async (folder, name, text) => {
    const drive = driveOf(d.root, d.env), entry = drive?.layout.find((e) => e.key === folder), at = drive?.config.folders[folder];
    if (!drive || !entry || !at) throw new Error('that folder is not set up in the company Drive');
    if (!d.who) throw new Error('OneCrew OS does not know which employee you are here: sign in to GitHub with the account the company registered');
    const p = person(d.root, d.who);
    if (!passes(entry.write, p, entry.key.split('/').pop())) throw new Error(`${entry.name} is not a folder ${p.id} may write to`);
    const f = await drive.api.create(at, name.replace(/[\\/]/g, '-').slice(0, 150), DOC, { text, type: 'text/plain' });
    return `Written to ${entry.name} in Google Drive${f.webViewLink ? `: ${f.webViewLink}` : ''}`;
  },
  chat: async (app, text) => {
    const service = chatServices(d.root)[app], to = employees(d.root).find((e) => e.id === d.who && e.status === 'active')?.contact?.[app];
    if (!service) throw new Error('it is not connected');
    if (!to) throw new Error('you are not linked there yet: press Link me on the Connections page');
    const secret = secretNamed(service.secretEnv, d.env ?? process.env, () => d.secrets ?? secretStore(d.home, d.env));
    if (!secret) throw new Error('its sign-in is missing: connect it again');
    const most = LONGEST[app] - 40;
    await TELL[app]({ to, service, secret, fetch: d.fetch ?? fetch }, text.length > most ? `${text.slice(0, most)}\n(The rest is in OneCrew OS)` : text);
    return `Sent to you on ${CHAT_NAMES[app]}`;
  },
});

export interface Choice { value: string; label: string }
/** Where this person may send a result: folders they may write to, and the chat apps that know them. */
export function choices(root: string, who: string | undefined): { folders: Choice[]; apps: Choice[] } {
  const e = employees(root).find((x) => x.id === who && x.status === 'active');
  if (!e) return { folders: [], apps: [] };
  const drive = driveOf(root), services = chatServices(root);
  const readers = (r: { everyone?: boolean; departments?: string[] }): string => (r.everyone ? 'everyone in the company can read it' : r.departments?.length ? `read by ${r.departments.join(', ')}` : 'read by a few people');
  return {
    folders: (drive?.layout ?? []).filter((x) => drive!.config.folders[x.key] && passes(x.write, e, x.key.split('/').pop())).map((x) => ({ value: x.key, label: `${x.name} (${readers(x.read)})` })),
    apps: CHANNELS.filter((c) => services[c] && e.contact?.[c]).map((c) => ({ value: c, label: CHAT_NAMES[c] })),
  };
}

/** `inbox,github:<owner/name>,drive:<folder>,slack`, as a command takes it. */
export function parsePlaces(t: string): Record<string, unknown> {
  const out: Record<string, unknown> = { inbox: false }, apps: string[] = [];
  for (const w of t.split(',').map((x) => x.trim()).filter(Boolean)) {
    if (w === 'inbox') out.inbox = true;
    else if (w === 'always') out.always = true;
    else if (w.startsWith('github:')) out.repo = w.slice(7);
    else if (w.startsWith('drive:')) out.folder = w.slice(6);
    else if ((CHANNELS as readonly string[]).includes(w)) apps.push(w);
    else throw new Error(`'${w}' is not a place: use inbox, github:<owner/name>, drive:<folder>, ${CHANNELS.join(', ')}, and always to hear of a run that found nothing`);
  }
  return apps.length ? { ...out, apps } : out;
}
export const placeWords = (p: Places | undefined): string => [p?.inbox !== false ? 'your Inbox' : '', p?.repo ? `an issue in ${p.repo}` : '', p?.folder ? `Google Drive (${p.folder})` : '', ...(p?.apps ?? []).map((a) => CHAT_NAMES[a])].filter(Boolean).join(', ');
