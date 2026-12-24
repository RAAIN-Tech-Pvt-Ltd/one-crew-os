/**
 * The repositories a company server keeps a copy of, so the chat can answer from their documents and code. A copy is
 * only read here, never worked in. Who may be answered from it is decided per question, by the asker's GitHub teams.
 */
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Corpus } from '../knowledge/scope.ts';
import { readJson, writeJsonAtomic } from '../state.ts';
import { git } from './company-git.ts';

export interface HostRepo { repo: string; at?: number; problem?: string }
const file = (home: string): string => join(home, 'host', 'repos.json');
const folder = (home: string, repo: string): string => join(home, 'host', 'repos', repo.toLowerCase().replace('/', '__'));

export const hostRepos = (home: string): HostRepo[] => readJson<HostRepo[]>(file(home), []);
const save = (home: string, all: HostRepo[]): void => writeJsonAtomic(file(home), all, 0o600);
export const repoCopies = (home: string): Corpus[] => hostRepos(home).map((r) => ({ root: folder(home, r.repo), label: r.repo, repo: r.repo })).filter((c) => existsSync(join(c.root, '.git')));

export function addHostRepo(home: string, repo: string, from = `https://github.com/${repo}.git`): HostRepo {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.includes('..')) throw new Error('name the repository as owner/name');
  const all = hostRepos(home);
  if (all.some((r) => r.repo.toLowerCase() === repo.toLowerCase())) throw new Error(`${repo} is already here`);
  const dir = folder(home, repo);
  mkdirSync(join(home, 'host', 'repos'), { recursive: true, mode: 0o700 });
  rmSync(dir, { recursive: true, force: true });
  // The whole history is not needed to answer a question about what is there now.
  git(home, ['clone', '-q', '--depth', '1', from, dir]);
  const r: HostRepo = { repo, at: Date.now() };
  save(home, [...hostRepos(home), r]);
  return r;
}

export function removeHostRepo(home: string, repo: string): void {
  const all = hostRepos(home);
  if (!all.some((r) => r.repo === repo)) throw new Error(`${repo} is not here`);
  rmSync(folder(home, repo), { recursive: true, force: true });
  save(home, all.filter((r) => r.repo !== repo));
}

/** Brings every copy up to date; one that cannot be read keeps its last state and says why. */
export function refreshHostRepos(home: string): void {
  const next = hostRepos(home).map((r): HostRepo => {
    const dir = folder(home, r.repo);
    try { git(dir, ['fetch', '-q', '--depth', '1', 'origin', 'HEAD']); git(dir, ['reset', '-q', '--hard', 'FETCH_HEAD']); return { repo: r.repo, at: Date.now() }; }
    catch (e) { return { ...r, problem: (e as Error).message }; }
  });
  if (next.length) save(home, next);
}
