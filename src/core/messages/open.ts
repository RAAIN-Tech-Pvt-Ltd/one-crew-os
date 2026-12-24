/**
 * Handing a message to the app a person already uses (issue 81): an address that opens the app with the words in it, so
 * they read it there and press Send themselves. It needs no bot and no secret. Slack and Discord take no words in an
 * address, so for those the words go on the clipboard first.
 */
export const APPS = ['slack', 'teams', 'whatsapp', 'telegram', 'discord', 'email'] as const;
export type App = (typeof APPS)[number];
/** Who it is for, as far as each app can use it. */
export interface Whom { email?: string; phone?: string }

const q = encodeURIComponent;
export function appLink(app: App, text: string, whom: Whom = {}): { url: string; paste: boolean } {
  switch (app) {
    case 'teams': return { url: `https://teams.microsoft.com/l/chat/0/0?users=${q(whom.email ?? '')}&message=${q(text)}`, paste: false };
    case 'whatsapp': return { url: `https://wa.me/${(whom.phone ?? '').replace(/\D/g, '')}?text=${q(text)}`, paste: false };
    case 'telegram': {
      const link = /https:\/\/\S+/.exec(text)?.[0];
      return { url: `https://t.me/share/url?url=${q(link ?? ' ')}&text=${q(link ? text.replace(link, '').trim() : text)}`, paste: false };
    }
    case 'email': return { url: `mailto:${q(whom.email ?? '').replace('%40', '@')}?subject=${q(text.split('\n')[0]!.slice(0, 120))}&body=${q(text)}`, paste: false };
    case 'slack': return { url: 'slack://open', paste: true };
    case 'discord': return { url: 'https://discord.com/channels/@me', paste: true };
  }
}
