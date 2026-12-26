/**
 * Whose work an agent's job is, told to the agent. A company server writes it into the member's own data folder, since
 * their jobs cannot read the company's records; on a person's computer it comes from the registry and their sign-in.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { aboutPerson } from './about.ts';
import { signedInEmployee } from './github-org.ts';
import { hasRegistry, resolve } from './people.ts';
import { preferences } from './preferences.ts';

export const WHOSE_FILE = 'whose-work.md';
export function whoseWork(root: string, home: string, api: GitHubApi = ghApi): string[] {
  const file = join(home, WHOSE_FILE);
  if (existsSync(file)) return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).slice(0, 80);
  const own = preferences(home, undefined).agents, words = own ? [`How they want you to work: ${own}`] : [];
  if (!hasRegistry(root)) return words;
  // Someone GitHub cannot vouch for now gets a job that knows less, not one that does not run.
  try { const p = resolve(root, signedInEmployee(root, api).employee.id); return [...(p ? aboutPerson(root, p) : []), ...words]; } catch { return words; }
}
