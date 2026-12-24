/**
 * Which of an organization's repositories are a product's code, which hold company knowledge, and which is the company
 * OS itself. Company OS setup uses this to file each repository under a product, and to offer only the right ones as
 * company knowledge. Pure: it reads the records it is given and writes nothing.
 */
import { guessRole } from './repos.ts';
import type { RepoInfo } from './repos.ts';

export type RepoKind = 'company-os' | 'knowledge' | 'code';

const repoName = (r: RepoInfo): string => r.fullName.split('/').pop()!.toLowerCase();

/** The id a product gets from a name: what the scope tree accepts. */
export const productId = (text: string): string => text.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 63) || 'product';

/**
 * The company OS is a business repository, not a product; a repository that calls itself documents or restricted holds
 * company knowledge; the rest is a product's code. `osName` is the folder name the company OS was set up under.
 */
export function kindOf(r: RepoInfo, osName: string | null): RepoKind {
  if (osName && repoName(r) === osName.toLowerCase()) return 'company-os';
  const role = guessRole(r).role;
  return role === 'documentation' || role === 'restricted' ? 'knowledge' : 'code';
}

/**
 * The product a code repository most likely belongs to: a known product whose name it starts with (`shop-api-web`
 * is part of `shop-api`), else the longest other repository name it starts with, else a product of its own name.
 */
export function suggestProduct(repo: string, known: string[], otherRepos: string[]): string {
  const n = repo.toLowerCase();
  const fits = (p: string): boolean => p.length > 0 && p !== n && n.startsWith(`${p}-`);
  const own = known.map((k) => k.toLowerCase()).filter((k) => k === n || fits(k)).sort((a, b) => b.length - a.length)[0];
  if (own) return productId(own);
  const parent = otherRepos.map((x) => x.toLowerCase()).filter(fits).sort((a, b) => b.length - a.length)[0];
  return productId(parent ?? n);
}
