/**
 * The repositories a company server keeps a copy of, so the chat can answer from their documents and code. A copy is
 * only read here, never worked in. Who may be answered from it is decided per question, by the asker's GitHub teams.
 */
import { existsSync, mkdirSync, rmSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { snapshot } from '../company/people.ts';
import { build } from '../knowledge/index.ts';
import { originRepo, type Corpus } from '../knowledge/scope.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { git } from './company-git.ts';

export interface HostRepo { repo: string; at?: number; problem?: string }
const file = (home: string): string => join(home, 'host', 'repos.json');
const folder = (home: string, repo: string): string => join(home, 'host', 'repos', repo.toLowerCase().replace('/', '__'));

export const hostRepos = (home: string): HostRepo[] => readRecord<HostRepo[]>(file(home), []);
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
  leftOut(home, repo, false);
  const r: HostRepo = { repo, at: Date.now() };
  save(home, [...hostRepos(home), r]);
  return r;
}

export function removeHostRepo(home: string, repo: string): void {
  const all = hostRepos(home);
  if (!all.some((r) => r.repo === repo)) throw new Error(`${repo} is not here`);
  rmSync(folder(home, repo), { recursive: true, force: true });
  save(home, all.filter((r) => r.repo !== repo));
  leftOut(home, repo, true);
}

/** Repositories an owner took off this server: they are not copied again by themselves. */
const outFile = (home: string): string => join(home, 'host', 'repos-left-out.json');
function leftOut(home: string, repo: string, out: boolean): void {
  const rest = readRecord<string[]>(outFile(home), []).filter((r) => r !== repo.toLowerCase());
  writeJsonAtomic(outFile(home), out ? [...rest, repo.toLowerCase()] : rest, 0o600);
}

/** The largest repository copied by itself, and the room on the disk that is always left free. */
const LARGEST_KB = 500_000, FREE = 3e9;
const room = (home: string): boolean => { const d = statfsSync(home); return d.bavail * d.bsize > FREE; };

/** The company's repositories that have no copy yet: all the server's GitHub sign-in may read, but for those an owner took off. */
export function missingRepos(root: string, home: string): string[] {
  const out = new Set([...readRecord<string[]>(outFile(home), []), ...repoCopies(home).map((c) => c.repo!.toLowerCase()), originRepo(root)?.toLowerCase()]);
  return (snapshot(root)?.repos ?? []).filter((r) => r.kb <= LARGEST_KB && !out.has(r.repo.toLowerCase())).map((r) => r.repo);
}

/** Copies what is missing, brings every copy up to date and reads it into the search index. Slow, so it runs beside the server (copies-worker.ts). */
export function copyAll(root: string, home: string, from?: (repo: string) => string): void {
  for (const repo of missingRepos(root, home)) {
    if (!room(home)) { problem(home, repo, 'not copied: the server\'s disk is nearly full'); continue; }
    try { save(home, hostRepos(home).filter((r) => r.repo !== repo)); addHostRepo(home, repo, from?.(repo)); } catch (e) { problem(home, repo, (e as Error).message); }
  }
  refreshHostRepos(home);
  for (const c of repoCopies(home)) try { build(c.root, { home }); } catch (e) { problem(home, c.repo!, `not searched: ${(e as Error).message.split('\n')[0]}`); }
}
function problem(home: string, repo: string, why: string): void {
  const had = hostRepos(home).find((r) => r.repo === repo);
  save(home, [...hostRepos(home).filter((r) => r.repo !== repo), { ...had, repo, problem: why }]);
}

/** Brings every copy up to date; one that cannot be read keeps its last state and says why. */
export function refreshHostRepos(home: string): void {
  const next = hostRepos(home).map((r): HostRepo => {
    if (!existsSync(join(folder(home, r.repo), '.git'))) return r;
    const dir = folder(home, r.repo);
    try { git(dir, ['fetch', '-q', '--depth', '1', 'origin', 'HEAD']); git(dir, ['reset', '-q', '--hard', 'FETCH_HEAD']); return { repo: r.repo, at: Date.now() }; }
    catch (e) { return { ...r, problem: (e as Error).message }; }
  });
  // One taken off or added while the copies were read stays so.
  if (next.length) save(home, hostRepos(home).map((r) => next.find((n) => n.repo === r.repo) ?? r));
}
