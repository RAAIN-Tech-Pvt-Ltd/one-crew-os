/**
 * Who will see a post, where that is not everyone. A platform that has not audited the company's app keeps what it posts
 * private, and a person who approves a post must know that before, not find out after.
 */
import { socialSettings, type SocialSettings } from './settings.ts';
import { latest, platformOf, type Post } from './types.ts';

type App = NonNullable<NonNullable<SocialSettings['apps']>['tiktok']>;
export const videoRules = (app: Pick<App, 'audited' | 'draft'> | undefined): { audited: boolean; draft: boolean } => ({ audited: app?.audited === true, draft: app?.draft === true });

/** What an approver has to know before saying yes. */
export function visibilityNotes(root: string, post: Post): string[] {
  const accounts = (latest(post)?.variants ?? []).map((v) => v.account).filter((a) => platformOf(a) === 'tiktok');
  if (!accounts.length) return [];
  const { audited, draft } = videoRules(socialSettings(root).apps?.tiktok);
  if (draft) return [`${accounts.join(', ')} gets a draft: someone finishes it in the TikTok app.`];
  return audited ? [] : [`${accounts.join(', ')} will be private: until TikTok has audited your app, only the account itself sees what it posts.`];
}
