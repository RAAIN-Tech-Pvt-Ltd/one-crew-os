/**
 * The contract every platform's adapter keeps (issue 389). An adapter knows one platform's calls and nothing about plans,
 * approvals or retries.
 */
import type { Fetch } from '../delivery/services.ts';
import type { SocialSettings } from './settings.ts';
import type { Account, MediaFile, Metrics, Platform, Variant } from './types.ts';

/** What an adapter works with: one approved variant for one signed-in account. */
export interface Job {
  account: Account;
  token: string;
  variant: Variant;
  topic: string;
  /** Where a media file is on this computer. */
  file: (m: MediaFile) => string;
  fetch: Fetch;
  now: () => number;
  /** The company's settings for its app on this platform. */
  app: NonNullable<SocialSettings['apps']>[Platform] | undefined;
  /** What an earlier try kept with the platform, such as a part that waits to be made public. */
  refs?: string[];
  /** Keeps such things before the request that makes the post public, so that a crash does not lose them. */
  remember: (refs: string[]) => void;
  /** Opens a public address for a picture until this post is done, for a platform that fetches it. */
  host: (m: MediaFile) => Promise<string>;
  /** Waits while a platform prepares a video; replaced in tests. */
  sleep: (ms: number) => Promise<void>;
}
/** What it takes to ask about a post that is already out. */
export type Signed = Pick<Job, 'account' | 'token' | 'fetch' | 'now' | 'sleep'>;
export interface Published { id: string; url?: string; /** Who can see it, when that is not everyone. */ visibility?: string }
/** A platform that cannot take the post now and will later. */
export class Hold extends Error { readonly until: number; constructor(why: string, until: number) { super(why); this.until = until; } }

export interface Publisher {
  /** Throws a Hold when the platform has no room for another post now. Called before anything is uploaded. */
  room?: (j: Job) => Promise<void>;
  /** Uploads the media and gives what `publish` names them by. Nothing is public yet. */
  uploadMedia: (j: Job) => Promise<string[]>;
  /** Makes it public: one request, so that a lost answer is the only thing that can be unclear. */
  publish: (j: Job, media: string[]) => Promise<Published>;
  /** Looks for this very post among the account's newest, made at or after `since`. */
  find: (j: Job, since: number) => Promise<Published | undefined>;
  /** Whether a published post is still there. */
  status: (j: Signed, id: string) => Promise<'there' | 'gone'>;
  remove: (j: Signed, id: string) => Promise<void>;
  /** What the platform counts for a post; what it does not count is left out. */
  metrics: (j: Signed, id: string) => Promise<Omit<Metrics, 'at'>>;
}
/** The counts a platform gave, with what it left out left out. */
export const counts = (c: Record<'views' | 'likes' | 'comments' | 'shares', unknown>): Omit<Metrics, 'at'> => {
  const got = Object.fromEntries(Object.entries(c).flatMap(([k, v]) => (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) ? [[k, Math.max(0, Number(v))]] : [])));
  if (!Object.keys(got).length) throw new Error('the platform gave no counts for it');
  return got;
};
