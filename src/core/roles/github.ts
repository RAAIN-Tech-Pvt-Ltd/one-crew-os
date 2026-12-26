/**
 * The GitHub issue output. An approved proposal becomes one issue, filled to the repository's issue form, and never a
 * second one: the issue carries the finding's fingerprint in a hidden marker, an open issue with that marker gets a
 * comment instead, and a closed one stays closed. The body carries no agent signature; who did
 * the work is in the finding's history. Nothing is closed, deleted or merged here.
 */
import { refused } from '../git/refused.ts';
import { spawnSync } from 'node:child_process';
import type { Finding, IssueType } from './store.ts';

export interface GitHubApi { call(method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown): unknown }

/** The real seam: `gh api`, with the person's own GitHub sign-in. */
export const ghApi: GitHubApi = {
  call(method, path, body) {
    const args = ['api', '-X', method, path, ...(body !== undefined ? ['--input', '-'] : [])];
    const r = spawnSync('gh', args, { encoding: 'utf8', windowsHide: true, input: body !== undefined ? JSON.stringify(body) : undefined });
    if (r.error || r.status !== 0) throw refused(`${method} ${path}`, r.error?.message ?? (r.stderr || r.stdout));
    return r.stdout.trim() ? JSON.parse(r.stdout) : {};
  },
};

/** How a repository's issues are filed: its form's headings in order, and the type, labels and milestone to set. */
export interface IssueMapping { headings: string[]; type?: string; labels?: string[]; milestone?: number }
export const DEFAULT_MAPPING: IssueMapping = { headings: ['Summary', 'Context', 'Evidence', 'Acceptance criteria'] };

export const marker = (f: Pick<Finding, 'fingerprint'>): string => `<!-- onecrew-finding:${f.fingerprint} -->`;

const evidenceLines = (f: Finding): string => f.evidence.map((e) => `- ${e.source}: ${e.ref}`).join('\n');

/** The issue's text: every heading of the form, from the proposal's sections or, where it has none, from the finding. */
export function issueText(f: Finding, map: IssueMapping): string {
  const given = f.proposal?.sections ?? {};
  const fallback: Record<string, string> = {
    Summary: f.title,
    Context: f.detail || f.title,
    Evidence: evidenceLines(f),
    'Acceptance criteria': `- [ ] ${f.title}, confirmed when the ${f.role} role no longer finds it`,
  };
  const missing = map.headings.filter((h) => !(given[h] ?? fallback[h])?.trim());
  if (missing.length) throw new Error(`the proposal leaves ${missing.join(', ')} empty; it is not filed with an empty section`);
  return map.headings.map((h) => `### ${h}\n\n${(given[h] ?? fallback[h])!.trim()}`).join('\n\n');
}

/** What repositories call each kind of issue, in the order they are looked for. */
const NAMES: Record<IssueType, RegExp[]> = {
  bug: [/^(type[:/ ]*)?bug$/i, /^defect$/i], improvement: [/^(type[:/ ]*)?improvement$/i, /^(type[:/ ]*)?enhancement$/i, /^(feature|user story)$/i],
  gap: [/^gap$/i, /^(type[:/ ]*)?(improvement|enhancement)$/i, /^(feature|user story)$/i, /^task$/i], feature: [/^(type[:/ ]*)?(feature|user story)$/i, /^enhancement$/i], task: [/^(type[:/ ]*)?task$/i, /^chore$/i],
};
const first = (names: readonly string[], kind: IssueType): string | undefined => { for (const re of NAMES[kind]) { const n = names.find((x) => re.test(x)); if (n) return n; } return undefined; };
/** The type and the label of a kind of issue, among those the repository already has. None is ever created. */
export function chooseKind(kind: IssueType, types: readonly string[], labels: readonly string[]): { type?: string; label?: string } {
  const type = first(types, kind), label = first(labels, kind);
  return { ...(type ? { type } : {}), ...(label ? { label } : {}) };
}
function kindOn(api: GitHubApi, repo: string, kind: IssueType): { type?: string; label?: string } {
  const names = (path: string): string[] => { const r = api.call('GET', path); return Array.isArray(r) ? r.map((x: { name?: unknown }) => String(x.name ?? '')) : []; };
  let types: string[] = [];
  // Only an organization has issue types, and a personal account answers that there are none.
  try { types = names(`orgs/${repo.split('/')[0]}/issue-types`); } catch { /* no types there */ }
  return chooseKind(kind, types, names(`repos/${repo}/labels?per_page=100`));
}

interface Issue { number: number; state: string; html_url?: string; body?: string | null }

/** The comment an issue gets when its finding is seen again. */
export const seenAgain = (f: Finding): string => `Seen again by the ${f.role} role (${f.history.at(-1)?.change ?? 'seen again'}), ${f.seen} times in all.\n\n${evidenceLines(f)}`.trim();

/** The issue as the person approved it; where the issue is there already, `text` is the comment. */
export interface NewIssue { repo: string; title: string; text: string; type?: IssueType }

/**
 * Files the issue, or comments on the open one it already has for this finding. One that was closed is not reopened:
 * the new issue names it. Returns what happened, for the Inbox.
 */
export function fileIssue(api: GitHubApi, f: Finding, i: NewIssue, map: IssueMapping = DEFAULT_MAPPING): { ref: string; url?: string; note: string } {
  const { repo } = i;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('the proposal names no repository as owner/name');
  const known = f.output?.kind === 'github-issue' && f.output.ref.startsWith(`${repo}#`) ? Number(f.output.ref.split('#')[1]) : undefined;
  const existing: Issue | undefined = known
    ? (api.call('GET', `repos/${repo}/issues/${known}`) as Issue)
    : ((api.call('GET', `search/issues?q=${encodeURIComponent(`repo:${repo} is:issue "onecrew-finding:${f.fingerprint}" in:body`)}`) as { items?: Issue[] }).items ?? []).filter((x) => (x.body ?? '').includes(marker(f))).sort((a, b) => Number(b.state === 'open') - Number(a.state === 'open') || b.number - a.number)[0];
  if (existing?.state === 'open') {
    api.call('POST', `repos/${repo}/issues/${existing.number}/comments`, { body: known ? i.text : seenAgain(f) });
    return { ref: `${repo}#${existing.number}`, ...(existing.html_url ? { url: existing.html_url } : {}), note: `Commented on ${repo}#${existing.number}` };
  }
  const kind = i.type ? kindOn(api, repo, i.type) : {}, type = map.type ?? kind.type, labels = [...new Set([...(map.labels ?? []), ...(kind.label ? [kind.label] : [])])];
  const created = api.call('POST', `repos/${repo}/issues`, {
    title: i.title, body: [i.text, ...(existing ? [`Came back after #${existing.number} was closed.`] : []), marker(f)].join('\n\n'),
    ...(type ? { type } : {}), ...(labels.length ? { labels } : {}), ...(map.milestone ? { milestone: map.milestone } : {}),
  }) as Issue;
  return { ref: `${repo}#${created.number}`, ...(created.html_url ? { url: created.html_url } : {}), note: `Created ${repo}#${created.number}` };
}
