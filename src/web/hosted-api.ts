/**
 * What each person may read and do in the web app of a company server. The registry decides, read again for every
 * request: everyone has the directory, their own decisions, the chat and their own jobs; a company owner or system
 * administrator also runs the company and the server; an auditor reads and changes nothing. What is not listed here does
 * not exist on a server. Everything is done as the person signed in, whatever a request names, and saved as them.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { accountEnv, addAccount } from '../core/agentpane/connect.ts';
import { AgentOpsStore } from '../core/agentops/store.ts';
import { which } from '../core/agents/providers.ts';
import { signInChecker } from '../core/agents/sign-in.ts';
import { chatAccounts, chatAgent, setChatAgent } from '../core/chat/agent.ts';
import type { ChatService } from '../core/chat/service.ts';
import { authorityFor } from '../core/company/decisions.ts';
import type { Resolved } from '../core/company/people.ts';
import { runCompanySetup } from '../core/company/setup.ts';
import { onecrewEntry } from '../core/entry.ts';
import { connectOrigin, originOf, saveCompany, syncCompany } from '../core/host/company-git.ts';
import { apiAs, hostState } from '../core/host/first-run.ts';
import { members as memberList, type Launch, type Members } from '../core/host/members.ts';
import { REMOTE, type Computers } from '../core/host/remote-runs.ts';
import { addHostRepo, hostRepos, refreshHostRepos, removeHostRepo } from '../core/host/repos.ts';
import { originRepo } from '../core/knowledge/scope.ts';
import { ghApi } from '../core/roles/github.ts';
import { companyPagesApi } from './company-pages.ts';
import { repoPagesApi } from './repo-pages.ts';
import type { WebAction } from './server.ts';
import { setupPageApi } from './setup-page.ts';

export const manages = (p: Resolved): boolean => p.authority === 'company_owner' || p.authority === 'system_administrator';

export interface PersonApi { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> }
interface SignIns { at: number; github: boolean; installed: boolean; chat: { id: string; signedIn: boolean }[] }

export interface HostedApi {
  forPerson: (p: Resolved) => PersonApi;
  save: (p: Resolved, message: string) => string[];
  refresh: () => void;
  signIns: () => Promise<SignIns>;
  signInsChanged: () => void;
  githubSignIn: () => Launch;
  chatSignIn: () => Launch;
  screen: () => Launch;
}

const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} is required`); return v.trim(); };

export function hostedApi(o: { root: string; home: string; origin: string; chat: ChatService; members: Members; computers: Computers; now: () => number }): HostedApi {
  const { root, home, chat, members, computers, now } = o;
  const agentops = new AgentOpsStore(join(home, 'agentops'));

  let sync: { at: number; problem?: string } | undefined;
  const synced = (problem?: string): void => { sync = { at: now(), ...(problem ? { problem } : {}) }; };
  const save = (p: Resolved, message: string): string[] => {
    const r = saveCompany(root, { id: p.employee.id, githubId: p.employee.githubId, login: p.employee.login }, message);
    synced(r.problem);
    return r.problem ? [`Saved on the server, but not sent to the company repository: ${r.problem}`] : [];
  };

  let known: SignIns | undefined;
  /** Asking the programs takes a second or two, so an answer is kept for a minute and dropped when a sign-in ends. */
  async function signIns(): Promise<SignIns> {
    if (known && now() - known.at < 60_000) return known;
    const path = await which('claude');
    const github = spawnSync('gh', ['auth', 'status'], { windowsHide: true, timeout: 20_000 }).status === 0;
    const accounts = agentops.accounts().filter((a) => a.provider === 'claude');
    const signedIn = await Promise.all(accounts.map((a) => (a.auth === 'api-key' ? Boolean(process.env[a.secretRef ?? '']) : signInChecker({ env: accountEnv(a.id, process.env, agentops) }).signedIn('claude', path))));
    known = { at: now(), github, installed: path !== null, chat: accounts.map((a, i) => ({ id: a.id, signedIn: signedIn[i]! })) };
    return known;
  }

  // One setup conversation for the server; it acts as the person who began it.
  let setupBy: Resolved | undefined;
  const setup = setupPageApi({
    root, home,
    // The Company OS parts only: a server has no project of its own to set up.
    run: async (io) => {
      const by = setupBy!;
      await runCompanySetup({ say: io.say, ask: io.ask, api: apiAs(by.employee, ghApi) }, { root, yes: false });
      for (const line of save(by, 'Set up the company')) io.say(line);
      return { root } as Awaited<ReturnType<typeof import('../core/setup.ts').runSetup>>;
    },
  });

  function forPerson(p: Resolved): PersonApi {
    const me = p.employee.id, boss = manages(p), all = boss || p.authority === 'auditor';
    const company = companyPagesApi(root, apiAs(p.employee, ghApi));
    const people = async (): Promise<{ people: { id: string; status: string }[] }> => (await company.endpoints.people!(new URLSearchParams())) as { people: { id: string; status: string }[] };
    const recorded = (name: string): WebAction => {
      const a = company.actions[name]!;
      return { ...a, run: async (b) => {
        const r = (await a.run({ ...b, by: 'me' })) as { said: string; lines?: string[] };
        const problem = save(p, r.said);
        return problem.length ? { ...r, lines: [...(r.lines ?? []), ...problem] } : r;
      } };
    };
    const api: PersonApi = {
      endpoints: {
        people: async () => {
          const full = await people();
          if (all) return { ...full, canManage: boss };
          // Colleagues are a directory: what each may reach and how their onboarding stands is not everyone's to read.
          return { ...full, choices: { departments: [], authorities: [], needsDecision: true, hiring: [], teams: [] }, canManage: false,
            people: full.people.filter((x) => x.status === 'active').map((x) => (x.id === me ? x : { ...x, authority: '', teams: [], access: {}, heldBelow: [], onboarding: null, decision: undefined })) };
        },
        decisions: async (q) => {
          const full = (await company.endpoints.decisions!(q)) as { decisions: { action: string; proposedBy: string }[] };
          return all ? full : { ...full, decisions: full.decisions.filter((d) => d.proposedBy === me || (authorityFor(root, d.action) ?? []).includes(p.authority)) };
        },
        work: (q) => {
          const here = originRepo(root);
          if (!all && !(here && Object.keys(p.access).some((r) => r.toLowerCase() === here.toLowerCase()))) throw new Error('The company work map is for people whose teams have the company repository.');
          return repoPagesApi(root).endpoints.work!(q);
        },
        // Their own computers only: what a workspace holds is shown to the person whose computer it is.
        pipeline: (q) => computers.view(me, q.get('computer') ?? ''),
        chat: () => { const here = chat.agent() !== undefined; return { messages: chat.view(me), ready: true, answers: here ? 'server' : 'computer' }; },
        server: async () => ({
          mode: 'server', address: o.origin, company: hostState(root).company ?? '', you: me, manages: boss, access: Object.keys(p.access).sort(), mine: members.view(me),
          ...(boss ? {
            signIns: await signIns(), chat: { ...chatAgent(home), accounts: chatAccounts(root, home, true) },
            origin: originOf(root), sync: sync ?? null, repos: hostRepos(home), noJobs: members.why(), allowed: memberList(home).map((m) => m.id),
            employees: (await people()).people.filter((x) => x.status === 'active').map((x) => x.id),
          } : {}),
        }),
        ...(boss ? setup.endpoints : {}),
      },
      actions: {
        'chat-ask': { run: (b) => { const r = chat.ask(me, b.question); void r.done; return { id: r.id, state: r.state }; } },
        'chat-clear': { run: () => { chat.clear(me); return { said: 'The conversation is cleared.' }; } },
        // Their agent then works by itself and is billed to them, so the page confirms it.
        'job-add': { confirm: true, run: (b) => ({ said: members.addJob(me, { id: text(b.id, 'a name'), at: text(b.at, 'when it runs'), repo: text(b.repo, 'a repository'), agent: text(b.agent, 'an agent'), prompt: text(b.prompt, 'what it does'), budget: text(b.budget, 'a budget'), mode: text(b.mode, 'how it is delivered') }) }) },
        'job-change': { run: (b) => ({ said: members.changeJob(me, text(b.id, 'a job'), text(b.what, 'what to do')) }) },
        'job-history': { run: () => ({ said: 'What your jobs did', lines: members.history(me).split('\n') }) },
      },
    };
    for (const n of REMOTE) api.actions[n] = { confirm: n.startsWith('release-') && n !== 'release-plan', run: (b) => { const a = computers.ask(me, typeof b.computer === 'string' ? b.computer : '', n, b); return { said: 'Your computer is asked to do it', id: a.id }; } };
    if (p.authority !== 'auditor') for (const n of ['decision-propose', 'decision-approve', 'decision-reject']) api.actions[n] = recorded(n);
    if (!boss) return api;
    for (const n of ['people-add', 'people-import', 'people-onboard']) api.actions[n] = recorded(n);
    for (const [n, a] of Object.entries(setup.actions)) {
      api.actions[n] = { ...a, run: (b) => {
        const busy = ['running', 'waiting'].includes(setup.session.view().status);
        if (busy && setupBy && setupBy.employee.id !== me) throw new Error(`${setupBy.employee.id} is setting up the company; wait until they finish`);
        if (n === 'setup-start' && !busy) setupBy = p;
        return a.run(b);
      } };
    }
    const mine: Record<string, WebAction> = {
      'server-chat-agent': { run: (b) => {
        const s = setChatAgent(root, home, { account: String(b.account ?? ''), model: String(b.model ?? ''), effort: String(b.effort ?? '') }, true);
        return { said: s.account ? `The chat answers with ${[s.account, s.model, s.effort && `${s.effort} thinking`].filter(Boolean).join(', ')}.` : 'The chat uses whichever of its accounts has room.' };
      } },
      'server-chat-remove': { confirm: true, run: (b) => {
        const id = text(b.id, 'an account');
        if (!agentops.accounts().some((a) => a.id === id)) throw new Error(`no account ${id}`);
        agentops.saveAccounts(agentops.accounts().filter((a) => a.id !== id));
        known = undefined;
        return { said: `${id} no longer answers the chat.` };
      } },
      'server-origin': { confirm: true, run: (b) => { const r = connectOrigin(root, text(b.repo, 'the repository')); synced(); return { said: `The company repository is connected${r.pushed ? ' and up to date' : ''}.` }; } },
      'server-sync': { run: () => {
        const r = syncCompany(root);
        refreshHostRepos(home);
        synced(r.problem);
        if (r.problem) throw new Error(r.problem);
        return { said: r.pushed ? 'Everything is up to date.' : 'The copies are up to date. The company repository is only on this server.' };
      } },
      'server-repo-add': { run: (b) => { const r = addHostRepo(home, text(b.repo, 'the repository')); return { said: `The chat can answer from ${r.repo}, for people whose teams have it.` }; } },
      'server-repo-remove': { confirm: true, run: (b) => { const r = text(b.repo, 'the repository'); removeHostRepo(home, r); return { said: `${r} is no longer kept here.` }; } },
      'server-member': { confirm: true, run: (b) => {
        const id = text(b.id, 'a person'), on = b.on === true;
        members.allow(id, on, me);
        members.tend();
        return { said: on ? `${id} can run their own jobs here.` : `${id}'s jobs here are stopped.` };
      } },
    };
    Object.assign(api.actions, mine);
    return api;
  }

  return {
    forPerson, save, signIns,
    signInsChanged: () => { known = undefined; },
    refresh: () => { synced(syncCompany(root).problem); refreshHostRepos(home); },
    githubSignIn: () => ({ command: 'sh', args: ['-c', 'gh auth login --hostname github.com --git-protocol https --web && gh auth setup-git'], env: process.env, cwd: home }),
    // The account is made when someone signs it in, so an unused one never looks connected.
    chatSignIn: () => { const id = (agentops.accounts().find((a) => a.id === 'chat') ?? addAccount('claude', 'chat', agentops)).id; return { command: 'claude', args: ['auth', 'login'], env: accountEnv(id, process.env, agentops), cwd: home }; },
    screen: () => ({ command: process.execPath, args: [onecrewEntry(), 'deck'], env: process.env, cwd: root }),
  };
}
