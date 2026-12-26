/**
 * What a person reads when GitHub, or its command-line tool, says no: the reason first and what to do about it. The
 * status stays in the text, because callers tell a missing thing from a refused one by it.
 */
const SIGN_IN = 'Sign in on this computer with gh auth login; on a company server, connect it under Settings, Connections';

export function refused(what: string, said: string): Error {
  const text = said.trim(), status = /\(HTTP (\d{3})\)/.exec(text)?.[1], line = (text.replace(/^gh: /, '').split(/\r?\n/)[0] ?? '').slice(0, 300);
  if (/ENOENT|not recognized/i.test(text)) return new Error('the GitHub CLI (gh) is not installed. Install it from https://cli.github.com, then run: gh auth login');
  if (/gh auth login|GH_TOKEN/i.test(text)) return new Error(`GitHub is not connected. ${SIGN_IN}.`);
  if (status === '401') return new Error(`the GitHub sign-in is no longer valid (HTTP 401). ${SIGN_IN}.`);
  if (/rate limit/i.test(text)) return new Error(`GitHub answers no more for now: its limit for this hour is used up${status ? ` (HTTP ${status})` : ''}. Try again later.`);
  if (status === '404') return new Error(`GitHub has no ${what.replace(/^[A-Z]+ /, '')}, or this account may not see it (HTTP 404: Not Found)`);
  if (/could not resolve host|error connecting|timed? ?out|ECONN|network is unreachable|no such host/i.test(text)) return new Error('GitHub could not be reached. Check the internet connection and try again.');
  return new Error(`GitHub refused ${what}: ${line}`);
}
