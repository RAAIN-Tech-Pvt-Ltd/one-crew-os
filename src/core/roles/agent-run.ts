/**
 * Runs a role assistant that reads through an agent (issues 165 and 243): what the role may read from GitHub is fetched
 * here and quoted as evidence, the agent is started in its read-only mode in this repository, and its answer is checked
 * like any other role's output. The agent has no way to write, and the role spends no more than its budget allows.
 */
import { hostname } from 'node:os';
import { runTask, type Deps } from '../agentops/runner.ts';
import { READ_ONLY_ARGS } from '../agentops/review.ts';
import { redact } from '../agentops/failures.ts';
import { askWithoutTools } from '../chat/agent.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import { LedgerStore } from '../ledger/store.ts';
import { ROLE_TIERS } from '../routing/kinds.ts';
import { isEnvTemplate } from '../standards/env-files.ts';
import type { GitHubApi } from './github.ts';
import { readSettings, type Pack, type RoleSettings, type Source } from './pack.ts';
import type { Fetched } from './prompt.ts';

const DAY = 864e5;
const REPOS = 5;
const cut = (s: string | null | undefined, n: number): string => (s ?? '').replace(/<!--[\s\S]*?-->/g, '').trim().slice(0, n);

interface User { login?: string }
interface IssueRow { number: number; title: string; body?: string | null; user?: User; assignees?: User[]; labels?: { name?: string }[]; created_at?: string; updated_at?: string; pull_request?: unknown }
interface PullRow { number: number; title: string; body?: string | null; user?: User; draft?: boolean; requested_reviewers?: User[]; created_at?: string; updated_at?: string; merged_at?: string | null; base?: { ref?: string } }
interface RunRow { id: number; name?: string; head_branch?: string; head_sha?: string; event?: string; status?: string; conclusion?: string | null; run_attempt?: number; created_at?: string }

const names = (u: User[] | undefined): string => (u ?? []).map((x) => x.login).filter(Boolean).join(', ') || 'nobody';

/** How each source a role may read from GitHub is read: the newest things first, each cut to what a reader needs. */
const FROM_API: Partial<Record<Source, (api: GitHubApi, repo: string, now: number) => Fetched[]>> = {
  issues: (api, repo) => (api.call('GET', `repos/${repo}/issues?state=open&sort=updated&per_page=50`) as IssueRow[]).filter((i) => !i.pull_request).map((i) => ({
    source: 'issues', ref: `${repo}#${i.number}`,
    text: `${i.title}\nopened by ${i.user?.login ?? '?'} ${i.created_at ?? ''}, last change ${i.updated_at ?? ''}, assigned to ${names(i.assignees)}, labels ${(i.labels ?? []).map((l) => l.name).join(', ') || 'none'}\n${cut(i.body, 1200)}`,
  })),
  'pull-requests': (api, repo, now) => {
    const open = (api.call('GET', `repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=30`) as PullRow[]).map((p) => ({
      source: 'pull-requests', ref: `${repo}#${p.number}`,
      text: `${p.title}\nopen${p.draft ? ', a draft' : ''}, by ${p.user?.login ?? '?'} since ${p.created_at ?? ''}, last change ${p.updated_at ?? ''}, waits for ${names(p.requested_reviewers)}\n${cut(p.body, 600)}`,
    }));
    const merged = (api.call('GET', `repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=30`) as PullRow[]).filter((p) => p.merged_at && now - Date.parse(p.merged_at) < 7 * DAY).slice(0, 15).map((p) => {
      const files = (api.call('GET', `repos/${repo}/pulls/${p.number}/files?per_page=100`) as { filename: string; status?: string }[]).slice(0, 60).map((f) => `${f.status ?? 'changed'} ${f.filename}`);
      return { source: 'pull-requests', ref: `${repo}#${p.number}`, text: `${p.title}\nmerged into ${p.base?.ref ?? '?'} ${p.merged_at}, by ${p.user?.login ?? '?'}\nfiles:\n${files.join('\n')}` };
    });
    return [...open, ...merged];
  },
  ci: (api, repo) => ((api.call('GET', `repos/${repo}/actions/runs?per_page=30`) as { workflow_runs?: RunRow[] }).workflow_runs ?? []).map((r) => ({
    source: 'ci', ref: `${repo} run ${r.id}`,
    text: `${r.name ?? 'a workflow'} on ${r.head_branch ?? '?'} at ${(r.head_sha ?? '').slice(0, 9)}, started by ${r.event ?? '?'} ${r.created_at ?? ''}: ${r.conclusion ?? r.status ?? 'unknown'}, attempt ${r.run_attempt ?? 1}`,
  })),
  releases: (api, repo) => (api.call('GET', `repos/${repo}/releases?per_page=5`) as { tag_name?: string; name?: string; published_at?: string; body?: string | null }[]).map((r) => ({
    source: 'releases', ref: `${repo} ${r.tag_name ?? ''}`.trim(), text: `${r.name ?? r.tag_name ?? 'a release'}, ${r.published_at ?? 'not published'}\n${cut(r.body, 1500)}`,
  })),
};

/** Files whose text is never fetched for an agent: they are where secrets are kept. */
const PRIVATE = /(^|\/)(\.env[^/]*|[^/]*\.(pem|key|p12|pfx|keystore)|id_[a-z0-9]+|credentials[^/]*|secrets?\.[^/]+)$/i;
const fileText = (api: GitHubApi, repo: string, path: string): string => {
  const r = api.call('GET', `repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`) as { content?: string; encoding?: string };
  return r.encoding === 'base64' && r.content ? Buffer.from(r.content, 'base64').toString('utf8') : '';
};
const treeOf = (api: GitHubApi, repo: string): string[] => ((api.call('GET', `repos/${repo}/git/trees/HEAD?recursive=1`) as { tree?: { path: string; type: string }[] }).tree ?? []).filter((t) => t.type === 'blob' && !/(^|\/)(node_modules|vendor|dist|build)\//.test(t.path)).map((t) => t.path);

/** What stands in for the folder when the agent has none: the list of files, the newest changes, and the first documents. */
const FILES_FROM_API: Partial<Record<Source, (api: GitHubApi, repo: string, now: number) => Fetched[]>> = {
  repository: (api, repo) => {
    const files = treeOf(api, repo), commits = (api.call('GET', `repos/${repo}/commits?per_page=5`) as { sha: string }[]).slice(0, 5);
    return [
      { source: 'repository', ref: repo, text: `${files.length} files:\n${files.slice(0, 800).join('\n')}${files.length > 800 ? '\n(the rest is not listed)' : ''}` },
      ...commits.map((x) => {
        const c = api.call('GET', `repos/${repo}/commits/${x.sha}`) as { commit?: { message?: string; author?: { date?: string } }; author?: User | null; files?: { filename: string; status?: string; patch?: string }[] };
        return { source: 'repository', ref: `${repo}@${x.sha.slice(0, 9)}`, text: redact(`${cut(c.commit?.message, 600)}\nby ${c.author?.login ?? '?'} ${c.commit?.author?.date ?? ''}\n${(c.files ?? []).filter((f) => !PRIVATE.test(f.filename) || isEnvTemplate(f.filename)).slice(0, 12).map((f) => `${f.status ?? 'changed'} ${f.filename}\n${cut(f.patch, 1500)}`).join('\n')}`) };
      }),
    ];
  },
  docs: (api, repo) => treeOf(api, repo).filter((f) => /\.mdx?$/i.test(f) && !PRIVATE.test(f)).sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b)).slice(0, 8)
    .map((f) => ({ source: 'docs', ref: `${repo}:${f}`, text: redact(cut(fileText(api, repo, f), 3000)) })),
};

export interface Gathered { evidence: Fetched[]; /** What the role reads and this run could not fetch, with the reason. */ missing: string[] }

/** Everything the role may read that is not in this folder, fetched with the person's own GitHub sign-in. */
export function gather(pack: Pick<Pack, 'sources'>, settings: Pick<RoleSettings, 'repositories'>, api: GitHubApi, now: number, /** The agent cannot open files, so code and documents are fetched too. */ apart = false): Gathered {
  const out: Gathered = { evidence: [], missing: [] };
  const READ = apart ? { ...FROM_API, ...FILES_FROM_API } : FROM_API;
  const remote = pack.sources.filter((s) => READ[s]);
  const repos = (settings.repositories ?? []).slice(0, REPOS);
  if (remote.length && !repos.length) return { evidence: [], missing: [`${remote.join(', ')}: no repository is named; onecrew role repositories <owner/name> names one, as does Set up on the Assistants page`] };
  for (const repo of repos) for (const source of remote) {
    try { out.evidence.push(...READ[source]!(api, repo, now)); } catch (e) { out.missing.push(`${source} of ${repo}: ${(e as Error).message.slice(0, 200)}`); }
  }
  if (remote.includes('issues')) {
    try { const me = (api.call('GET', 'user') as User).login; if (me) out.evidence.unshift({ source: 'issues', ref: 'the signed-in person', text: `The person this run is for is ${me} on GitHub.` }); } catch { /* the issues still say who holds them */ }
  }
  return out;
}

/** The answer's JSON object: agents add a sentence or a code fence around it. */
export function answerOf(text: string): unknown {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('the answer holds no JSON object');
  try { return JSON.parse(text.slice(start, end + 1)); } catch (e) { throw new Error(`the answer is not valid JSON: ${(e as Error).message}`); }
}

export interface Answer { text: string; /** What the agent said the run cost; absent when it does not say. */ costUsd?: number }
export type AskAgent = (pack: Pack, prompt: string) => Promise<Answer>;

/** What the company chose for this role; the role's own size of model where it chose none. */
function chosenFor(root: string, pack: Pack): { account?: string; model: string; effort?: 'low' | 'medium' | 'high' } {
  const c = readSettings(root).agents?.[pack.name] ?? {};
  return { ...(c.account ? { account: c.account } : {}), model: c.model ?? ROLE_TIERS[pack.model], ...(c.effort ? { effort: c.effort } : {}) };
}

/** The real one: an account chosen as for any task, read-only, on the role's size of model. */
export function askAgent(root: string, home: string, over: Partial<Deps> = {}): AskAgent {
  return async (pack, prompt) => {
    const store = over.store ?? new AgentOpsStore(home);
    if (!store.accounts().length) throw new Error('no coding agent account is set up for it: onecrew account add');
    const deps: Deps = { store, ledger: new LedgerStore(store.ledgerRoot(), hostname().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60) || 'machine'), ...over };
    const r = await runTask(deps, {
      prompt, cwd: root, title: pack.title, itemId: `role-${pack.name}`, phase: 'review', signals: { kind: 'review' }, ...chosenFor(root, pack), readOnly: true,
      argsFor: (provider) => (provider === 'other' || provider === 'opencode' ? [] : READ_ONLY_ARGS[provider]),
    });
    if (r.status === 'done') return { text: r.text, ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}) };
    throw new Error(r.status === 'failed' ? r.reason : `every account is at its limit until ${new Date(r.until).toISOString().slice(0, 16)}`);
  };
}

/** On a company server: the same question to an agent with no tools and no folder, so it knows only what was fetched. */
export const askApartFrom = (root: string, home: string, over: Partial<Deps> = {}): AskAgent => (pack, prompt) =>
  askWithoutTools(root, home, prompt, { title: pack.title, itemId: `role-${pack.name}`, phase: 'review', signals: { kind: 'review' }, ...chosenFor(root, pack) }, over);
