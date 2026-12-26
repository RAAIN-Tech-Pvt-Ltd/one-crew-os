/** The address a request asks for, or null when it is none: a scanner's `GET //` or half an escape is answered, never thrown on. */
import type { IncomingMessage } from 'node:http';

export function requestAddress(req: Pick<IncomingMessage, 'url'>, origin: string): URL | null {
  const asked = req.url ?? '/', full = origin + asked;
  if (!asked.startsWith('/') || !URL.canParse(full)) return null;
  const url = new URL(full);
  try { decodeURIComponent(url.pathname); } catch { return null; }
  return url;
}
export const BAD_ADDRESS = 'That is not a web address this server understands.';

/** 400 for what a command refuses, such as a name that does not exist; 500 for a fault of the program or the computer. */
export function refusalStatus(e: unknown): 400 | 500 {
  const fault = e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError || e instanceof SyntaxError || typeof (e as { code?: unknown })?.code === 'string';
  return fault ? 500 : 400;
}
