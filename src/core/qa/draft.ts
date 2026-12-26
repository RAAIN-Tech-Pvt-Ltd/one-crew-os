/** Drafting cases from a document, an issue or a part of the app: one function for `qa plan` and the QA page. */
import { join } from 'node:path';
import { askModel, type Ask } from '../agentops/ask.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import { originRepo } from '../hub/report.ts';
import { dataHome } from '../paths.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import type { Target } from './cases.ts';
import { casesFromText, fromIssue, fromRequirements, fromRoutes, propose, type Draft } from './plan.ts';
import { routesIn } from './routes.ts';

export interface DraftSource { from?: string; /** What to test, in a person's own words. */ prompt?: string; issue?: number; module?: string; /** Page numbers separated by commas, or `all`. */ pick?: string; repo?: string; target: Target }
export const noRoutes = (module: string): string => `No page or screen was found in ${module}. Its router may build them while it runs; write the case by hand, or name the folder of the router.`;

export async function draftCases(root: string, s: DraftSource, o: { now: number; home?: string; api?: GitHubApi; ask?: Ask }): Promise<Draft> {
  if (s.from !== undefined) {
    const ask = o.ask ?? askModel(root, new AgentOpsStore(join(o.home ?? dataHome(), 'agentops')), { kind: 'test', itemId: 'qa:plan', title: `Write test cases from ${s.from}` });
    return propose(root, s.from, await fromRequirements(root, s.from, ask, s.target), o.now, o.home);
  }
  if (s.prompt !== undefined) {
    const words = s.prompt.trim();
    if (words.length < 8) throw new Error('say what to test in a sentence, such as "A guest can check out with a coupon"');
    if (words.length > 20_000) throw new Error('that is too long for one request; save it as a document and use --from');
    const ask = o.ask ?? askModel(root, new AgentOpsStore(join(o.home ?? dataHome(), 'agentops')), { kind: 'test', itemId: 'qa:plan', title: 'Write test cases from a request' });
    return propose(root, 'your request', await casesFromText('a request', words, ask, s.target), o.now, o.home);
  }
  if (s.issue !== undefined) {
    const repo = s.repo ?? originRepo(root);
    if (!Number.isInteger(s.issue) || s.issue < 1) throw new Error('--issue takes the issue\'s number');
    if (!repo) throw new Error('this repository has no GitHub remote; name one with --repo <owner/name>');
    return propose(root, `issue ${s.issue}`, fromIssue(o.api ?? ghApi, repo, s.issue, s.target), o.now, o.home);
  }
  if (s.module !== undefined) {
    const routes = routesIn(root, s.module);
    if (!routes.length) throw new Error(noRoutes(s.module));
    const picked = (s.pick ?? 'all') === 'all' ? routes : s.pick!.split(',').map((x) => { const r = routes[Number(x) - 1]; if (!r) throw new Error(`there is no page ${x} in that list`); return r; });
    return propose(root, `module ${s.module}`, fromRoutes(s.module, picked), o.now, o.home);
  }
  throw new Error('say where the cases come from: --prompt "<what to test>", --from <file.md>, --issue <n> or --module <path>');
}
