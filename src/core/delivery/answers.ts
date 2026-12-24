/**
 * Answering from a channel (issue 260): a reply on a GitHub issue that a message opened answers its Inbox item, as
 * `onecrew inbox` would. Who replied is the GitHub account's numeric id, which GitHub vouches for; it counts only when
 * the company's employee registry maps that id to an active employee, and the role's owner check then applies as in the
 * terminal. With no registry nobody can be verified, so no reply is taken. Each reply gets one answer on the issue saying
 * what happened; the issue closes on the next flush once the item is answered, wherever that happened.
 */
import type { GitHubApi } from '../roles/github.ts';
import { hasRegistry, resolve } from '../company/people.ts';
import { answerItem } from '../roles/service.ts';
import { config, markRead, opened } from './router.ts';
import { issueReplies } from './github.ts';

export interface Pulled { answered: number; refused: number; read: number }

export async function pullAnswers(root: string, dir: string, api: GitHubApi, o: { home?: string; now?: number } = {}): Promise<Pulled> {
  const c = config(root);
  const out: Pulled = { answered: 0, refused: 0, read: 0 };
  for (const op of opened(dir)) {
    const target = c.targets.find((t) => t.name === op.target);
    if (target?.kind !== 'github-issue' || !op.item) continue;
    const { replies, last } = issueReplies(api, op.ref, op.seenComment ?? 0);
    out.read++;
    const [repo, n] = op.ref.split('#');
    const say = (body: string): void => { api.call('POST', `repos/${repo}/issues/${n}/comments`, { body }); };
    for (const r of replies) {
      const employee = hasRegistry(root) ? resolve(root, r.userId) : undefined;
      if (!employee) {
        out.refused++;
        say(`@${r.login}: not taken. ${hasRegistry(root) ? 'This GitHub account is not an active employee in the company\'s registry.' : 'The company has no employee registry, so a reply here cannot be verified; answer in OneCrew OS instead.'}`);
        continue;
      }
      if ((r.answer === 'reject' || r.answer === 'return') && !r.reason) { out.refused++; say(`@${r.login}: not taken. \`${r.answer === 'reject' ? '/reject' : '/return'}\` needs a reason after it.`); continue; }
      try {
        await answerItem({ root, ...(o.home ? { home: o.home } : {}) }, op.item, r.answer, { ...(r.reason ? { reason: r.reason } : {}), as: { id: employee.employee.id }, ...(o.now ? { now: o.now } : {}) });
        out.answered++;
        say(`Taken: ${r.answer} by ${employee.employee.id} (@${r.login}).`);
        break;
      } catch (e) {
        out.refused++;
        say(`@${r.login}: not taken. ${(e as Error).message.replace(/^refused: /, '').slice(0, 300)}`);
      }
    }
    markRead(dir, op.target, op.key, last);
  }
  return out;
}
