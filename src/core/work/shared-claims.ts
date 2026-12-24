/**
 * Claims two computers can see at once. The work map travels with commits, so a claim made on one computer reaches
 * another only after a push and a pull. With shared claims on, taking an item also creates a small ref on the
 * repository's `origin`, and git refuses the second one that tries. The ref names an empty commit whose message is the
 * claim; it is no branch, so it never shows among them or in the history. A claim never expires: its holder releases
 * it, or someone takes it over by name.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Claim, Queue } from './model.ts';
import { clean } from './model.ts';
import { WorkError } from './store.ts';

const SPACE = 'refs/onecrew/claims';
const refOf = (id: string): string => `${SPACE}/${id.replace(/[^A-Za-z0-9_-]/g, '_')}`;

class Unreachable extends Error {}

/** What a shared claim says: the claim, and the clone it was made in, because two computers can use one session name. */
interface Shared {
  session: string;
  agent: string;
  at: number;
  clone: string;
}

function git(root: string, args: string[], input = ''): string {
  try {
    // The person's own hooks run their checks before a push of code. This push carries none.
    return execFileSync('git', ['-C', root, '-c', 'core.hooksPath=/dev/null', ...args], {
      encoding: 'utf8', input, timeout: 20_000, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env, GIT_TERMINAL_PROMPT: '0',
        GIT_AUTHOR_NAME: 'onecrew', GIT_AUTHOR_EMAIL: 'claims@onecrew.invalid', GIT_COMMITTER_NAME: 'onecrew', GIT_COMMITTER_EMAIL: 'claims@onecrew.invalid',
      },
    }).trim();
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string; message: string };
    throw new Unreachable(clean(`${err.stderr ?? ''}${err.stdout ?? ''}`.trim() || err.message, 300));
  }
}

/** A random name for this clone, kept beside its git data and never committed. */
function cloneId(root: string): string {
  const dir = join(resolve(root, git(root, ['rev-parse', '--git-common-dir'])), 'onecrew');
  const file = join(dir, 'clone-id');
  try { return readFileSync(file, 'utf8').trim(); } catch { /* made below, once */ }
  mkdirSync(dir, { recursive: true });
  try { writeFileSync(file, randomUUID(), { flag: 'wx' }); } catch { /* another command made it first */ }
  return readFileSync(file, 'utf8').trim();
}

function parse(message: string): Shared | null {
  try {
    const c = JSON.parse(message) as Partial<Shared>;
    if (typeof c.session !== 'string' || typeof c.agent !== 'string' || typeof c.at !== 'number' || typeof c.clone !== 'string') return null;
    return { session: clean(c.session, 120), agent: clean(c.agent, 60), at: c.at, clone: c.clone };
  } catch { return null; }
}

/** Who holds `id` on the shared repository, and the ref's object; null when nobody does. */
function holder(root: string, id: string): { claim: Shared | null; object: string } | null {
  const line = git(root, ['ls-remote', 'origin', refOf(id)]);
  const object = line.split(/\s/)[0];
  if (!object) return null;
  git(root, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', refOf(id)]);
  return { claim: parse(git(root, ['log', '-1', '--format=%B', object])), object };
}

/** The items somebody holds on the shared repository, by the id their ref carries. */
export function sharedHeld(root: string): Set<string> {
  return new Set(git(root, ['ls-remote', 'origin', `${SPACE}/*`]).split('\n').filter(Boolean).map((l) => l.split(`${SPACE}/`)[1] ?? ''));
}

/** Every shared claim, and whether this clone made it. */
export function sharedClaims(root: string): { id: string; agent: string; session: string; at: number; here: boolean }[] {
  try {
    const clone = cloneId(root);
    return [...sharedHeld(root)].flatMap((id) => {
      const c = holder(root, id)?.claim;
      return c ? [{ id, agent: c.agent, session: c.session, at: c.at, here: c.clone === clone }] : [];
    });
  } catch (e) { throw e instanceof Unreachable ? cannotTell(e) : e; }
}

const cannotTell = (e: Unreachable) =>
  new WorkError(`claims are shared through origin, and it did not answer, so another computer may hold this item. Try again, or use --take to start without sharing the claim.\n${e.message}`);

/** The queue as `session` should see it when choosing what is next: items held elsewhere are claimed. */
export function withShared(root: string, q: Queue, session: string): Queue {
  let held: Set<string>;
  try { held = sharedHeld(root); } catch (e) { throw cannotTell(e as Unreachable); }
  const items = Object.fromEntries(Object.entries(q.items).map(([id, item]) =>
    [id, !item.claim && held.has(refOf(id).slice(SPACE.length + 1)) ? { ...item, claim: { session: `not ${session}`, agent: 'another computer', at: 0, heartbeat: 0 } } : item]));
  return { ...q, items };
}

/** Takes `id` on the shared repository. True when it is now shared; refuses an item another session holds there. */
export function takeShared(root: string, id: string, claim: Claim, take: boolean): boolean {
  let now: ReturnType<typeof holder>;
  try {
    const clone = cloneId(root);
    now = holder(root, id);
    if (now?.claim?.session === claim.session && now.claim.clone === clone) return true;
    if (!now || take) {
      const object = git(root, ['commit-tree', git(root, ['mktree']), '-m', JSON.stringify({ session: claim.session, agent: claim.agent, at: claim.at, clone } satisfies Shared)]);
      try {
        // The lease names what the ref must hold now, nothing for a free item, so of two computers only one succeeds.
        git(root, ['push', '--quiet', `--force-with-lease=${refOf(id)}:${now?.object ?? ''}`, 'origin', `${object}:${refOf(id)}`]);
        return true;
      } catch (e) {
        now = holder(root, id);
        if (!now) throw e;
      }
    }
  } catch (e) {
    if (take) return false;
    throw cannotTell(e as Unreachable);
  }
  throw new WorkError(`${id} is held on another computer by ${now.claim ? `${now.claim.agent} session ${now.claim.session.slice(0, 8)}, since ${new Date(now.claim.at).toISOString().slice(0, 16)}Z` : 'somebody'}. Pick another, or take it over with --take.`);
}

/** Frees `id` on the shared repository when this clone holds it there, or whoever does with `any`. False when origin did not answer. */
export function freeShared(root: string, id: string, any = false): boolean {
  try {
    const now = holder(root, id);
    if (now && (any || now.claim?.clone === cloneId(root))) git(root, ['push', '--quiet', `--force-with-lease=${refOf(id)}:${now.object}`, 'origin', `:${refOf(id)}`]);
    return true;
  } catch { return false; }
}
