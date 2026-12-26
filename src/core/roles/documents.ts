/**
 * The document output. An approved `repo-doc` proposal becomes one file in the pack's folder, on its own branch, with one
 * draft pull request; approving the same finding again updates that file on that branch and the open pull request
 * stays the one it was. Nothing is merged, closed or deleted here.
 */
import type { GitHubApi } from './github.ts';
import type { Finding } from './store.ts';

const slug = (t: string): string => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'document';

/** The document: the proposal's title, then each section, or the finding's detail, then the evidence. */
export function documentText(f: Finding): string {
  const p = f.proposal!;
  const sections = Object.entries(p.sections ?? {}).filter(([, v]) => v.trim());
  const body = sections.length ? sections.map(([h, v]) => `## ${h}\n\n${v.trim()}`) : [f.detail || f.title];
  return [`# ${p.title}`, ...body, `## Evidence\n\n${f.evidence.map((e) => `- ${e.source}: ${e.ref}`).join('\n')}`, ''].join('\n\n');
}

const notFound = (e: unknown): boolean => /HTTP 404|Not Found/i.test((e as Error).message);
const tryGet = (api: GitHubApi, path: string): Record<string, unknown> | undefined => {
  try { return api.call('GET', path) as Record<string, unknown>; } catch (e) { if (notFound(e)) return undefined; throw e; }
};

/** The document as the person approved it. */
export interface NewDocument { repo: string; title: string; text: string }

export function writeRepoDoc(api: GitHubApi, f: Finding, d: NewDocument, folder: string): { ref: string; url?: string; note: string } {
  const { repo } = d;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('the proposal names no repository as owner/name');
  const owner = repo.split('/')[0]!;
  const branch = `onecrew/doc-${f.fingerprint}`;
  const path = `${folder}/${slug(d.title)}.md`;
  const base = String((api.call('GET', `repos/${repo}`) as { default_branch?: string }).default_branch ?? '');
  if (!base) throw new Error(`could not read the default branch of ${repo}`);
  const open = (api.call('GET', `repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`) as { number: number; html_url?: string }[])[0];
  if (!tryGet(api, `repos/${repo}/git/ref/heads/${branch}`)) {
    const sha = (api.call('GET', `repos/${repo}/git/ref/heads/${base}`) as { object?: { sha?: string } }).object?.sha;
    if (!sha) throw new Error(`could not read ${base} in ${repo}`);
    api.call('POST', `repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha });
  }
  const existing = tryGet(api, `repos/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`);
  api.call('PUT', `repos/${repo}/contents/${path}`, {
    message: `docs: ${d.title}`, branch, content: Buffer.from(`# ${d.title}\n\n${d.text.trim()}\n`, 'utf8').toString('base64'),
    ...(typeof existing?.sha === 'string' ? { sha: existing.sha } : {}),
  });
  if (open) return { ref: `${repo}#${open.number}`, ...(open.html_url ? { url: open.html_url } : {}), note: `Updated ${path} in the draft pull request ${repo}#${open.number}` };
  const pr = api.call('POST', `repos/${repo}/pulls`, { title: `docs: ${d.title}`, head: branch, base, draft: true, body: `${d.title}\n\nWritten from a finding of the ${f.role} role and approved in the Inbox.\n\n<!-- onecrew-finding:${f.fingerprint} -->` }) as { number: number; html_url?: string };
  return { ref: `${repo}#${pr.number}`, ...(pr.html_url ? { url: pr.html_url } : {}), note: `Opened the draft pull request ${repo}#${pr.number} with ${path}` };
}
