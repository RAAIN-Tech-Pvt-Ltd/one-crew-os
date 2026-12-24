/**
 * Which repositories a search may read, decided for the person who asks before anything is searched (ADR 0008,
 * decision 2). The set is computed from the employee registry and the org snapshot as they are at query time, so a
 * person removed from a team loses those results at their next search with nothing rebuilt (decision 4).
 *
 * A workspace searches its own repository and, when one is set and kept as its own repository, the business companion.
 * With no employee registry there is nobody to tell apart: everything on this machine is searched and the results say
 * that they were not limited by who asks. Once a registry exists, every search names the person (`--as`), and each
 * repository is searched only when that person's teams grant it at read or above. A repository with no GitHub remote
 * cannot be matched to a grant, so it is not searched for anyone.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { relative, resolve as resolvePath, isAbsolute } from 'node:path';
import { hasRegistry, snapshot, verified } from '../company/people.ts';
import { repoFromRemote } from '../company/scopes.ts';
import { workspacePaths } from '../paths.ts';
import { loadConfig } from '../workspace.ts';

/** One repository a search reads: the folder, its GitHub name when it has one, and the label results carry. */
export interface Corpus { root: string; label: string; repo?: string }
export interface Scope {
  corpora: Corpus[];
  /** The employee the results were limited for; absent when no registry exists. */
  who?: string;
  /** When the org snapshot behind the decision was imported, and whether that is more than STALE_DAYS ago. */
  snapshotAt?: string;
  stale?: boolean;
}

export const STALE_DAYS = 7;

/** `owner/name` of a folder's `origin` remote on GitHub, or undefined. */
export function originRepo(root: string): string | undefined {
  const r = spawnSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? repoFromRemote(r.stdout) : undefined;
}

/** The business companion's folder when it is set, exists and is not inside the workspace (inside, it is already part of this repository's index). */
export function businessRoot(root: string, home?: string): string | undefined {
  const set = loadConfig(workspacePaths(root, home).config).companions?.business;
  if (!set) return undefined;
  const at = resolvePath(root, set);
  const rel = relative(root, at);
  const inside = rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  return !inside && existsSync(at) ? at : undefined;
}

const granted = (repos: Record<string, string>, repo: string | undefined): boolean =>
  repo !== undefined && Object.keys(repos).some((r) => r.toLowerCase() === repo.toLowerCase());

/** The repositories `who` may search from `root`. Throws a refusal, worded for the person, when they may search none. */
export function scopeFor(root: string, who: string | undefined, o: { home?: string; now?: Date } = {}): Scope {
  const here: Corpus = { root, label: originRepo(root) ?? 'this repository', repo: originRepo(root) };
  const biz = businessRoot(root, o.home);
  const business: Corpus | undefined = biz ? { root: biz, label: 'business', repo: originRepo(biz) } : undefined;
  if (!hasRegistry(root)) {
    if (who) throw new Error(`refused: --as ${who} limits results to what that person may read, but this workspace has no employee registry to check it against. Search without --as, or add people first: onecrew company people add`);
    return { corpora: business ? [here, business] : [here] };
  }
  if (!who) throw new Error('refused: this workspace has an employee registry, so search needs to know who is asking. Try: search "<question>" --as <your id>');
  const person = verified(root, who)!;
  if (!here.repo) throw new Error(`refused: ${root} has no GitHub remote, so no team grants it and it cannot be searched for anyone. Set its origin to the GitHub repository first`);
  if (!granted(person.repos, here.repo)) throw new Error(`refused: ${person.employee.id}'s teams do not grant ${here.repo}, so it is not searched for them. Access comes from the org snapshot: onecrew company people show ${person.employee.id}`);
  if (!granted(person.access, here.repo)) throw new Error(`refused: ${person.employee.id} may not read ${here.repo}: their teams grant it, but the company's scope policy does not allow it, so it is not searched for them. onecrew company people show ${person.employee.id}`);
  const corpora = [here, ...(business && granted(person.access, business.repo) ? [business] : [])];
  const at = snapshot(root)?.importedAt;
  const age = at ? ((o.now ?? new Date()).getTime() - new Date(at).getTime()) / 86_400_000 : Infinity;
  return { corpora, who: person.employee.id, snapshotAt: at, stale: !(age <= STALE_DAYS) };
}
