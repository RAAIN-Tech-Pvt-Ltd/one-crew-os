/**
 * What company posting is made of (.docs/social-publishing-plan.md): a plan says what to post about, from which sources,
 * to which accounts and when; each slot of a plan gets one post, with a variant per account; a person with the authority
 * approves an exact version of it; the publisher puts that version on each account and records where it went.
 */
export const PLATFORMS = ['linkedin', 'x', 'facebook', 'instagram', 'youtube', 'tiktok'] as const;
export type Platform = (typeof PLATFORMS)[number];

/** An account is written `<platform>:<name>`, such as `x:mycompany`. The name is the company's own word for it. */
export type AccountId = `${Platform}:${string}`;
export const ACCOUNT = /^(linkedin|x|facebook|instagram|youtube|tiktok):[a-z0-9][a-z0-9._-]{0,60}$/;
export const platformOf = (account: string): Platform => account.slice(0, account.indexOf(':')) as Platform;

/** Something only a person can put right, such as signing in again: what waits for it is held, never given up. */
export class NeedsPerson extends Error {}

/** A connected account. Its tokens are in the secret store of the computer that connected it, never here. */
export interface Account {
  id: AccountId;
  /** The platform's own id for the page, profile or channel. */
  ref: string;
  label: string;
  connectedAt: number;
  connectedBy: string;
  scopes: string[];
  /** When the token ends; with `renews` it is replaced before then. */
  expiresAt?: number;
  renews: boolean;
  /** When renewing stops working and a person has to sign in again. */
  refreshUntil?: number;
  /** Why it is signed out. */
  ended?: string;
  /** The end the Inbox was told about. */
  toldFor?: number;
  /** Who is renewing it now, and until when that counts. */
  busy?: { by: string; until: number };
}

/** Where a plan's posts get their facts. */
export type Source =
  | { kind: 'search'; query: string }
  | { kind: 'document'; path: string }
  /** The newest section of the repository's changelog. */
  | { kind: 'releases' }
  /** Work items finished since the plan's last post, all of them or those with a label. */
  | { kind: 'work'; label?: string };

export interface MediaWanted {
  /** Files of the repository, in order. */
  assets?: string[];
  /** A brand kit render when no asset is named. */
  brand?: boolean;
  /** Clips cut from the company's own videos. */
  clips?: { file: string; start: number; seconds: number }[];
  /** Media made by a generator, when one is connected and nothing above gave any. */
  generate?: boolean;
}

export interface Plan {
  id: string;
  topic: string;
  sources: Source[];
  accounts: AccountId[];
  tone?: string;
  /** When posts go out, as `parseCadence` reads it. */
  at: string;
  /** How long before its slot a post is drafted, in minutes. */
  leadMinutes: number;
  /** What happens to a post nobody approved by its slot. */
  late: 'next' | 'skip';
  media?: MediaWanted;
  /** The employee who owns the plan: their access decides which documents are read, and problems go to them. */
  owner?: string;
  /** Whose post it is: `company` (the default) or `department:<name>`, whose own lead may then approve it. */
  scope?: string;
  createdAt: number;
  paused?: boolean;
  /** The latest slot that has a post. */
  lastSlot?: number;
}

export interface MediaFile {
  /** The file's name in the social media folder. */
  file: string;
  sha256: string;
  bytes: number;
  type: string;
  width?: number;
  height?: number;
  seconds?: number;
  alt: string;
  origin: 'asset' | 'brand' | 'clip' | 'generated';
  /** What it was made from: a path of the repository, or the generator's name. */
  from: string;
}

export interface Variant { account: AccountId; text: string; /** A video's title. */ title?: string; media: MediaFile[] }
/** A passage a draft was given; `ref` is its path and line, a release or a work item. */
export interface Used { ref: string; title: string }

/** One wording of a post. A change makes a new one, and an approval belongs to exactly one. */
export interface Version { n: number; at: number; by: string; variants: Variant[]; used: Used[]; hash: string }
export interface Approval { by: string; authority?: string; at: number; hash: string; via: string }

/** What the platform counted, and when that was read. One it does not count is left out. */
export interface Metrics { at: number; views?: number; likes?: number; comments?: number; shares?: number; /** Why the last read gave nothing. */ missing?: string }

/** What happened on one account. `sending` is written before the request, so a crash is seen as "maybe sent". */
export interface Result {
  account: AccountId;
  state: 'sending' | 'published' | 'held' | 'failed' | 'removed';
  attempts: number;
  at: number;
  /** When a held or failed post may be tried again. */
  retryAt?: number;
  id?: string;
  url?: string;
  reason?: string;
  /** What the platform calls the parts that were sent, until they are a post. */
  refs?: string[];
  /** Who can see it, as the platform answered, when that is not everyone. */
  visibility?: string;
  metrics?: Metrics;
}

export type PostState = 'drafting' | 'blocked' | 'waiting' | 'approved' | 'published' | 'rejected' | 'skipped';
export interface Post {
  id: string;
  plan: string;
  topic: string;
  accounts: AccountId[];
  slot: number;
  state: PostState;
  versions: Version[];
  approvals: Approval[];
  /** Why the checks stopped it, or what the approver asked to change. */
  problems?: string[];
  /** Who was sent it, by `<service>:<employee>`, and which version. */
  asked?: Record<string, { hash: string; tries: number; sent?: boolean; /** Asked to write first, which WhatsApp needs before the post itself. */ invited?: boolean }>;
  /** The Inbox item that asks for the approval. */
  item?: string;
  results: Result[];
  /** While a tick works on it, until when: another tick leaves it alone. */
  busyUntil?: number;
  createdAt: number;
  history: { at: number; what: string }[];
}

export const latest = (p: Post): Version | undefined => p.versions.at(-1);
