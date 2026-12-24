/** Who a GitHub username is: the number GitHub never changes, which the employee registry keeps. */
import type { GitHubApi } from '../roles/github.ts';

export function identity(login: string, api: GitHubApi): { id: number; login: string } {
  if (!/^[A-Za-z\d](?:[A-Za-z\d-]{0,38})$/.test(login)) throw new Error(`'${login}' is not a GitHub username`);
  const u = api.call('GET', `users/${login}`) as { id?: unknown; login?: unknown } | null;
  if (typeof u?.id !== 'number' || typeof u.login !== 'string') throw new Error(`GitHub knows no user ${login}`);
  return { id: u.id, login: u.login };
}
