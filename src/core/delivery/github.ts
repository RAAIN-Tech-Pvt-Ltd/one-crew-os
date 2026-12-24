/**
 * The github-issue delivery target (issue 260). Each message becomes one issue in the target's repository and is never
 * repeated: the issue carries the message key in a hidden marker, a new version of the same message is a comment on it,
 * and an issue a person closed is not reopened. The body holds what every target gets (a title, the source and the Inbox
 * item), never evidence or detail, plus how to answer from the issue. Answers are read back by `pullAnswers`.
 */
import type { GitHubApi } from '../roles/github.ts';
import type { Message, Target } from './router.ts';

export const messageMarker = (key: string): string => `<!-- onecrew-message:${key} -->`;

interface Issue { number: number; state: string; body?: string | null }

/** The words a reply on the issue may start with, and what each does in the Inbox. */
export const ISSUE_COMMANDS = { '/approve': 'approve', '/reject': 'reject', '/return': 'return', '/done': 'done' } as const;

export function issueText(m: Message, text: string): string {
  const how = m.item
    ? `\n\nAnswer it in OneCrew OS (\`onecrew inbox show ${m.item}\`), or reply here with \`/approve\`, \`/reject <reason>\`, \`/return <what to fix>\` or \`/done\`. A reply counts only from a GitHub account that the company's employee registry knows, with the authority the role asks for. An answer anywhere closes this issue.`
    : '';
  return `${text}${how}\n\n${messageMarker(m.key)}`;
}

/**
 * Files the message, or comments on its issue when an earlier version has one. Returns the open issue as owner/name#n,
 * or nothing when a person already closed it: that issue is not reopened, and nothing waits on it.
 */
export function sendIssue(api: GitHubApi, target: Target, m: Message, text: string, known?: string): string | undefined {
  const repo = target.repo!;
  const number = known ? Number(known.split('#')[1]) : undefined;
  const found: Issue | undefined = number
    ? (api.call('GET', `repos/${repo}/issues/${number}`) as Issue)
    : ((api.call('GET', `search/issues?q=${encodeURIComponent(`repo:${repo} is:issue "onecrew-message:${m.key}" in:body`)}`) as { items?: Issue[] }).items ?? []).find((i) => (i.body ?? '').includes(messageMarker(m.key)));
  if (found) {
    if (found.state !== 'open') return undefined;
    api.call('POST', `repos/${repo}/issues/${found.number}/comments`, { body: `Updated: ${text}` });
    return `${repo}#${found.number}`;
  }
  const made = api.call('POST', `repos/${repo}/issues`, { title: `[${m.severity}] ${m.title}`.slice(0, 250), body: issueText(m, text) }) as Issue;
  return `${repo}#${made.number}`;
}

/** Closes an issue that a message opened, saying why; an issue already closed is left as it is. */
export function closeIssue(api: GitHubApi, ref: string, why: string): void {
  const [repo, n] = ref.split('#');
  const issue = api.call('GET', `repos/${repo}/issues/${n}`) as Issue;
  if (issue.state !== 'open') return;
  api.call('POST', `repos/${repo}/issues/${n}/comments`, { body: why });
  api.call('PATCH', `repos/${repo}/issues/${n}`, { state: 'closed', state_reason: 'completed' });
}

export interface IssueReply { id: number; userId: number; login: string; answer: (typeof ISSUE_COMMANDS)[keyof typeof ISSUE_COMMANDS]; reason: string }

/** The answers on an issue after the comment `after`, oldest first: a comment whose first word is one of the commands. */
export function issueReplies(api: GitHubApi, ref: string, after = 0): { replies: IssueReply[]; last: number } {
  const [repo, n] = ref.split('#');
  const comments = api.call('GET', `repos/${repo}/issues/${n}/comments?per_page=100`) as { id: number; body?: string; user?: { id?: number; login?: string; type?: string } }[];
  let last = after;
  const replies: IssueReply[] = [];
  for (const c of comments) {
    if (c.id <= after) continue;
    last = Math.max(last, c.id);
    const m = /^\s*(\/approve|\/reject|\/return|\/done)\b[ \t]*(.*)/i.exec(c.body ?? '');
    if (!m || !c.user?.id || c.user.type === 'Bot') continue;
    replies.push({ id: c.id, userId: c.user.id, login: c.user.login ?? String(c.user.id), answer: ISSUE_COMMANDS[m[1]!.toLowerCase() as keyof typeof ISSUE_COMMANDS], reason: m[2]!.split('\n')[0]!.trim() });
  }
  return { replies, last };
}
