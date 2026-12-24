/**
 * The GitHub issue output. An approved proposal becomes one issue, filled to the repository's issue form, and never a
 * second one: the issue carries the finding's fingerprint in a hidden marker, an open issue with that marker gets a
 * comment instead, and a closed one is reported back rather than reopened. The body carries no agent signature; who did
 * the work is in the finding's history. Nothing is closed, deleted or merged here.
 */
import { spawnSync } from 'node:child_process';
import type { Finding } from './store.ts';

export interface GitHubApi { call(method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown): unknown }

/** The real seam: `gh api`, with the person's own GitHub sign-in. */
export const ghApi: GitHubApi = {
  call(method, path, body) {
    const args = ['api', '-X', method, path, ...(body !== undefined ? ['--input', '-'] : [])];
    const r = spawnSync('gh', args, { encoding: 'utf8', windowsHide: true, input: body !== undefined ? JSON.stringify(body) : undefined });
    if (r.error) throw new Error(`gh could not run: ${r.error.message}; install the GitHub CLI and sign in (gh auth login)`);
    if (r.status !== 0) throw new Error(`GitHub refused ${method} ${path}: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    return r.stdout.trim() ? JSON.parse(r.stdout) : {};
  },
};

/** How a repository's issues are filed: its form's headings in order, and the type, labels and milestone to set. */
export interface IssueMapping { headings: string[]; type?: string; labels?: string[]; milestone?: number }
export const DEFAULT_MAPPING: IssueMapping = { headings: ['Summary', 'Context', 'Evidence', 'Acceptance criteria'] };

export const marker = (f: Pick<Finding, 'fingerprint'>): string => `<!-- onecrew-finding:${f.fingerprint} -->`;

const evidenceLines = (f: Finding): string => f.evidence.map((e) => `- ${e.source}: ${e.ref}`).join('\n');

/** The issue body: every heading of the form, from the proposal's sections or, where it has none, from the finding. */
export function issueBody(f: Finding, map: IssueMapping): string {
  const given = f.proposal?.sections ?? {};
  const fallback: Record<string, string> = {
    Summary: f.title,
    Context: f.detail || f.title,
    Evidence: evidenceLines(f),
    'Acceptance criteria': `- [ ] ${f.title}, confirmed when the ${f.role} role no longer finds it`,
  };
  const missing = map.headings.filter((h) => !(given[h] ?? fallback[h])?.trim());
  if (missing.length) throw new Error(`the proposal leaves ${missing.join(', ')} empty; it is not filed with an empty section`);
  return [...map.headings.map((h) => `### ${h}\n\n${(given[h] ?? fallback[h])!.trim()}`), marker(f)].join('\n\n');
}

interface Issue { number: number; state: string; html_url?: string; body?: string | null }

/** Files the finding's proposal, or comments on the issue it already has. Returns what happened, for the Inbox. */
export function fileIssue(api: GitHubApi, f: Finding, map: IssueMapping = DEFAULT_MAPPING): { ref: string; url?: string; note: string } {
  const repo = f.proposal?.repo;
  if (!f.proposal || f.proposal.output !== 'github-issue' || !repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('the proposal names no repository as owner/name');
  const comment = (n: number, url?: string): { ref: string; url?: string; note: string } => {
    const last = f.history.at(-1)?.change ?? 'seen again';
    api.call('POST', `repos/${repo}/issues/${n}/comments`, { body: `Seen again by the ${f.role} role (${last}), ${f.seen} times in all.\n\n${evidenceLines(f)}` });
    return { ref: `${repo}#${n}`, ...(url ? { url } : {}), note: `commented on ${repo}#${n}` };
  };
  const known = f.output?.kind === 'github-issue' ? Number(f.output.ref.split('#')[1]) : undefined;
  const existing: Issue | undefined = known
    ? (api.call('GET', `repos/${repo}/issues/${known}`) as Issue)
    : ((api.call('GET', `search/issues?q=${encodeURIComponent(`repo:${repo} is:issue "onecrew-finding:${f.fingerprint}" in:body`)}`) as { items?: Issue[] }).items ?? []).find((i) => (i.body ?? '').includes(marker(f)));
  if (existing?.state === 'open') return comment(existing.number, existing.html_url);
  if (existing) throw new Error(`${repo}#${existing.number} was closed for this finding; it is not reopened. Reopen it on GitHub, or reject this item`);
  const created = api.call('POST', `repos/${repo}/issues`, {
    title: f.proposal.title, body: issueBody(f, map),
    ...(map.type ? { type: map.type } : {}), ...(map.labels?.length ? { labels: map.labels } : {}), ...(map.milestone ? { milestone: map.milestone } : {}),
  }) as Issue;
  return { ref: `${repo}#${created.number}`, ...(created.html_url ? { url: created.html_url } : {}), note: `filed ${repo}#${created.number}` };
}
