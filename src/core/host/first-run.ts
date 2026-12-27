/**
 * Setting up a company server that has nobody in it yet, from its web page or from a terminal on it. Whoever installed
 * the server proves it with a code the server prints and keeps in a file only its own account can read. With the code a
 * company is named, its owner is added by GitHub account, and the GitHub app people sign in through is set. From then
 * on the code is gone and the only way in is GitHub, for people in the registry.
 */
import { randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hire } from '../company/hiring.ts';
import { addStandard, USUAL } from '../company/departments.ts';
import { employees } from '../company/people.ts';
import { setSignInRequired, signInRequired } from '../company/signin-rule.ts';
import type { GitHubApi } from '../roles/github.ts';
import { hubSettings, httpFetch, setClientId, type Http } from '../hub/signin.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { git } from './company-git.ts';
import { companyRecord } from '../company/home.ts';

export const codeFile = (home: string): string => join(home, 'host', 'setup-code');
const nameFile = (root: string): string => companyRecord(root, 'company.json');
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const owner = (root: string) => employees(root).find((e) => e.status === 'active' && e.authority === 'company_owner');

export interface HostState { ready: boolean; owner?: string; clientId: boolean; company?: string }
export function hostState(root: string): HostState {
  const o = owner(root), clientId = Boolean(hubSettings(root).githubClientId), company = readRecord<{ name?: string }>(nameFile(root), {}).name;
  return { ready: Boolean(o) && clientId, clientId, ...(o ? { owner: o.id } : {}), ...(company ? { company } : {}) };
}

/** The code that lets the installer set the server up; the same one until it is used. */
export function setupCode(home: string): string {
  const file = codeFile(home);
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const code = Array.from({ length: 16 }, (_, i) => (i && i % 4 === 0 ? '-' : '') + ALPHABET[randomInt(ALPHABET.length)]).join('');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${code}\n`, { mode: 0o600 });
  return code;
}

export function codeMatches(home: string, given: unknown): boolean {
  if (typeof given !== 'string' || !existsSync(codeFile(home))) return false;
  const plain = (s: string): Buffer => Buffer.from(s.toUpperCase().replace(/[^A-Z0-9]/g, ''));
  const a = plain(given), b = plain(setupCode(home));
  return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/** GitHub as the person signed in to the server: who they are is what the sign-in proved; everything else is the server's own GitHub sign-in. */
export const apiAs = (who: { githubId: number; login: string }, rest?: GitHubApi): GitHubApi => ({
  call(method, path, body) {
    if (method === 'GET' && path === 'user') return { id: who.githubId, login: who.login };
    if (!rest) throw new Error('GitHub is not connected on this server; connect it on the Connections page');
    return rest.call(method, path, body);
  },
});

export interface FirstRun { company?: string; login?: string; id?: string; email?: string; department?: string; position?: string; clientId?: string }

async function githubUser(login: string, http: Http): Promise<{ id: number; login: string }> {
  if (!/^[A-Za-z\d](?:[A-Za-z\d-]{0,38})$/.test(login)) throw new Error(`'${login}' is not a GitHub username`);
  const r = await http(`https://api.github.com/users/${login}`, { method: 'GET', headers: { accept: 'application/vnd.github+json', 'user-agent': 'onecrew-os' } });
  if (r.status === 404) throw new Error(`GitHub has no account named ${login}`);
  if (r.status !== 200) throw new Error(`GitHub answered ${r.status}; try again in a few minutes`);
  const u = (await r.json()) as { id?: number; login?: string; type?: string };
  if (typeof u.id !== 'number' || !u.login || u.type === 'Organization') throw new Error(`${login} is not a person's GitHub account`);
  return { id: u.id, login: u.login };
}

/** Records the company, its owner and the sign-in app. What a company repository brought here already says is kept. */
export async function firstRun(root: string, home: string, i: FirstRun, http: Http = httpFetch): Promise<HostState> {
  const need = (v: string | undefined, what: string): string => { if (!v?.trim()) throw new Error(`${what} is needed`); return v.trim(); };
  if (hostState(root).ready) throw new Error('this server is already set up; sign in with GitHub');
  const clientId = need(i.clientId || hubSettings(root).githubClientId, 'the client id of a GitHub OAuth app');
  if (!/^[A-Za-z0-9._-]{8,64}$/.test(clientId)) throw new Error(`'${clientId}' is not a GitHub OAuth app client id`);
  let first = owner(root);
  if (!first) {
    const company = need(i.company, 'the company name').slice(0, 100), email = need(i.email, 'an email address');
    const who = await githubUser(need(i.login, 'the GitHub username of the company owner').replace(/^@/, ''), http);
    mkdirSync(dirname(nameFile(root)), { recursive: true });
    if (!existsSync(join(root, '.git'))) git(root, ['init', '-q', '-b', 'main']);
    first = hire(root, { id: (i.id?.trim() || who.login).toLowerCase(), githubId: who.id, login: who.login, email, department: i.department?.trim() || 'leadership', position: i.position?.trim() || 'Owner', authority: 'company_owner' });
    addStandard(root, USUAL, first.id);
    writeJsonAtomic(nameFile(root), { version: 1, name: company });
  }
  setClientId(root, clientId, first.id);
  if (!signInRequired(root)) setSignInRequired(root, true, 'me', apiAs(first));
  rmSync(codeFile(home), { force: true });
  return hostState(root);
}

/** Starts from the company's own repository instead of an empty one; only into a folder that holds nothing yet. */
export function adoptCompany(root: string, repo: string): HostState {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('name the repository as owner/name');
  if (existsSync(root) && readdirSync(root).some((f) => f !== '.git')) throw new Error('this server already has company records; they are not replaced');
  if (existsSync(root)) rmSync(root, { recursive: true });
  mkdirSync(dirname(root), { recursive: true });
  git(dirname(root), ['clone', '-q', `https://github.com/${repo}.git`, root]);
  return hostState(root);
}
