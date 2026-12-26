/**
 * What each person may read and do in the web app of a company server. The registry decides, read again for every
 * request: everyone has the directory, their own decisions, the chat and their own jobs; a company owner or system
 * administrator also runs the company and the server; an auditor reads and changes nothing. What is not listed here does
 * not exist on a server. Everything is done as the person signed in, whatever a request names, and saved as them.
 */
import { updatePageApi } from './update-page.ts';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { accountEnv, addAccount } from '../core/agentpane/connect.ts';
import { AgentOpsStore } from '../core/agentops/store.ts';
import { which } from '../core/agents/providers.ts';
import { signInChecker } from '../core/agents/sign-in.ts';
import { chatAccounts, chatAgent, setChatAgent } from '../core/chat/agent.ts';
import type { ChatService } from '../core/chat/service.ts';
import type { Fetch } from '../core/delivery/services.ts';
import { byEngine, SERVER_RUNNER, type Assistants } from '../core/host/assistants.ts';
import { connectDriveKey, driveState, forgetDriveKey, readKept } from '../core/host/drive-key.ts';
import type { GitHubWork } from '../core/host/github-work.ts';
import { readSettings } from '../core/roles/pack.ts';
import { packsAt } from '../core/roles/service.ts';
import { approvalBlock, authorityFor, find } from '../core/company/decisions.ts';
import type { Resolved } from '../core/company/people.ts';
import { onecrewEntry } from '../core/entry.ts';
import { connectOrigin, originOf, saveCompany, syncCompany } from '../core/host/company-git.ts';
import { apiAs, hostState } from '../core/host/first-run.ts';
import { githubLogin, members as memberList, type Launch, type Members } from '../core/host/members.ts';
import { findInstallation, readApp, type GitHubKeeper } from '../core/host/github-app.ts';
import { endGoogle, endSlack } from '../core/host/org-services.ts';
import type { ConnectDesk } from './connect.ts';
import { REMOTE, type Computers } from '../core/host/remote-runs.ts';
import { addHostRepo, hostRepos, refreshHostRepos, removeHostRepo } from '../core/host/repos.ts';
import { originRepo } from '../core/knowledge/scope.ts';
import { ghApi } from '../core/roles/github.ts';
import { chatAppsApi } from './chat-apps-page.ts';
import { companyPagesApi } from './company-pages.ts';
import { modelsPageApi } from './models-page.ts';
import { rolePagesApi, told, answersOf } from './pages.ts';
import { repoPagesApi } from './repo-pages.ts';
import type { WebAction } from './server.ts';
import { setupPageApi } from './setup-page.ts';
import { socialPageApi } from './social-page.ts';
import { ACTION as POST_ACTION } from '../core/social/approval.ts';

export const manages = (p: Resolved): boolean => p.employee.status === 'active' && (p.authority === 'company_owner' || p.authority === 'system_administrator');

export interface PersonApi { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction>; /** The pictures and videos of a post. */ media?: (name: string) => { file: string; type: string } | undefined; /** The browser comes back from a social platform. */ social?: (address: string) => Promise<string> }
interface SignIns { at: number; github: boolean; installed: boolean; chat: { id: string; signedIn: boolean }[] }

export interface HostedApi {
  forPerson: (p: Resolved, session?: string) => PersonApi;
  save: (p: Resolved, message: string) => string[];
  refresh: () => void;
  signIns: () => Promise<SignIns>;
  signInsChanged: () => void;
  githubSignIn: () => Launch;
  chatSignIn: () => Launch;
  screen: () => Launch;
}

const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} is required`); return v.trim(); };

export function hostedApi(o: { desk: ConnectDesk; keeper: GitHubKeeper; root: string; home: string; origin: string; chat: ChatService; members: Members; computers: Computers; assistants: Assistants; github: GitHubWork; now: () => number; chatFetch?: Fetch }): HostedApi {
  const { desk, keeper, root, home, chat, members, computers, assistants, github, now } = o;
  const agentops = new AgentOpsStore(join(home, 'agentops'));

  let sync: { at: number; problem?: string } | undefined;
  const synced = (problem?: string): void => { sync = { at: now(), ...(problem ? { problem } : {}) }; };
  const save = (p: Resolved, message: string): string[] => {
    const r = saveCompany(root, { id: p.employee.id, githubId: p.employee.githubId, login: p.employee.login }, message);
    synced(r.problem);
    return r.problem ? [`Saved on the server, but not sent to the company repository: ${r.problem}`] : [];
  };

  const ours = (p: Resolved, asked: string[]): void => {
    const may = new Set(github.repos(p).map((r) => r.repo.toLowerCase()));
    for (const r of asked) if (!may.has(r.trim().toLowerCase())) throw new Error(`${r} is not one of the company's repositories`);
  };

  let known: SignIns | undefined;
  /** Asking the programs takes a second or two, so an answer is kept for a minute and dropped when a sign-in ends. */
  async function signIns(): Promise<SignIns> {
    if (known && now() - known.at < 60_000) return known;
    const path = await which('claude');
    // Only the account in use counts: one that somebody signed out elsewhere would make all of them look signed out.
    const github = readApp(home)?.installation ? keeper.problem === undefined : spawnSync('gh', ['auth', 'status', '--hostname', 'github.com', '--active'], { windowsHide: true, timeout: 20_000 }).status === 0;
    const accounts = agentops.accounts().filter((a) => a.provider === 'claude');
    const signedIn = await Promise.all(accounts.map((a) => (a.auth === 'api-key' ? Boolean(process.env[a.secretRef ?? '']) : signInChecker({ env: accountEnv(a.id, process.env, agentops) }).signedIn('claude', path))));
    known = { at: now(), github, installed: path !== null, chat: accounts.map((a, i) => ({ id: a.id, signedIn: signedIn[i]! })) };
    return known;
  }

  // One setup conversation for the server; it acts as the person who began it.
  let setupBy: Resolved | undefined;
  /** Whose GitHub sign-in the parts are read with: the person setting up, or looking at where they stand. */
  let asked: Resolved | undefined;
  const setup = setupPageApi({
    root, home,
    hosted: () => ({ api: apiAs(asked!.employee, ghApi) }),
    companySaved: () => save(setupBy!, 'Set up the company'),
  });

  // One for each person, because it remembers the sign-in they have open.
  const desks = new Map<string, ReturnType<typeof socialPageApi>>();
  const posting = (me: string): ReturnType<typeof socialPageApi> => { const had = desks.get(me) ?? socialPageApi({ root, home, me, origin: o.origin }); desks.set(me, had); return had; };

  const chatApps = (me: string) => chatAppsApi({ root, home, me, origin: o.origin, company: () => hostState(root).company ?? '', ...(o.chatFetch ? { fetch: o.chatFetch } : {}) });

  function forPerson(p: Resolved, session = ''): PersonApi {
    const me = p.employee.id, boss = manages(p), all = boss || p.authority === 'auditor';
    const company = companyPagesApi(root, apiAs(p.employee, ghApi));
    const records = rolePagesApi({ root, home }, apiAs(p.employee, ghApi));
    // What the server's own agent uses, for the chat and the assistants.
    const models = modelsPageApi({ root, store: () => agentops });
    /** Everyone's Inbox is what they may answer; those who run or audit the company see all of it. */
    const inbox = async (q: URLSearchParams): Promise<{ items: { id: string; owners?: string[] }[] }> => {
      const full = (await records.endpoints.inbox!(q)) as { items: { id: string; owners?: string[] }[] };
      return all ? full : { items: q.get('role') ? [] : full.items.filter((i) => i.owners?.includes(p.authority)) };
    };
    /** The assistants, with which run here, which need a computer and when each runs next. */
    const roles = async (q: URLSearchParams): Promise<object> => {
      const full = (await records.endpoints.roles!(q)) as { roles: { name: string }[] };
      const agent = (await signIns()).chat.some((c) => c.signedIn);
      const packs = packsAt({ root, home }).packs, placed = readSettings(root).placement ?? {};
      return { ...full, roles: full.roles.map((r) => {
        const pack = packs.find((x) => x.name === r.name)!, next = placed[r.name] === SERVER_RUNNER ? assistants.next(pack) : undefined;
        const elsewhere = readSettings(root).enabled.includes(r.name) && placed[r.name] !== SERVER_RUNNER;
        return { ...r, ...(byEngine(pack) ? {} : { agent }), ...(elsewhere ? { elsewhere } : {}), ...(next ? { next } : {}) };
      }) };
    };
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
          // `me` lets the page offer what this person may do, not what someone else could.
          if (all) return { ...full, me, canManage: boss, mayRule: p.authority === 'company_owner' };
          // Colleagues are a directory: what each may reach and how their onboarding stands is not everyone's to read.
          return { ...full, unlisted: [], choices: { departments: [], authorities: [], needsDecision: true, hiring: [], teams: [] }, canManage: false,
            people: full.people.filter((x) => x.status === 'active').map((x) => (x.id === me ? x : { ...x, authority: '', teams: [], access: {}, heldBelow: [], onboarding: null, decision: undefined })) };
        },
        decisions: async (q) => {
          const full = (await company.endpoints.decisions!(q)) as { decisions: { id: string; action: string; proposedBy: string }[] };
          const seen = full.decisions.map((d) => { const why = p.authority === 'auditor' ? 'an auditor reads the record and never approves' : approvalBlock(root, find(root, d.id)!, { id: me, authority: p.authority }); return why ? { ...d, blocked: why } : d; });
          return all ? { ...full, decisions: seen } : { ...full, decisions: seen.filter((d) => d.proposedBy === me || (authorityFor(root, d.action) ?? []).includes(p.authority)) };
        },
        inbox,
        'github-repos': () => ({ repos: github.repos(p) }),
        'github-work': (q) => github.work(p, q.get('repo')),
        'github-checks': (q) => github.checks(p, q.get('repo')),
        'github-projects': () => github.projects(p),
        'github-quality': (q) => github.quality(p, q.get('repo')),
        'company-settings': () => ({ ...(company.endpoints['company-settings']!(new URLSearchParams()) as object), mayChange: boss }),
        // What their own jobs did here, newest first.
        'my-runs': () => { const v = members.view(me); return v.allowed ? { allowed: true, lines: members.history(me).split('\n').filter(Boolean).reverse() } : { allowed: false, why: v.why, lines: [] }; },
        'github-qa': (q) => github.qa(p, q.get('repo')),
        'github-qa-found': (q) => github.noted(p, q.get('repo'), q.get('pull')),
        'github-deployments': (q) => github.deployments(p, q.get('repo')),
        'github-releases': (q) => github.releases(p, q.get('repo')),
        ...(all ? { briefings: records.endpoints.briefings!, roles, roleruns: records.endpoints.roleruns!, connections: records.endpoints.connections! } : {}),
        work: (q) => {
          const here = originRepo(root);
          if (!all && !(here && Object.keys(p.access).some((r) => r.toLowerCase() === here.toLowerCase()))) return { items: [], closed: 'The company work map is for people whose teams have the company repository. Ask a company owner to add you to one.' };
          return repoPagesApi(root).endpoints.work!(q);
        },
        // Their own computers only: what a workspace holds is shown to the person whose computer it is.
        pipeline: (q) => computers.view(me, q.get('computer') ?? ''),
        chat: () => { const here = chat.agent() !== undefined; return { messages: chat.view(me), ready: true, answers: here ? 'server' : 'computer' }; },
        server: async () => ({
          mode: 'server', address: o.origin, company: hostState(root).company ?? '', you: me, manages: boss, access: Object.keys(p.access).sort(), mine: { ...members.view(me), ...(readApp(home) ? { githubApp: true } : {}) }, note: desk.note(me) ?? null,
          ...(boss ? {
            signIns: await signIns(), chat: { ...chatAgent(home), accounts: chatAccounts(root, home, true) },
            connect: desk.view(), drive: driveState(root, home), origin: originOf(root), sync: sync ?? null, repos: hostRepos(home), noJobs: members.why(), allowed: memberList(home).map((m) => m.id),
            employees: (await people()).people.filter((x) => x.status === 'active').map((x) => x.id),
          } : {}),
        }),
        ...(boss ? { 'team-work': company.endpoints['team-work']!, ...chatApps(me).endpoints, ...setup.endpoints, 'setup-parts': (q) => { asked = p; return setup.endpoints['setup-parts']!(q); }, ...models.endpoints, ...updatePageApi({ by: me }).endpoints } : {}),
      },
      actions: {
        'chat-ask': { run: (b) => { const r = chat.ask(me, b.question); void r.done; return { id: r.id, state: r.state }; } },
        'chat-clear': { run: () => { chat.clear(me); return { said: 'The conversation is cleared.' }; } },
        'connect-mine': { run: () => desk.start('my-github', p, session, {}) },
        // Their agent then works by itself and is billed to them, so the page confirms it.
        'job-add': { confirm: true, run: (b) => ({ said: members.addJob(me, { id: text(b.id, 'a name'), at: text(b.at, 'when it runs'), repo: text(b.repo, 'a repository'), agent: text(b.agent, 'an agent'), prompt: text(b.prompt, 'what it does'), budget: text(b.budget, 'a budget'), mode: text(b.mode, 'how it is delivered') }) }) },
        'job-change': { run: (b) => ({ said: members.changeJob(me, text(b.id, 'a job'), text(b.what, 'what to do')) }) },
        'job-history': { run: () => ({ said: 'What your jobs did', lines: members.history(me).split('\n') }) },
      },
    };
    for (const n of REMOTE) api.actions[n] = { confirm: n.startsWith('release-') && n !== 'release-plan', run: (b) => { const a = computers.ask(me, typeof b.computer === 'string' ? b.computer : '', n, b); return { said: 'Your computer is asked to do it', id: a.id }; } };
    if (p.authority !== 'auditor') for (const n of ['decision-propose', 'decision-approve', 'decision-reject']) api.actions[n] = recorded(n);
    if (p.authority !== 'auditor') Object.assign(api.actions, {
      'github-issue': { run: async (b) => ({ said: await github.openIssue(p, b) }) },
      'github-qa-test': { run: async (b) => ({ said: await github.testPull(p, b) }) },
      'github-qa-setup': { confirm: true, run: async (b) => ({ said: await github.setUpQa(p, b) }) },
      // Each of these can start the repository's own release or deployment.
      'github-release': { confirm: true, run: async (b) => ({ said: await github.release(p, b) }) },
      'github-workflow': { confirm: true, run: async (b) => ({ said: await github.start(p, b) }) },
      'github-rerun': { confirm: true, run: async (b) => ({ said: await github.again(p, b) }) },
    } satisfies Record<string, WebAction>);
    if (p.authority !== 'auditor') for (const n of ['inbox-approve', 'inbox-reject', 'inbox-return', 'inbox-done', 'inbox-ignore']) {
      const a = records.actions[n]!, there = api.actions[n];
      api.actions[n] = { ...a, run: async (b) => {
        // A finding of their own computer has a number of its own, so it is never looked up among the server's items.
        if (there && typeof b.computer === 'string' && b.computer) return there.run(b);
        if (!(await inbox(new URLSearchParams({ all: '1' }))).items.some((i) => i.id === b.id)) throw new Error('that Inbox item is not yours to answer');
        return a.run({ ...b, by: 'me' });
      } };
    }
    // Posts are for those who may approve what the company says outside, and those who run or audit it.
    const approves = (authorityFor(root, POST_ACTION) ?? []).includes(p.authority);
    if (all || approves) {
      const posts = posting(me);
      Object.assign(api.endpoints, posts.endpoints);
      api.media = posts.files.media!;
      if (p.authority !== 'auditor') {
        Object.assign(api.actions, posts.actions, { 'social-app': { ...posts.actions['social-app']!, run: async (b: Record<string, unknown>) => { const r = (await posts.actions['social-app']!.run(b)) as { said: string }, problem = save(p, r.said); return { ...r, ...(problem.length ? { lines: problem } : {}) }; } } });
        // Connecting an account is on the Connections page, which those who run the company have.
        if (!boss) for (const n of ['social-app', 'social-connect', 'social-finish', 'social-disconnect']) delete api.actions[n];
        else api.social = async (address) => ((await posts.actions['social-finish']!.run({ address })) as { said: string }).said;
      }
    }
    if (!boss) return api;
    for (const n of ['people-add', 'people-import', 'people-sync', 'people-invite', 'people-onboard', 'people-move', 'department-add', 'department-change', 'department-remove', 'hiring-rule']) api.actions[n] = recorded(n);
    for (const [n, a] of Object.entries(setup.actions)) {
      api.actions[n] = { ...a, run: (b) => {
        const busy = ['running', 'waiting'].includes(setup.session.view().status);
        if (busy && setupBy && setupBy.employee.id !== me) throw new Error(`${setupBy.employee.id} is setting up the company; wait until they finish`);
        if (n === 'setup-start' && !busy) setupBy = asked = p;
        return a.run(b);
      } };
    }
    const kept = (said: string): { said: string; lines?: string[] } => { const problem = save(p, said); return { said, ...(problem.length ? { lines: problem } : {}) }; };
    const mine: Record<string, WebAction> = {
      ...models.actions,
      ...updatePageApi({ by: me }).actions,
      'company-setting': recorded('company-setting'),
      role: { run: (b) => kept(assistants.turn(text(b.name, 'an assistant'), b.on === true)) },
      connection: { run: (b) => kept(assistants.connect(text(b.name, 'a connection'), b.on === true)) },
      'role-run': { run: async (b) => told(await assistants.runNow(text(b.name, 'an assistant'))) },
      'role-setup': { run: (b) => {
        const a = answersOf(b);
        ours(p, (a.repositories ?? []).filter((r) => r.trim()));
        return kept(assistants.ready(text(b.name, 'an assistant'), a));
      } },
      'role-repositories': { run: async (b) => {
        const asked = Array.isArray(b.repositories) ? b.repositories.map(String) : [];
        ours(p, asked);
        return kept(((await records.actions['role-repositories']!.run({ repositories: asked })) as { said: string }).said);
      } },
      'server-drive': { confirm: true, run: async (b) => kept(await connectDriveKey(root, home, text(b.key, 'the key'), text(b.folder, 'the folder'))) },
      'server-drive-remove': { confirm: true, run: async () => { const had = readKept(home), said = forgetDriveKey(home); await endGoogle(had); return { said }; } },
      // The reply is an address on GitHub, Google or Slack, where the person signs in; they come back to /connect.
      'connect-start': { confirm: true, run: (b) => desk.start(['github', 'google', 'slack'].includes(String(b.kind)) ? String(b.kind) : '', p, session, b) },
      'connect-check': { run: async () => { await findInstallation(home); await keeper.renew(true); known = undefined; return { said: 'GitHub answers, and the server has its access.' }; } },
      'connect-remove': { confirm: true, run: async (b) => {
        known = undefined;
        if (b.kind === 'github') return { said: desk.forgetGitHub() };
        if (b.kind === 'slack') return kept(await endSlack(root, home, me));
        throw new Error('say what to disconnect');
      } },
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
    for (const [n, a] of Object.entries(chatApps(me).actions)) mine[n] = { ...a, run: async (b) => { const r = (await a.run(b)) as { said: string }; return n === 'chat-app-test' ? r : kept(r.said); } };
    Object.assign(api.actions, mine);
    return api;
  }

  return {
    forPerson, save, signIns,
    signInsChanged: () => { known = undefined; },
    refresh: () => { synced(syncCompany(root).problem); refreshHostRepos(home); },
    // admin:org is what GitHub asks for inviting people and adding them to teams, which the People page does.
    githubSignIn: () => ({ command: 'sh', args: ['-c', githubLogin('admin:org')], env: process.env, cwd: home }),
    // The account is made when someone signs it in, so an unused one never looks connected.
    chatSignIn: () => { const id = (agentops.accounts().find((a) => a.id === 'chat') ?? addAccount('claude', 'chat', agentops)).id; return { command: 'claude', args: ['auth', 'login'], env: accountEnv(id, process.env, agentops), cwd: home }; },
    screen: () => ({ command: process.execPath, args: [onecrewEntry(), 'deck'], env: { ...process.env, ONECREW_SERVER: o.origin }, cwd: root }),
  };
}
