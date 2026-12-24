/**
 * Checks a contribution that arrived as a pull request in the public repository before it is imported into the
 * private development branch. Pure: it gets commits and changed paths and says what is wrong.
 */
export interface Commit { sha: string; author: string; message: string }

export interface Manifest { include: string[]; exclude: string[]; map?: Record<string, string>; guides?: { from: string; to: string } }

/** Paths a contribution may not change without an owner's explicit approval: licensing, security, release and CI. */
export const PROTECTED = ['LICENSE', 'NOTICE', 'SECURITY.md', 'scripts/release/', 'scripts/install/', 'packaging/', '.github/', '.claude/', 'package-lock.json'];

const under = (path: string, prefix: string): boolean => (prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix);

export interface Check { problems: string[]; protectedTouched: string[] }

export function checkContribution(commits: Commit[], files: string[], manifest: Manifest, packageJsonAddsDependency = false): Check {
  const problems: string[] = [];
  if (!commits.length) problems.push('no commits to import');
  for (const c of commits) {
    const signed = c.message.split(/\r?\n/).some((l) => /^Signed-off-by:\s+.+<[^>]+>\s*$/.test(l));
    if (!signed) problems.push(`${c.sha.slice(0, 8)} has no Signed-off-by line (git commit -s)`);
  }
  for (const f of files) {
    if (f.includes('..') || f.startsWith('/')) problems.push(`${f}: a path outside the repository`);
    else if (manifest.guides && under(f, manifest.guides.to)) problems.push(`${f}: written from the website's guides at each release; describe the mistake in an issue instead`);
    else if (manifest.exclude.some((x) => under(f, x)) && !PROTECTED.some((p) => under(f, p))) problems.push(`${f}: closed or private path; the public repository must not carry it`);
    else if (!manifest.include.some((x) => under(f, x)) && !PROTECTED.some((p) => under(f, p))) problems.push(`${f}: not a published path`);
  }
  if (packageJsonAddsDependency) problems.push('package.json adds a runtime dependency; the engine has none, so this needs an owner decision');
  return { problems, protectedTouched: files.filter((f) => PROTECTED.some((p) => under(f, p))) };
}
