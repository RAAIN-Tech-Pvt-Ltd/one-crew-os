/**
 * What a person makes of an Inbox item: a GitHub issue, a document in a repository, a document in the company Drive, or
 * a message to themselves in a chat app. An assistant may have proposed it, and the person may change every word of it or
 * make something else instead. Each is handed over once, and the item says where it went.
 */
import { createHash } from 'node:crypto';
import { CHANNELS, type Channel } from '../company/people.ts';
import { CHAT_NAMES } from '../results/places.ts';
import { withhold } from '../knowledge/index.ts';
import { documentText, writeRepoDoc } from './documents.ts';
import { DEFAULT_MAPPING, fileIssue, issueText, seenAgain, type GitHubApi } from './github.ts';
import type { Output, RoleSettings } from './pack.ts';
import { ISSUE_TYPES, type Finding, type IssueType, type Item } from './store.ts';

export const MAKES = ['issue', 'document', 'drive', 'chat'] as const;
export interface Draft {
  to: (typeof MAKES)[number];
  /** For an issue or a document in a repository, as owner/name. */
  repo?: string;
  /** For a Drive document: a folder of the company Drive. */
  folder?: string;
  /** For a message: the chat app. */
  app?: Channel;
  type?: IssueType;
  title: string;
  text: string;
}
export interface Made { ref: string; url?: string; note: string }
/** How the things outside this computer are reached, as the person who asks. */
export interface Hands { api: GitHubApi; drive: (folder: string, name: string, text: string) => Promise<string>; chat: (app: Channel, text: string) => Promise<string> }

const FROM: Partial<Record<Output, Draft['to']>> = { 'github-issue': 'issue', 'repo-doc': 'document', 'drive-doc': 'drive', message: 'chat' };
export const OUTPUT_OF: Record<Draft['to'], Output> = { issue: 'github-issue', document: 'repo-doc', drive: 'drive-doc', chat: 'message' };
export const isDraft = (o: Output | undefined): boolean => o !== undefined && FROM[o] !== undefined;

const REPO = /^[\w.-]+\/[\w.-]+$/;
const found = (it: Item, f: Finding | undefined): string => [f?.detail, ...(it.text ?? []), f?.evidence.length ? `Evidence:\n${f.evidence.map((e) => `- ${e.source}: ${e.ref}`).join('\n')}` : ''].filter((x) => x?.trim()).join('\n\n') || it.title;

/** What is offered to make of an item: what its assistant proposed, or an issue with what the item says. */
export function draftOf(it: Item, f: Finding | undefined, settings: RoleSettings): Draft {
  const p = f?.proposal, to = p && FROM[p.output];
  if (!f || !p || !to) return { to: 'issue', title: it.title.slice(0, 200), text: found(it, f), ...(settings.repositories?.length === 1 ? { repo: settings.repositories[0]! } : {}) };
  let text = '';
  // A form with a heading nobody filled is left to the person: they get what was found instead, to finish by hand.
  try { text = to === 'issue' && f.output?.kind === 'github-issue' ? seenAgain(f) : to === 'issue' ? issueText(f, (p.repo && settings.issues?.[p.repo]) || DEFAULT_MAPPING) : documentText(f).split('\n').slice(2).join('\n').trim(); } catch { text = found(it, f); }
  return { to, title: p.title, text, ...(p.repo ? { repo: p.repo } : {}), ...(p.type ? { type: p.type } : {}) };
}

/** The draft with what the person changed, checked. */
export function settled(base: Draft, change: Partial<Record<keyof Draft, unknown>>): Draft {
  const say = (k: keyof Draft): string | undefined => (typeof change[k] === 'string' ? (change[k] as string).trim() : undefined);
  const to = say('to') ?? base.to;
  if (!(MAKES as readonly string[]).includes(to)) throw new Error(`choose what to make: ${MAKES.join(', ')}`);
  const title = (say('title') ?? base.title).replace(/\s+/g, ' ').slice(0, 200), text = say('text') ?? base.text, type = say('type') ?? base.type, app = say('app') ?? base.app, repo = say('repo') ?? base.repo, folder = say('folder') ?? base.folder;
  if (!title) throw new Error('a title is required');
  if (!text) throw new Error('it has no text');
  if (type && !(ISSUE_TYPES as readonly string[]).includes(type)) throw new Error(`an issue is one of: ${ISSUE_TYPES.join(', ')}`);
  if ((to === 'issue' || to === 'document') && !REPO.test(repo ?? '')) throw new Error('choose the repository it goes to');
  if (to === 'drive' && !folder) throw new Error('choose the Google Drive folder it goes to');
  if (to === 'chat' && !(CHANNELS as readonly string[]).includes(app ?? '')) throw new Error('choose the chat app it is sent in');
  const hidden = withhold(`${title}\n${text}`).count;
  if (hidden) throw new Error('that looks like it holds a secret; take it out first');
  return { to: to as Draft['to'], title, text, ...(repo ? { repo } : {}), ...(folder ? { folder } : {}), ...(app ? { app: app as Channel } : {}), ...(type ? { type: type as IssueType } : {}) };
}

/** An item without a finding, such as a report, stands for itself, so making the same thing of it twice is seen too. */
export const findingOf = (it: Item, f: Finding | undefined): Finding => f ?? {
  id: it.id, fingerprint: createHash('sha256').update(`${it.id} ${it.createdAt} ${it.title}`).digest('hex').slice(0, 16), role: it.role, subject: it.title, kind: it.kind, title: it.title, detail: '', evidence: [],
  severity: it.severity, confidence: 1, status: 'new', firstSeen: it.createdAt, lastSeen: it.updatedAt, seen: 1, history: [],
};

const linkIn = (said: string): { url?: string; note: string } => { const url = /:?\s*(https:\/\/\S+)$/.exec(said); return url ? { url: url[1]!, note: said.slice(0, url.index).trim() } : { note: said }; };

/** Makes it, as the person asked, and says what was made and where it is. */
export async function make(d: Draft, f: Finding, h: Hands, o: { folder?: string; settings: RoleSettings }): Promise<Made> {
  if (d.to === 'issue') return fileIssue(h.api, f, { repo: d.repo!, title: d.title, text: d.text, ...(d.type ? { type: d.type } : {}) }, o.settings.issues?.[d.repo!] ?? DEFAULT_MAPPING);
  if (d.to === 'document') return writeRepoDoc(h.api, f, { repo: d.repo!, title: d.title, text: d.text }, o.folder ?? 'docs');
  if (d.to === 'drive') { const r = linkIn(await h.drive(d.folder!, d.title, d.text)); return { ref: `drive:${d.folder}`, ...r }; }
  return { ref: d.app!, note: await h.chat(d.app!, `${d.title}\n\n${d.text}`) };
}

/** What pressing the button does, in one line, before it is pressed. */
export function promise(d: Draft, f?: Finding): string {
  const again = f?.output && isDraft(f.output.kind) ? f.output.ref : undefined;
  if (d.to === 'issue') return again ? `Adds a comment to ${again}, the issue already made of this.` : `Creates ${d.type ? `${/^[aeiou]/.test(d.type) ? 'an' : 'a'} ${d.type}` : 'an issue'} in ${d.repo ?? 'the repository you choose'}: ${d.title}`;
  if (d.to === 'document') return again ? `Updates the document in ${again}.` : `Opens a draft pull request in ${d.repo ?? 'the repository you choose'} that adds the document: ${d.title}`;
  if (d.to === 'drive') return `Writes a Google Drive document: ${d.title}`;
  return `Sends you a message${d.app ? ` on ${CHAT_NAMES[d.app]}` : ' in a chat app'}: ${d.title}`;
}
