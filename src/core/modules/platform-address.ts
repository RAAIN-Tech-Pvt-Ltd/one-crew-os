/** Where the account platform is, and what to say when there is none. The modules read this, so it imports nothing. */

/** Set by a release build. Empty means no platform is configured; ONECREW_PLATFORM_URL overrides it. */
export const PLATFORM_URL = '';

export function platformUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.ONECREW_PLATFORM_URL || PLATFORM_URL;
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`ONECREW_PLATFORM_URL is not a URL: ${raw}`);
  }
  const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) throw new Error('the platform must be reached over https');
  return u.origin;
}

/** Why something that goes through the platform cannot run: it is not open yet, or this computer is not signed in. */
export const platformMissing = (what: string, instead: string): string => (platformUrl()
  ? `${what} needs you to sign in: run onecrew login`
  : `${what} needs a onecrew account, and accounts are not open yet. ${instead}`);
