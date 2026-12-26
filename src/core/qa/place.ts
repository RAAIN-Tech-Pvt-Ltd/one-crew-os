/**
 * Testing the app where it already runs: dev, test, staging or production. Which cases run there is the environment's own
 * choice (`tests`), else the tag it allows (`only`), else the ones tagged smoke. The result is a status on the commit that
 * is deployed there, so GitHub, the release and the company server all read the same one.
 */
import type { GitHubApi } from '../roles/github.ts';
import { places } from '../release/environments.ts';
import { CONTEXT } from './pull.ts';
import type { QaRun } from './runs.ts';
import { environmentsOf, type QaSettings } from './settings.ts';

/** GitHub and hosts write names their own way: Production is production. */
export const environmentNamed = (s: QaSettings, name: string): string | undefined => environmentsOf(s).find((e) => e.toLowerCase() === name.trim().toLowerCase());

export function casesOn(root: string, env: string, workspace = root): string[] {
  const e = places(root, workspace).find((x) => x.name === env);
  return (e?.tests ?? (e?.only ? `tag:${e.only}` : 'tag:smoke')).split(' ');
}

export const placeContext = (env: string): string => `${CONTEXT}/${env}`;
/** The commit that was deployed there last, when GitHub was told of it. */
export function deployedOn(api: GitHubApi, repo: string, env: string): string | undefined {
  const d = (api.call('GET', `repos/${repo}/deployments?environment=${encodeURIComponent(env)}&per_page=1`) as { sha?: string }[])[0];
  return typeof d?.sha === 'string' ? d.sha : undefined;
}
export function sayOn(api: GitHubApi, repo: string, sha: string, env: string, run: QaRun, said: string): void {
  const state = run.cases.some((c) => c.state === 'failed') ? 'failure' : run.cases.every((c) => c.state === 'passed') ? 'success' : 'error', at = process.env.GITHUB_RUN_ID;
  api.call('POST', `repos/${repo}/statuses/${sha}`, { state, context: placeContext(env), description: said.slice(0, 140), ...(at ? { target_url: `https://github.com/${repo}/actions/runs/${at}` } : {}) });
}
