/**
 * What each person may read and do in the web app of a company server. The registry decides, read again for every
 * request: everyone has the directory, their own decisions, the chat and their own jobs; a company owner or system
 * administrator also runs the company and the server; an auditor reads and changes nothing. What is not listed here does
 * not exist on a server. Everything is done as the person signed in, whatever a request names, and saved as them.
 */
import { conversationsApi } from './conversations-api.ts';
import { updatePageApi } from './update-page.ts';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountEnv, addAccount } from '../core/agentpane/connect.ts';
import { AgentOpsStore } from '../core/agentops/store.ts';
import { which } from '../core/agents/providers.ts';
import { signInChecker } from '../core/agents/sign-in.ts';
import { chatAccounts, chatAgent, setChatAgent } from '../core/chat/agent.ts';
import type { ChatService } from '../core/chat/service.ts';
import { chatApi } from './chat-api.ts';
import type { Fetch } from '../core/delivery/services.ts';
import { byEngine, SERVER_RUNNER, type Assistants } from '../core/host/assistants.ts';
import { connectDriveKey, driveState, forgetDriveKey, readKept } from '../core/host/drive-key.ts';
import { ghAsync, type Gh, type GitHubWork } from '../core/host/github-work.ts';
import { readSettings } from '../core/roles/pack.ts';
import { packsAt } from '../core/roles/service.ts';
import { approvalBlock, authorityFor, find } from '../core/company/decisions.ts';
import { fetchSnapshot } from '../core/company/github-org.ts';
import { CHANNELS, importSnapshot, sameGrants, snapshot, type Resolved } from '../core/company/people.ts';
import { onecrewEntry } from '../core/entry.ts';
import { connectOrigin, originOf, refuseHeld, saveCompany, syncCompany, type Held } from '../core/host/company-git.ts';
import { noteStaff } from '../core/company/staff-store.ts';
import { apiAs, hostState } from '../core/host/first-run.ts';
import type { DriveApi } from '../core/drive/api.ts';
import { githubLogin, members as memberList, type Launch, type Members } from '../core/host/members.ts';
import { appendAudit, auditFile } from '../core/hub/audit.ts';
import { appNeeds, changeAccess, readAccess, type Change } from '../core/company/repo-access.ts';
import { endSessionsOf, liveSessions, sessionsFile } from '../core/hub/sessions.ts';
import { findInstallation, readApp, type GitHubKeeper } from '../core/host/github-app.ts';
import { endGoogle, endSlack } from '../core/host/org-services.ts';
import type { ConnectDesk } from './connect.ts';
import { REMOTE, type Computers } from '../core/host/remote-runs.ts';
import { addHostRepo, hostRepos, removeHostRepo } from '../core/host/repos.ts';
import { originRepo } from '../core/knowledge/scope.ts';
import { ghApi } from '../core/roles/github.ts';
import { chatAppsApi } from './chat-apps-page.ts';
import { companyPagesApi } from './company-pages.ts';
import { COMPANY_AGENTS, companyAgentOf, companyReady, companySignIn, nextAccountId, whyNotApart, type CompanyAgent } from '../core/chat/apart.ts';
import { CHAT_NAMES } from '../core/results/places.ts';
import { reports, type Results } from '../core/results/server.ts';
import { customizeRole } from '../core/roles/service.ts';
import { chatServices } from '../core/delivery/services.ts';
import { dayApi } from './day-api.ts';
import { choices } from '../core/results/places.ts';
import type { Briefings } from '../core/host/briefings.ts';
import { hostedBook } from './hosted-book.ts';
import { jobBookApi } from './job-book.ts';
import { minePageApi, modelsOf } from './mine-page.ts';
import { modelsPageApi } from './models-page.ts';
import { rolePagesApi, told, answersOf } from './pages.ts';
import { repoPagesApi } from './repo-pages.ts';
import { accessApi } from './access-api.ts';
import type { WebAction } from './server.ts';
import { setupPageApi } from './setup-page.ts';
import { socialPageApi } from './social-page.ts';
import { ACTION as POST_ACTION } from '../core/social/approval.ts';

export const manages = (p: Resolved): boolean => p.employee.status === 'active' && (p.authority === 'company_owner' || p.authority === 'system_administrator');

export interface PersonApi { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction>; /** The pictures and videos of a post. */ media?: (name: string) => { file: string; type: string } | undefined; /** The browser comes back from a social platform. */ social?: (address: string) => Promise<string> }
interface SignIns { at: number; github: boolean; installed: boolean; chat: { id: string; provider: CompanyAgent; signedIn: boolean }[]; /** Each agent this server can use for the company: whether it is installed, why not, and the name a new account gets. */ agents: { provider: CompanyAgent; name: string; installed: boolean; why?: string; next: string }[] }

export interface HostedApi {
  forPerson: (p: Resolved, session?: string) => PersonApi;
  save: (p: Resolved, message: string) => string[];
  refresh: () => void;
  signIns: () => Promise<SignIns>;
  signInsChanged: () => void;
  githubSignIn: () => Launch;
  /** Signs in one of the company's own agent accounts, by its id. */
  agentSignIn: (id: string) => Launch;
  screen: () => Launch;
}

const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} is required`); return v.trim(); };

export function hostedApi(o: { briefings: Briefings; desk: ConnectDesk; keeper: GitHubKeeper; root: string; home: string; origin: string; chat: ChatService; members: Members; computers: Computers; assistants: Assistants; github: GitHubWork; results: Results; people: string; now: () => number; gh?: Gh; drive?: () => DriveApi; chatFetch?: Fetch }): HostedApi {
  const { briefings, desk, keeper, root, home, chat, members, computers, assistants, github, results, now } = o;
  const gh = o.gh ?? ghAsync;
  const agentops = new AgentOpsStore(join(home, 'agentops'));

  let grantsAt = 0;
  /** Who may read what, read again from GitHub: every six hours, and at once when asked. Written only when it changed or is a day old, so the company repository is not filled with dates. */
  const readGrants = (by: { id: string; githubId: number; login: string }, force = false): string | undefined => {
    const had = snapshot(root);
    if (!had || (!force && now() - Math.max(grantsAt, Date.parse(had.importedAt)) < 6 * 3_600_000)) return undefined;
    grantsAt = now();
    const next = fetchSnapshot(had.org, ghApi);
    if (sameGrants(had, next) && now() - Date.parse(had.importedAt) < 86_400_000) return undefined;
    importSnapshot(root, { ...next, logins: { ...had.logins, ...next.logins } });
    return saveCompany(root, by, 'Read the teams and repositories from GitHub').problem;
  };
  let copying: ChildProcess | undefined;
  /** Copies and indexes the repositories in a process of its own; one at a time. */
  const copy = (): void => {
    if (copying) return;
    copying = spawn(process.execPath, [fileURLToPath(new URL('../core/host/copies-worker.ts', import.meta.url)), root, home], { stdio: 'ignore', windowsHide: true });
    const over = (): void => { copying = undefined; };
    copying.on('exit', over).on('error', over);
    copying.unref();
  };

  /** What the company is connected to, in names only: everyone may know it, and only those who run the company change it. */
  const connectedHere = (): { name: string; kind: 'work' | 'chat' | 'agent' }[] => {
    const slack = chatServices(root), drive = driveState(root, home) as { account?: string };
    return [
      ...(readApp(home)?.installation || known?.github ? [{ name: 'GitHub', kind: 'work' as const }] : []), ...(drive.account ? [{ name: 'Google Drive', kind: 'work' as const }] : []),
      ...CHANNELS.filter((c) => slack[c]).map((c) => ({ name: CHAT_NAMES[c], kind: 'chat' as const })),
      ...chatAccounts(root, home, true).map((a) => ({ name: `${COMPANY_AGENTS.find((x) => x.provider === a.provider)?.name ?? a.provider} (${a.id})`, kind: 'agent' as const })),
    ];
  };

  let sync: { at: number; problem?: string; held?: Held } | undefined;
  const synced = (problem?: string, held?: Held): void => { sync = { at: now(), ...(problem ? { problem } : {}), ...(held ? { held } : {}) }; };
  const save = (p: Resolved, message: string): string[] => {
    noteStaff(root, p.employee.id, message, now());
    const r = saveCompany(root, { id: p.employee.id, githubId: p.employee.githubId, login: p.employee.login }, message);
    synced(r.problem, r.held);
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
    const [path, codex] = await Promise.all([which('claude'), which('codex')]);
    // Only the account in use counts: one that somebody signed out elsewhere would make all of them look signed out.
    const github = readApp(home)?.installation ? keeper.problem === undefined : spawnSync('gh', ['auth', 'status', '--hostname', 'github.com', '--active'], { windowsHide: true, timeout: 20_000 }).status === 0;
    const accounts = agentops.accounts().filter((a): a is typeof a & { provider: CompanyAgent } => companyAgentOf(a.id) !== undefined || a.provider === 'claude');
    const signedIn = await Promise.all(accounts.map((a) => (a.provider === 'codex' ? companyReady(a) : a.auth === 'api-key' ? Boolean(process.env[a.secretRef ?? '']) : signInChecker({ env: accountEnv(a.id, process.env, agentops) }).signedIn('claude', path))));
    known = { at: now(), github, installed: path !== null, chat: accounts.map((a, i) => ({ id: a.id, provider: a.provider, signedIn: signedIn[i]! })),
      agents: COMPANY_AGENTS.map((a) => { const why = a.provider === 'codex' ? whyNotApart() : undefined; return { ...a, installed: (a.provider === 'claude' ? path : codex) !== null, ...(why ? { why } : {}), next: nextAccountId(agentops.accounts(), a.provider) }; }) };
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

  const access = accessApi({ root, home, now, gh, save, ...(o.drive ? { drive: o.drive } : {}), jobs: (id) => memberList(home).some((m) => m.id === id), stopJobs: (id, by) => { members.allow(id, false, by); members.tend(); } });

  function forPerson(p: Resolved, session = ''): PersonApi {
    const me = p.employee.id, boss = manages(p), all = boss || p.authority === 'auditor';
    const talk = chatApi(chat, () => me);
    const company = companyPagesApi(root, apiAs(p.employee, ghApi));
    const records = rolePagesApi({ root, home }, apiAs(p.employee, ghApi), undefined, {
      me, mayWrite: (repo) => { if (!github.repos(p).some((r) => r.write && r.repo.toLowerCase() === repo.toLowerCase())) throw new Error(`you may not write to ${repo}`); },
    });
    // What the server's own agent uses, for the chat and the assistants.
    const models = modelsPageApi({ root, store: () => agentops });
    /** Everyone's Inbox is what they may answer; those who run or audit the company see all of it. */
    const inbox = async (q: URLSearchParams): Promise<{ items: { id: string; owners?: string[] }[]; paused?: { id: string; by?: string }[] }> => {
      const full = (await records.endpoints.inbox!(q)) as { items: { id: string; owners?: string[] }[]; paused?: { id: string; by?: string }[] };
      return all ? full : { paused: (full.paused ?? []).filter((x) => x.by === me), items: q.get('role') ? [] : full.items.filter((i) => i.owners?.includes(p.authority)) };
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
    const day = dayApi({ root, home, person: { p, api: apiAs(p.employee, ghApi) }, io: { onServer: true } });
    const book = jobBookApi({
      place: () => ({ root, home, who: me }), now, folders: () => choices(root, me).folders, shared: (said) => { const problem = save(p, said); return [said, ...problem].join(' '); },
      book: hostedBook({ me, members, briefings, access: Object.keys(p.access).sort(), manages: boss }),
    });
    const mine_ = minePageApi({
      root, home, me, who: () => me, chat, jobs: () => [...briefings.jobs(me), ...members.view(me).jobs].map((j) => j.id), repos: () => github.repos(p).filter((r) => r.write).map((r) => r.repo), reads: all,
      github: async () => ((await signIns()).github ? undefined : 'GitHub is not connected on this server.'),
      send: (r, to) => results.send(p, r, to),
    });
    /** The assistants' reports for those who run or audit the company, and everyone's own. */
    const briefingPage = async (q: URLSearchParams): Promise<object> => ({ ...(all ? (await records.endpoints.briefings!(q)) as object : { briefings: [] }), reads: all, mine: reports(home, me).slice().reverse() });
    const people = async (): Promise<{ people: { id: string; status: string }[] }> => (await company.endpoints.people!(new URLSearchParams())) as { people: { id: string; status: string }[] };
    const FOLLOWED = ['people-add', 'people-sync', 'people-move', 'people-place', 'department-add', 'departments-add', 'department-change', 'department-remove'];
    const recorded = (name: string): WebAction => {
      const a = company.actions[name]!;
      return { ...a, run: async (b) => {
        const change = async (): Promise<{ said: string; lines?: string[] }> => (await a.run({ ...b, by: 'me' })) as { said: string; lines?: string[] }, r = FOLLOWED.includes(name) ? await access.follow(change) : await change();
        const problem = save(p, r.said);
        return problem.length ? { ...r, lines: [...(r.lines ?? []), ...problem] } : r;
      } };
    };
    const talksHere = conversationsApi(home, me);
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
        inbox: async (q) => ({ ...(await inbox(q)), mine: reports(home, me).filter((r) => !r.read).reverse() }),
        briefings: briefingPage,
        ...day.endpoints,
        ...talksHere.endpoints,
        ...mine_.endpoints,
        ...access.forPerson(p).endpoints,
        'github-repos': () => ({ repos: github.repos(p) }),
        'github-work': (q) => github.work(p, q.get('repo')),
        'github-checks': (q) => github.checks(p, q.get('repo')),
        'github-projects': () => github.projects(p),
        'github-quality': (q) => github.quality(p, q.get('repo')),
        'company-settings': () => ({ ...(company.endpoints['company-settings']!(new URLSearchParams()) as object), mayChange: boss }),
        // Where they are signed in themselves; never anyone else's.
        'my-sign-ins': () => ({ signIns: liveSessions(sessionsFile(home), root, now(), session).filter((x) => x.employee === me).map((x) => ({ from: x.from ?? '', created: x.created, seen: x.seen, here: x.here })).sort((x, y) => Number(y.here) - Number(x.here) || y.seen - x.seen) }),
        // What their own jobs did here, newest first.
        ...book.endpoints,
        'my-runs': () => { const v = members.view(me); return v.allowed ? { allowed: true, lines: members.history(me).split('\n').filter(Boolean).reverse() } : { allowed: false, why: v.why, lines: [] }; },
        'github-qa': (q) => github.qa(p, q.get('repo')),
        'github-qa-found': (q) => github.noted(p, q.get('repo'), q.get('pull')),
        'github-deployments': (q) => github.deployments(p, q.get('repo')),
        'github-places': (q) => github.places(p, q.get('repo')),
        'github-released': () => github.released(p),
        'github-releases': (q) => github.releases(p, q.get('repo')),
        ...(all ? { roles, roleruns: records.endpoints.roleruns!, connections: records.endpoints.connections! } : {}),
        work: (q) => {
          const here = originRepo(root);
          if (!all && !(here && Object.keys(p.access).some((r) => r.toLowerCase() === here.toLowerCase()))) return { items: [], closed: 'The company work map is for people whose teams have the company repository. Ask a company owner to add you to one.' };
          return repoPagesApi(root).endpoints.work!(q);
        },
        // Their own computers only: what a workspace holds is shown to the person whose computer it is.
        pipeline: (q) => computers.view(me, q.get('computer') ?? ''),
        'chat-links': (q) => chatApps(me).endpoints['chat-links']!(q),
        chat: (q) => ({ ...talk.read(q), ready: true, answers: chat.agent() !== undefined ? 'server' : 'computer' }),
        'chat-follow': talk.follow,
        'chat-source': talk.source,
        server: async () => ({
          mode: 'server', address: o.origin, company: hostState(root).company ?? '', you: me, manages: boss, access: Object.keys(p.access).sort(), mine: { ...members.view(me), ...(readApp(home) ? { githubApp: true } : {}) }, note: desk.note(me) ?? null, connected: connectedHere(),
          ...(boss ? {
            signIns: await signIns(), chat: { ...chatAgent(home), accounts: chatAccounts(root, home, true) },
            connect: desk.view(), drive: driveState(root, home), origin: originOf(root), sync: sync ?? null, mayRule: p.authority === 'company_owner', repos: hostRepos(home), noJobs: members.why(), allowed: memberList(home).map((m) => m.id),
            models: modelsOf(agentops), employees: (await people()).people.filter((x) => x.status === 'active').map((x) => x.id),
          } : {}),
        }),
        ...(boss ? { 'repo-access': async (q: URLSearchParams) => {
          const mainRepo = originRepo(root), repos = [...new Set([...(mainRepo ? [mainRepo] : []), ...github.repos(p).map((r) => r.repo)])], repo = q.get('repo') || repos[0];
          if (!repo) return { repos: [], mayChange: false };
          if (repo !== mainRepo) ours(p, [repo]);
          const known = snapshot(root);
          return { repos, mayChange: p.authority === 'company_owner', teams: (known?.teams ?? []).map((t) => t.slug).sort(), ...((a, app) => ({ access: a, ...(a.partial && app ? { needs: appNeeds(app) } : {}) }))(await readAccess(root, repo, mainRepo, gh), readApp(home)) };
        } } : {}),
        ...(boss ? { 'team-work': company.endpoints['team-work']!, ...chatApps(me).endpoints, ...setup.endpoints, 'setup-parts': (q) => { asked = p; return setup.endpoints['setup-parts']!(q); }, ...models.endpoints, ...updatePageApi({ by: me }).endpoints } : {}),
      },
      actions: {
        'sign-out-others': { confirm: true, run: () => { const n = endSessionsOf(sessionsFile(home), me, session); return { said: n ? `Signed out in ${n} other place${n === 1 ? '' : 's'}.` : 'You are signed in nowhere else.' }; } },
        ...talk.actions,
        'chat-link': chatApps(me).actions['chat-link']!,
        ...day.actions,
        ...talksHere.actions,
        ...mine_.actions,
        ...book.actions,
        ...access.forPerson(p).actions,
        'connect-mine': { run: () => desk.start('my-github', p, session, {}) },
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
      'github-place': { confirm: true, run: async (b) => ({ said: await github.setPlace(p, b) }) },
      'github-place-test': { run: async (b) => ({ said: await github.testPlace(p, b) }) },
      'github-deploy': { confirm: true, run: async (b) => ({ said: await github.deploy(p, b) }) },
      'github-rerun': { confirm: true, run: async (b) => ({ said: await github.again(p, b) }) },
    } satisfies Record<string, WebAction>);
    if (p.authority !== 'auditor') for (const n of ['inbox-approve', 'inbox-reject', 'inbox-return', 'inbox-done', 'inbox-pause']) {
      const a = records.actions[n]!, there = api.actions[n];
      api.actions[n] = { ...a, run: async (b) => {
        // A finding of their own computer has a number of its own, so it is never looked up among the server's items.
        if (there && typeof b.computer === 'string' && b.computer) return there.run(b);
        if (!(await inbox(new URLSearchParams({ all: '1' }))).items.some((i) => i.id === b.id)) throw new Error('that Inbox item is not yours to answer');
        return a.run({ ...b, by: 'me' });
      } };
    }
    // A pause is ended by whoever set it, or by those who run the company.
    if (p.authority !== 'auditor') api.actions['inbox-resume'] = { run: async (b) => {
      if (!(await inbox(new URLSearchParams())).paused?.some((x) => x.id === b.id)) throw new Error('that pause is not yours to end');
      return records.actions['inbox-resume']!.run(b);
    } };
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
    for (const n of ['people-add', 'people-import', 'people-sync', 'people-invite', 'people-onboard', 'people-move', 'people-place', 'department-add', 'departments-add', 'department-change', 'department-remove', 'hiring-rule']) api.actions[n] = recorded(n);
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
      'role-custom': { run: (b) => {
        const t = (k: string): string | undefined => (typeof b[k] === 'string' ? b[k] as string : undefined);
        return kept(customizeRole({ root, home }, text(b.name, 'an assistant'), { instructions: t('instructions'), account: t('account'), model: t('model'), effort: t('effort') }, chatAccounts(root, home, true)));
      } },
      'role-schedule': { run: (b) => kept(assistants.schedule(text(b.name, 'an assistant'), text(b.at, 'when it runs'))) },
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
        return { said: `${id} is removed. The chat and the assistants use the company's other accounts.` };
      } },
      // Who can open a repository on GitHub itself: only the company owner changes it.
      ...(p.authority === 'company_owner' ? { 'repo-access-change': { confirm: true, run: async (b: Record<string, unknown>) => {
        const repo = text(b.repo, 'the repository'), kind = String(b.kind), mainRepo = originRepo(root);
        if (repo !== mainRepo) ours(p, [repo]);
        if (kind !== 'team' && kind !== 'person' && kind !== 'everyone') throw new Error('say whether it is a team, a person or everyone');
        const app = readApp(home), c = { kind, who: kind === 'everyone' ? '' : text(b.who, 'who'), from: text(b.from, 'what it was'), to: text(b.to, 'what it becomes') } as Change;
        const said = await changeAccess(root, repo, c, mainRepo, gh, app);
        appendAudit(auditFile(home), { who: me, what: 'repository access', scope: 'company', outcome: 'ok', from: 'web', detail: `${repo}: ${kind} ${c.who} ${c.from} to ${c.to}` }, now());
        access.noted(repo, c);
        return kept(said);
      } } } : {}),
      'server-origin': { confirm: true, run: (b) => { const r = connectOrigin(root, text(b.repo, 'the repository')); synced(r.problem, r.held); return { said: r.held ? 'The company repository is connected. It has a change to who may do what, which waits for the company owner.' : `The company repository is connected${r.pushed ? ' and up to date' : ''}.` }; } },
      ...(p.authority === 'company_owner' ? {
        'server-held-accept': { confirm: true, run: (b: Record<string, unknown>) => { const r = syncCompany(root, text(b.commit, 'the change')); synced(r.problem, r.held); if (r.problem) throw new Error(r.held ? 'Something else was pushed since you looked. Look at it again.' : r.problem); return { said: 'The change is taken in and in force.' }; } },
        'server-held-refuse': { confirm: true, run: (b: Record<string, unknown>) => { const r = refuseHeld(root, text(b.commit, 'the change'), { id: me, githubId: p.employee.githubId, login: p.employee.login }); synced(r.problem, r.held); if (r.problem) throw new Error(r.problem); return { said: 'The change is refused. The access records stay as they were, here and in the repository.' }; } },
      } : {}),
      'server-sync': { run: () => {
        copy();
        const r = syncCompany(root);
        const grants = r.problem ? undefined : readGrants({ id: me, githubId: p.employee.githubId, login: p.employee.login }, true);
        synced(r.problem ?? grants, r.held);
        if (r.problem ?? grants) throw new Error(r.problem ?? grants);
        return { said: `${r.pushed ? 'The company records and who may read what are up to date.' : 'Who may read what is up to date. The company repository is only on this server.'} The copies of the repositories follow in a few minutes.` };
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
    for (const [n, a] of Object.entries(chatApps(me).actions)) mine[n] = { ...a, run: async (b) => { const r = (await a.run(b)) as { said: string }; return n === 'chat-app-test' || n === 'chat-link' ? r : kept(r.said); } };
    Object.assign(api.actions, mine);
    return api;
  }

  return {
    forPerson, save, signIns,
    signInsChanged: () => { known = undefined; },
    refresh: () => {
      const r = syncCompany(root);
      let problem = r.problem;
      if (!problem) try { problem = readGrants({ id: 'onecrew', githubId: 0, login: 'onecrew' }); } catch (e) { problem = `GitHub did not say who may read what: ${(e as Error).message}`; }
      synced(problem, r.held);
      copy();
      void access.daily().catch(() => undefined);
    },
    // admin:org is what GitHub asks for inviting people and adding them to teams, which the People page does.
    githubSignIn: () => ({ command: 'sh', args: ['-c', githubLogin('admin:org')], env: process.env, cwd: home }),
    agentSignIn: (id) => { known = undefined; return companySignIn(id, agentops, o.people, addAccount); },
    screen: () => ({ command: process.execPath, args: [onecrewEntry(), 'deck'], env: { ...process.env, ONECREW_SERVER: o.origin }, cwd: root }),
  };
}
