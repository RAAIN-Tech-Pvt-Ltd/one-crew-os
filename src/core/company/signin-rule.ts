/**
 * Requiring the sign-in (issue 215). `--as <id>` names a person without proving it: it is a record, and a gate for
 * honest use. `--as me` is proven: GitHub says who is signed in on this computer, and the registry matches them by
 * numeric id. A company that turns this setting on accepts only the proven form wherever a person is named: company
 * commands, timesheets, leave, `me`, search, Inbox answers and the hub. An agent still names itself with `--agent`,
 * because an agent never approves or answers for anyone (ADR 0013).
 *
 * The setting is kept with the company's records in `.onecrew/company/sign-in.json`, with who changed it and when.
 * Turning it on or off is a company owner's or a system administrator's, and they must prove who they are to do it, so
 * nobody turns it on without a sign-in that works, and nobody turns it off by typing someone else's id.
 */
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../state.ts';
import { signedInEmployee } from './github-org.ts';
import { hasRegistry } from './people.ts';
import type { GitHubApi } from '../roles/github.ts';

export interface SignInChange { required: boolean; by: string; at: string }
export interface SignInSetting { version: 1; required: boolean; history: SignInChange[] }

/** The profiles that may change the setting. */
export const SIGN_IN_OWNERS = ['company_owner', 'system_administrator'] as const;

const file = (root: string): string => join(root, '.onecrew', 'company', 'sign-in.json');

export function signInSetting(root: string): SignInSetting {
  const s = readJson<Partial<SignInSetting> | null>(file(root), null);
  if (s === null) return { version: 1, required: false, history: [] };
  if (s.version !== 1 || typeof s.required !== 'boolean') throw new Error(`${file(root)} is not a sign-in setting: expected {"version": 1, "required": true|false}. It is read as required until it is fixed.`);
  return { version: 1, required: s.required, history: Array.isArray(s.history) ? s.history : [] };
}

/** Whether people must prove who they are. A setting file that cannot be read counts as required: a broken file never loosens the rule. */
export function signInRequired(root: string): boolean {
  try { return signInSetting(root).required; } catch { return true; }
}

/**
 * The id a command acts as. `me` becomes the employee the GitHub sign-in belongs to. Any other id is refused when the
 * company requires the sign-in, unless it names an agent. Nothing named stays nothing.
 */
export function proveActor(root: string, as: string | undefined, api: GitHubApi, o: { agent?: boolean } = {}): string | undefined {
  if (as === undefined) return undefined;
  if (as === 'me') return signedInEmployee(root, api).employee.id;
  if (o.agent || !signInRequired(root)) return as;
  throw new Error(`refused: this company requires people to sign in, so --as ${as} is not accepted; use --as me, which GitHub vouches for (onecrew company signin status)`);
}

/** The same for an argument list: the value after `flag` is proven and put back in place. */
export function proveArgs(root: string, args: string[], api: GitHubApi, flag = '--as'): string[] {
  const i = args.indexOf(flag);
  if (i < 0 || args[i + 1] === undefined || args[i + 1]!.startsWith('--')) return args;
  const id = proveActor(root, args[i + 1], api, { agent: args.includes('--agent') });
  return [...args.slice(0, i + 1), id!, ...args.slice(i + 2)];
}

/** Turns the requirement on or off. The person changing it must prove who they are, and hold a profile that may. */
export function setSignInRequired(root: string, required: boolean, as: string | undefined, api: GitHubApi, now = new Date()): SignInSetting {
  if (!hasRegistry(root)) throw new Error('refused: no employee registry exists, so there is nobody to sign in as (onecrew company people add)');
  if (as !== 'me') throw new Error(`refused: changing the sign-in rule needs --as me, so GitHub vouches for who changes it${as ? `; --as ${as} is only a typed id` : ''}`);
  const who = signedInEmployee(root, api);
  if (!(SIGN_IN_OWNERS as readonly string[]).includes(who.authority)) throw new Error(`refused: only ${SIGN_IN_OWNERS.join(' or ')} may change the sign-in rule; ${who.employee.id} is ${who.authority}`);
  let current: SignInSetting;
  try { current = signInSetting(root); } catch { current = { version: 1, required: true, history: [] }; }
  const next: SignInSetting = { version: 1, required, history: [...current.history, { required, by: who.employee.id, at: now.toISOString() }] };
  writeJsonAtomic(file(root), next);
  return next;
}
