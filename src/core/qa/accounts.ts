/**
 * The test accounts a run signs in with. `.onecrew/qa.json` names each field and an environment variable for it, so
 * a build server can give the value; on a person's own computer the value is kept in the computer's secret store, apart for
 * each project and environment. A field called `authenticator` holds the setup key of an authenticator app, and whoever
 * carries out the case gets the code of that moment, never the key.
 */
import { createHash, createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dataHome, workspaceId, workspacePaths } from '../paths.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import type { SecretStore } from '../storage/types.ts';
import { secretStore } from '../storage/vault.ts';
import { appName } from './app.ts';
import { inEnvironment, parseQaSettings, qaSettings, type QaProject, type QaSettings } from './settings.ts';

export interface Desk { root: string; env: NodeJS.ProcessEnv; home?: string; /** Replaced in tests. */ secrets?: SecretStore }
export const AUTHENTICATOR = 'authenticator';

/** `user.password` of the settings is `USER_PASSWORD` to whoever carries out the case. */
export const secretName = (who: string, field: string): string => `${who}_${field}`.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();
export const isCode = (name: string): boolean => name.endsWith(`_${AUTHENTICATOR.toUpperCase()}`);

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
interface Authenticator { key: Buffer; digits: number; period: number; algorithm: string }
/** The setup key a site shows beside its QR code, or the whole otpauth:// address the QR code holds. */
export function authenticatorOf(setup: string): Authenticator {
  const uri = /^otpauth:\/\/totp\//i.test(setup) && URL.canParse(setup) ? new URL(setup).searchParams : undefined;
  const text = (uri ? uri.get('secret') ?? '' : setup).replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  const digits = Number(uri?.get('digits') ?? 6), period = Number(uri?.get('period') ?? 30), algorithm = (uri?.get('algorithm') ?? 'SHA1').replace('-', '').toLowerCase();
  if (text.length < 16 || [...text].some((c) => !BASE32.includes(c)) || ![6, 7, 8].includes(digits) || !(period >= 10 && period <= 120) || !['sha1', 'sha256', 'sha512'].includes(algorithm)) {
    throw new Error('that is not an authenticator\'s setup key: it is the long text a site shows beside its QR code, of the letters A to Z and the digits 2 to 7');
  }
  let bits = 0, held = 0;
  const bytes: number[] = [];
  for (const c of text) { held = (held << 5) | BASE32.indexOf(c); bits += 5; if (bits >= 8) { bits -= 8; bytes.push((held >> bits) & 255); held &= (1 << bits) - 1; } }
  return { key: Buffer.from(bytes), digits, period, algorithm };
}
/** The code an authenticator app shows at this moment (RFC 6238). */
export function codeAt(setup: string, now: number = Date.now()): string {
  const { key, digits, period, algorithm } = authenticatorOf(setup), count = Buffer.alloc(8);
  count.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / period)));
  const h = createHmac(algorithm, key).update(count).digest(), at = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}

const storeOf = (d: Desk): SecretStore => d.secrets ?? secretStore(d.home ?? dataHome(), d.env);
/** Two projects, or two environments of one, may each have an account of the same name. */
const place = (d: Desk, project: string, on: string | undefined, variable: string): string =>
  `qa.${workspaceId(d.root).slice(-10)}.${createHash('sha256').update(`${project}\0${on ?? ''}`).digest('hex').slice(0, 12)}.${variable}`;
/** Which values are kept, by their places and without the values, so that a page can say so without opening the store. */
const listFile = (d: Desk): string => join(workspacePaths(d.root, d.home ?? dataHome()).dir, 'qa-accounts.json');
const listed = (d: Desk): string[] => readRecord<{ kept?: string[] }>(listFile(d), {}).kept ?? [];

/** Where the value of a variable is: given by the environment, kept for this place, or kept for the project's own app. */
function whereIs(d: Desk, project: string, on: string | undefined, variable: string, all: readonly string[]): 'environment' | { at: string } | undefined {
  if (d.env[variable]) return 'environment';
  const at = [place(d, project, on, variable), place(d, project, undefined, variable)].find((x) => all.includes(x));
  return at === undefined ? undefined : { at };
}

/** The values behind the names of a project's test accounts, by variable. A missing one stops the run with what to do. */
export function accountValues(d: Desk, project: string, p: QaProject): Record<string, string> {
  const out: Record<string, string> = {}, missing: string[] = [], all = listed(d);
  let store: SecretStore | undefined;
  for (const [who, fields] of Object.entries(p.accounts)) for (const [field, variable] of Object.entries(fields)) {
    const w = whereIs(d, project, p.on, variable, all), value = w === 'environment' ? d.env[variable] : w ? (store ??= storeOf(d)).get(w.at) : undefined;
    if (value) out[variable] = value; else missing.push(`${who}.${field} (${variable})`);
  }
  if (missing.length) throw new Error(`the test accounts have no value for ${missing.join(', ')}. Set it on the Tests page, with onecrew qa account set ${missing[0]!.split(' ')[0]}${p.on ? ` --on ${p.on}` : ''}, or in the environment`);
  return out;
}
/** The same by the names a case uses. An authenticator's entry is a new code each time it is read. */
export function accountSecrets(p: QaProject, values: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [who, fields] of Object.entries(p.accounts)) for (const [field, variable] of Object.entries(fields)) {
    const setup = values[variable]!, name = secretName(who, field);
    if (field !== AUTHENTICATOR) { out[name] = setup; continue; }
    authenticatorOf(setup);
    Object.defineProperty(out, name, { enumerable: true, get: () => codeAt(setup) });
  }
  return out;
}

export interface AccountState { project: string; on?: string; who: string; fields: { field: string; variable: string; from?: 'environment' | 'here' }[] }
/** Every test account of every place the app runs, and whether each field has a value. No value is read. */
export function accountStates(d: Desk, s: QaSettings = qaSettings(d.root)): AccountState[] {
  const all = listed(d);
  return Object.entries(s.projects).flatMap(([project, p]) => [undefined, ...Object.keys(p.environments)].flatMap((on) => {
    const accounts = on ? inEnvironment(s, on).projects[project]!.accounts : p.accounts;
    return Object.entries(accounts).map(([who, fields]) => ({
      project, ...(on ? { on } : {}), who,
      fields: Object.entries(fields).map(([field, variable]) => { const w = whereIs(d, project, on, variable, all); return { field, variable, ...(w ? { from: w === 'environment' ? 'environment' as const : 'here' as const } : {}) }; }),
    }));
  }));
}

export interface Which { project?: string; on?: string; who: string }
/** The project and environment a person means, with the accounts that count there. */
function target(d: Desk, w: Which): { project: string; on?: string; raw: Record<string, any>; file: string; accounts: QaProject['accounts']; own: boolean } {
  const file = join(d.root, '.onecrew', 'qa.json'), s = qaSettings(d.root), project = appName(d.root, w.project), p = s.projects[project], on = !w.on || w.on === 'local' ? undefined : w.on;
  if (!/^\w[\w-]{0,40}$/.test(w.who)) throw new Error('name the account in one word, such as user or admin');
  if (!p) throw new Error(`say where ${project} answers first: onecrew qa app ${project} --url http://localhost:3000`);
  if (on && !p.environments[on]) throw new Error(`${project} has no environment '${on}'${Object.keys(p.environments).length ? ` (${Object.keys(p.environments).join(', ')} are there)` : ''}`);
  const own = on !== undefined && p.environments[on]!.accounts !== undefined;
  return { project, ...(on ? { on } : {}), raw: existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, any> : {}, file, accounts: own ? p.environments[on!]!.accounts! : p.accounts, own };
}
function writeAccounts(t: ReturnType<typeof target>, accounts: QaProject['accounts']): void {
  const p = t.raw.projects[t.project] as Record<string, any>, put = (x: Record<string, any>): Record<string, any> => { const { accounts: _, ...rest } = x; return Object.keys(accounts).length ? { ...rest, accounts } : rest; };
  const next = { ...t.raw, projects: { ...t.raw.projects, [t.project]: t.own ? { ...p, environments: { ...p.environments, [t.on!]: put(p.environments[t.on!]) } } : put(p) } };
  parseQaSettings(next);
  mkdirSync(dirname(t.file), { recursive: true });
  writeFileSync(t.file, `${JSON.stringify(next, null, 2)}\n`);
}

/** Keeps the values of one account in this computer's secret store and names them in the settings, where no value ever stands. */
export function setAccount(d: Desk, w: Which, values: Record<string, string>): string {
  const t = target(d, w), had = t.accounts[w.who] ?? {}, fields = Object.entries(values).map(([k, v]) => [k.trim(), v.trim()] as const).filter(([, v]) => v);
  if (!fields.length) throw new Error('give at least one value to keep');
  for (const [field, v] of fields) {
    if (!/^\w{1,30}$/.test(field)) throw new Error(`'${field}' is not the name of a field, such as email or password`);
    if (field === AUTHENTICATOR) authenticatorOf(v);
  }
  const next = { ...had, ...Object.fromEntries(fields.filter(([f]) => !had[f]).map(([f]) => [f, `QA_${secretName(w.who, f)}`])) };
  const store = storeOf(d), places = fields.map(([f, v]) => { const at = place(d, t.project, t.on, next[f]!); store.set(at, v); return at; });
  writeJsonAtomic(listFile(d), { version: 1, kept: [...new Set([...listed(d), ...places])] }, 0o600);
  if (fields.some(([f]) => !had[f])) writeAccounts(t, { ...t.accounts, [w.who]: next });
  const names = fields.map(([f]) => (f === AUTHENTICATOR ? 'authenticator key' : f)), last = names.pop()!;
  return `The ${names.length ? `${names.join(', ')} and ` : ''}${last} of ${w.who} ${names.length ? 'are' : 'is'} kept for ${t.project}${t.on ? ` on ${t.on}` : ''}, in ${store.id === 'vault' ? 'the encrypted file of this server' : 'this computer\'s secret store'}`;
}

/** Forgets an account's values for one place, and the account itself when that place is the project's own app. */
export function removeAccount(d: Desk, w: Which): string {
  const t = target(d, w), fields = t.accounts[w.who];
  if (!fields) throw new Error(`${t.project} has no test account '${w.who}'`);
  const all = listed(d), wholly = !t.on || t.own, mine = Object.values(fields).flatMap((v) => [...new Set([t.on, ...(t.on ? [] : Object.keys((t.raw.projects[t.project] as { environments?: object }).environments ?? {}))])].map((on) => place(d, t.project, on, v))).filter((x) => all.includes(x));
  if (!wholly && !mine.length) throw new Error(`${w.who} has no values of its own on ${t.on}; it uses those of ${t.project}'s own app`);
  const store = mine.length ? storeOf(d) : undefined;
  for (const at of mine) store!.delete(at);
  writeJsonAtomic(listFile(d), { version: 1, kept: all.filter((x) => !mine.includes(x)) }, 0o600);
  if (wholly) { const { [w.who]: _, ...rest } = t.accounts; writeAccounts(t, rest); }
  return wholly ? `${w.who} is no longer a test account of ${t.project}${t.on ? ` on ${t.on}` : ''}` : `${w.who} uses the values of ${t.project}'s own app on ${t.on} again`;
}
