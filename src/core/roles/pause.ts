/**
 * Pausing what keeps coming back. A person who cannot act on a finding now pauses it, or everything like it, for a time
 * or until they resume it. The assistants keep looking and the record keeps growing, but nothing that a pause covers
 * reaches the Inbox, another role or a chat app. What is more severe than it was when it was paused still comes through.
 * When a pause ends, what it held is in the Inbox again. Approvals, posts, messages and questions are never paused.
 */
import { SEVERITIES, type Severity } from './severity.ts';
import type { Finding, Item } from './store.ts';

export const PAUSE_SCOPES = ['same', 'target', 'kind', 'place'] as const;
/** `same`: this kind about this thing. `target`: this kind in the same repository. `kind`: this kind anywhere. `place`: everything about the repository. */
export type PauseScope = (typeof PAUSE_SCOPES)[number];

export interface Pause {
  id: string;
  /** The kind of finding, such as pipeline-broken; none covers every kind. */
  kind?: string;
  /** What it is about; none covers everything. */
  target?: string;
  /** Only that very thing, not what is in it. */
  exact?: boolean;
  /** A note without a finding, such as a job's result: the same title from the same assistant. */
  note?: { role: string; title: string };
  /** The most severe it was; anything above comes through. */
  severity: Severity;
  at: number; by?: string;
  /** When it ends by itself; none lasts until it is resumed. */
  until?: number;
  /** How many times something was kept out of the Inbox. */
  held: number;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const REPO = /^[\w.-]+\/[\w.-]+$/;

/** The repository a finding is about: `owner/name` before a `#12` or `:path`, or the whole subject when its evidence says it is one. */
export function placeOf(f: Pick<Finding, 'subject' | 'evidence' | 'proposal'>): string | undefined {
  const s = f.subject.trim(), at = s.search(/[#:]/);
  if (at > 0) return REPO.test(s.slice(0, at)) ? s.slice(0, at) : undefined;
  const known = f.proposal?.repo === s || f.evidence.some((e) => e.ref.toLowerCase().includes(`github.com/${s.toLowerCase()}/`));
  return REPO.test(s) && known ? s : undefined;
}

const within = (target: string, subject: string): boolean => same(target, subject) || ['#', ':'].some((c) => subject.trim().toLowerCase().startsWith(target.trim().toLowerCase() + c));
const rank = (s: Severity): number => SEVERITIES.indexOf(s);

export const covers = (p: Pause, o: { finding?: Pick<Finding, 'subject' | 'kind'>; role: string; title: string; severity: Severity }): boolean => {
  if (rank(o.severity) > rank(p.severity)) return false;
  if (p.note) return !o.finding && p.note.role === o.role && same(p.note.title, o.title);
  if (!o.finding || (p.kind !== undefined && !same(p.kind, o.finding.kind))) return false;
  return p.target === undefined || (p.exact ? same(p.target, o.finding.subject) : within(p.target, o.finding.subject));
};

/** Items a pause may hold: what an assistant reports. What waits for a person's yes, or was sent by a person, is never held. */
export const pausable = (i: Item): boolean => !i.post && !i.message && i.kind !== 'question' && i.role !== 'person';

const words = (kind: string): string => kind.replace(/[-_]+/g, ' ');

/** What a pause covers, in words. */
export function pauseWords(p: Pick<Pause, 'kind' | 'target' | 'exact' | 'note'>): string {
  if (p.note) return `"${p.note.title}"`;
  if (p.kind === undefined) return `everything about ${p.target}`;
  return `"${words(p.kind)}" ${p.target === undefined ? 'everywhere' : p.exact ? `about ${p.target}` : `anywhere in ${p.target}`}`;
}

/** The pause of that scope for an item, without what every pause has. */
export function pauseFor(scope: PauseScope, item: Item, f: Finding | undefined): Pick<Pause, 'kind' | 'target' | 'exact' | 'note'> | undefined {
  if (!f) return scope === 'same' ? { note: { role: item.role, title: item.title } } : undefined;
  const place = placeOf(f);
  if (scope === 'same') return { kind: f.kind, target: f.subject, exact: true };
  if (scope === 'kind') return { kind: f.kind };
  if (!place) return undefined;
  if (scope === 'place') return { target: place };
  return same(place, f.subject) ? undefined : { kind: f.kind, target: place };
}

/** What a person may choose to pause from an item, narrowest first. */
export const pauseChoices = (item: Item, f: Finding | undefined): { scope: PauseScope; words: string }[] =>
  pausable(item) && !item.to ? PAUSE_SCOPES.flatMap((scope) => { const p = pauseFor(scope, item, f); return p ? [{ scope, words: pauseWords(p) }] : []; }) : [];

const DAY = 86_400_000;
/** How long, from words such as 3d, 1w, 2m or `always`. */
export function pauseLength(text: string): number | undefined {
  if (text === 'always') return undefined;
  const m = /^(\d{1,3})([dwm])$/.exec(text.trim());
  if (!m || Number(m[1]) < 1) throw new Error(`'${text}' is not a time to pause for: use 3d, 1w, 2m or always`);
  return Number(m[1]) * { d: DAY, w: 7 * DAY, m: 30 * DAY }[m[2] as 'd' | 'w' | 'm'];
}
