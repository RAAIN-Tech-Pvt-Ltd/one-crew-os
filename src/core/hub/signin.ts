/**
 * Sign-in per person for the hub: GitHub's device flow, so the hub never sees a password and
 * needs no client secret. The person opens GitHub, types a short code and approves; the hub then reads who they are,
 * by numeric id, and keeps nothing from GitHub: the access token is used once for that read and dropped. Only an active
 * employee in the company's registry gets a session.
 *
 * The client id belongs to a GitHub OAuth app the company registers, with device flow turned on. It is not a secret and
 * is kept with the company's records in `.onecrew/company/hub.json`.
 */
import { actingEmployee, resolve, type Resolved } from '../company/people.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { companyRecord } from '../company/home.ts';

export interface HubSettings { version: 1; githubClientId?: string }
const settingsFile = (root: string): string => companyRecord(root, 'hub.json');
const CLIENT_ID = /^[A-Za-z0-9._-]{8,64}$/;

export const hubSettings = (root: string): HubSettings => ({ version: 1, ...readRecord<Partial<HubSettings>>(settingsFile(root), {}) });

export function setClientId(root: string, id: string, by: string | undefined): HubSettings {
  actingEmployee(root, by, 'setting the hub sign-in app');
  if (!CLIENT_ID.test(id)) throw new Error(`'${id}' is not a GitHub OAuth app client id`);
  const s: HubSettings = { ...hubSettings(root), githubClientId: id };
  writeJsonAtomic(settingsFile(root), s);
  return s;
}

/** The one HTTP call shape sign-in needs, so tests can stand in for GitHub. */
export type Http = (url: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string | Uint8Array }) => Promise<{ status: number; json: () => Promise<unknown> }>;
export const httpFetch: Http = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });

export const DEVICE_URL = 'https://github.com/login/device/code';
export const TOKEN_URL = 'https://github.com/login/oauth/access_token';
export const USER_URL = 'https://api.github.com/user';

export interface DeviceCode { deviceCode: string; userCode: string; verificationUri: string; interval: number; expiresIn: number }

const form = (o: Record<string, string>): string => new URLSearchParams(o).toString();
const JSON_FORM = { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' };

/** Asks GitHub for a code the person types at github.com/login/device. No scope: the public profile is all the hub reads. */
export async function startDeviceFlow(clientId: string, http: Http = httpFetch): Promise<DeviceCode> {
  let res: Awaited<ReturnType<Http>>, b: Record<string, unknown>;
  try {
    res = await http(DEVICE_URL, { method: 'POST', headers: JSON_FORM, body: form({ client_id: clientId, scope: '' }) });
    b = (await res.json()) as Record<string, unknown>;
  } catch { throw new Error('GitHub did not answer; check the connection and try again'); }
  if (res.status !== 200 || typeof b.device_code !== 'string' || typeof b.user_code !== 'string') {
    throw new Error(`GitHub refused to start a sign-in${typeof b.error === 'string' ? ` (${b.error})` : ''}; check that the hub's client id names an OAuth app with device flow turned on`);
  }
  const uri = typeof b.verification_uri === 'string' && b.verification_uri.startsWith('https://github.com/') ? b.verification_uri : 'https://github.com/login/device';
  return { deviceCode: b.device_code, userCode: b.user_code, verificationUri: uri, interval: Math.max(5, Number(b.interval) || 5), expiresIn: Math.min(900, Number(b.expires_in) || 900) };
}

export type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export type Poll = { token: string } | { pending: true; interval: number };

/** One question to GitHub: approved yet? A token, or still waiting (with the interval to keep to), or a refusal. */
export async function pollToken(clientId: string, deviceCode: string, interval: number, http: Http = httpFetch): Promise<Poll> {
  let b: Record<string, unknown>;
  try {
    const res = await http(TOKEN_URL, { method: 'POST', headers: JSON_FORM, body: form({ client_id: clientId, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
    if (res.status === 429 || res.status >= 500) throw new Error('busy');
    b = (await res.json()) as Record<string, unknown>;
  } catch {
    // The person may be approving it right now: no answer from GitHub is no refusal. The code's own time ends the wait.
    return { pending: true, interval: Math.min(interval + 5, 30) };
  }
  if (typeof b.access_token === 'string' && b.access_token) return { token: b.access_token };
  if (b.error === 'authorization_pending') return { pending: true, interval };
  if (b.error === 'slow_down') return { pending: true, interval: Math.max(interval + 5, Number(b.interval) || 0) };
  if (b.error === 'access_denied') throw new Error('the sign-in was declined on GitHub');
  if (b.error === 'expired_token') throw new Error('the sign-in code expired before it was approved; start again');
  throw new Error(`GitHub stopped the sign-in${typeof b.error === 'string' ? ` (${b.error})` : ''}`);
}

/** Waits for the person to approve, as GitHub asks: at the interval it gives, slower when told to, until the code expires. */
export async function waitForToken(clientId: string, code: DeviceCode, http: Http = httpFetch, sleep: Sleep = realSleep): Promise<string> {
  let interval = code.interval;
  let waited = 0;
  while (waited < code.expiresIn) {
    await sleep(interval * 1000);
    waited += interval;
    const p = await pollToken(clientId, code.deviceCode, interval, http);
    if ('token' in p) return p.token;
    interval = p.interval;
  }
  throw new Error('the sign-in code expired before it was approved; start again');
}

/** Who the token belongs to, by GitHub's numeric id, and the employee that id is: an active one, or a refusal. */
export async function employeeFor(root: string, token: string, http: Http = httpFetch): Promise<Resolved & { login: string }> {
  const ask = async (): Promise<{ status: number; u: { id?: unknown; login?: unknown } }> => {
    const res = await http(USER_URL, { method: 'GET', headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'onecrew-hub' } });
    return { status: res.status, u: (await res.json()) as { id?: unknown; login?: unknown } };
  };
  // The approval is used up by now, so a lost answer is asked for once more rather than starting the sign-in again.
  const res = await ask().catch(() => ask().catch(() => { throw new Error('GitHub did not answer; sign in again'); })), u = res.u;
  if (res.status !== 200 || typeof u.id !== 'number' || typeof u.login !== 'string') throw new Error('GitHub did not say who signed in');
  const r = resolve(root, u.id);
  if (!r || r.employee.status !== 'active') throw new Error(`refused: the GitHub account ${u.login} (id ${u.id}) is not an active employee in the registry`);
  return { ...r, login: u.login };
}
