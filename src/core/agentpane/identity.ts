/**
 * Who each account is signed in as, asked of the provider's own program. Shown on screen only: it is not written to
 * a file or a log, and no credential file is read. A provider whose program does not say keeps the account's name here.
 */
import { execFile } from 'node:child_process';
import { invocation, which } from '../agents/providers.ts';
import { accountEnv } from './connect.ts';
import type { Account } from './pane.ts';

export interface Identity { name?: string; plan?: string; signedOut?: boolean }

/** What `claude auth status --json` says, or null when it is not that. */
export function readIdentity(output: string): Identity | null {
  try {
    const s = JSON.parse(output) as { loggedIn?: unknown; email?: unknown; orgName?: unknown; subscriptionType?: unknown };
    if (s.loggedIn === false) return { signedOut: true };
    const name = typeof s.email === 'string' && s.email ? s.email : typeof s.orgName === 'string' ? s.orgName : '';
    if (s.loggedIn !== true || !name) return null;
    return { name, ...(typeof s.subscriptionType === 'string' && s.subscriptionType ? { plan: s.subscriptionType } : {}) };
  } catch { return null; }
}

export type AskProvider = (account: Account) => Promise<Identity | null>;

async function askProvider(account: Account): Promise<Identity | null> {
  if (account.provider !== 'claude') return null;
  const env = account.own ? process.env : accountEnv(account.id);
  const override = env.ONECREW_AGENT_CLAUDE_COMMAND;
  const path = await which(override ?? 'claude');
  if (!path) return null;
  const run = invocation(path, ['auth', 'status', '--json']);
  // Signed out ends with a failing code and still says so.
  return new Promise((done) => { execFile(run.file, run.args, { env, windowsHide: true, timeout: 15_000 }, (_err, stdout) => done(readIdentity(String(stdout)))); });
}

const known = new Map<string, { at: number; who: Identity | null }>();
const KEEP = 60_000;
const key = (a: Account) => `${a.provider}:${a.id}`;

/** The accounts with what is already known about each, without asking. */
export const withKnown = (accounts: readonly Account[]): Account[] => accounts.map((a) => ({ ...a, ...known.get(key(a))?.who }));

/** The accounts with each one's identity, asked again once what is known is a minute old. */
export async function identify(accounts: readonly Account[], ask: AskProvider = askProvider, now = Date.now()): Promise<Account[]> {
  await Promise.all(accounts.map(async (a) => {
    const had = known.get(key(a));
    if (had && now - had.at < KEEP) return;
    known.set(key(a), { at: now, who: await ask(a).catch(() => null) });
  }));
  return withKnown(accounts);
}
