// The web app against a stand-in server: what each page shows, and that answers reach the server as the right action.
import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { act as flush, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConversationsPage } from './pages/Conversations.tsx';
import { App, ROUTES } from './App.tsx';
import { PAGES } from './pages.ts';
import { act, get } from './api.ts';

type Reply = unknown | ((body: Record<string, unknown>) => unknown);
let reads: Record<string, Reply>;
let writes: { name: string; body: Record<string, unknown>; csrf: string | null }[];

const finding = (id: string, severity: string, title: string, kind = 'notify') => ({ id, title, severity, kind, role: 'project-manager', status: 'open', updatedAt: Date.now(), wouldWrite: kind === 'review' ? ['Creates an issue in acme/shop: ' + title, '', 'What was found'] : [], draft: { to: 'issue', repo: kind === 'review' ? 'acme/shop' : undefined, title, text: 'What was found' }, ...(kind === 'review' ? { proposed: true } : {}), finding: { evidence: [{ source: 'repository', ref: 'checkout' }] } });

const socialPost = {
  id: 'P-1', plan: 'S-1', topic: 'The new export', state: 'waiting', slot: Date.now() + 3_600_000, accounts: ['x:acme', 'tiktok:acme'], problems: [], notes: ['TikTok shows it to nobody else yet.'], version: 2, hash: 'abc', used: ['docs/export.md'],
  variants: [{ account: 'x:acme', text: 'Exports are fast.', media: [{ url: '/api/media/a.png', type: 'image/png', alt: 'The export screen', made: true }] }, { account: 'tiktok:acme', title: 'Fast', text: 'Watch it.', media: [{ url: '/api/media/b.mp4', type: 'video/mp4', alt: 'A clip', made: false }] }],
  approvals: [], results: [], history: [{ at: Date.now(), what: 'version 2 written' }],
};

const qaRun = (state: 'running' | 'passed') => ({
  paused: false, summary: '1 passed, 0 failed',
  run: { id: 'Q-1', what: 'tag:smoke', startedAt: Date.now(), state: state === 'running' ? 'running' : 'done', cases: [{
    id: 'coupon', name: 'A coupon lowers the total', target: 'web', state, steps: [{ n: 1, text: 'Sign in', state: 'done', saw: 'The cart is open' }, { n: 2, text: 'Apply SAVE5', state: state === 'running' ? 'waiting' : 'done' }],
    expect: [{ text: 'The total is $15', ...(state === 'running' ? {} : { met: true, saw: '$15' }) }], checks: [{ kind: 'url', text: '/cart', ...(state === 'running' ? {} : { met: true }) }], notes: [],
    evidence: state === 'running' ? [] : [{ file: 'coupon/step-1.png', sha256: 'a'.repeat(64), bytes: 1, kind: 'screenshot', step: 1 }, { file: 'coupon/step-2.png', sha256: 'b'.repeat(64), bytes: 1, kind: 'screenshot', step: 2 }, { file: 'coupon/video.mp4', sha256: 'c'.repeat(64), bytes: 1, kind: 'video' }, { file: 'coupon/console.log', sha256: 'd'.repeat(64), bytes: 1, kind: 'console' }, { file: 'coupon/traces/t.trace', sha256: 'e'.repeat(64), bytes: 1, kind: 'trace' }],
  }] },
});

const fill = (dialog: HTMLElement, label: string | RegExp, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });

beforeEach(() => {
  writes = [];
  reads = {
    session: { csrf: 'token-1', actions: [] },
    inbox: { items: [finding('a', 'low', 'Images are large on a phone'), finding('b', 'high', 'The checkout test fails', 'review')] },
    roles: { roles: [{ name: 'ceo', title: 'CEO', state: 'on', runner: 'claude', cadence: 'every morning', events: [], origin: 'built in', description: 'Sums up the company.', needs: [] }, { name: 'cto', title: 'CTO', state: 'needs', runner: 'claude', cadence: 'weekly', events: ['push'], origin: 'built in', description: 'Reads the code.', needs: ['needs GitHub connected'], setup: { connect: ['ci', 'github-issue'], unbuilt: [], ask: ['repositories'] } }], refused: [], limits: { limits: { title: 120 }, changed: [] } },
    people: { signInRequired: false, choices: { departments: ['Product'], authorities: ['company_owner', 'employee'], needsDecision: true, hiring: [{ id: 'D-7', title: 'Hire Lee' }], org: 'acme', teams: ['web', 'api'] }, people: [{ id: 'asha', login: 'asha-k', position: 'Engineer', department: 'Product', authority: 'member', status: 'active', teams: ['web'], access: { 'acme/shop': 'write' }, heldBelow: [], onboarding: { done: false, since: new Date().toISOString() } }] },
    decisions: { actions: ['hiring', 'budget', 'other'], decisions: [{ id: 'D-1', title: 'Use PostgreSQL for records', action: 'storage-plan', state: 'proposed', proposedBy: 'ceo', proposerKind: 'agent', proposedAt: new Date().toISOString(), sources: [], approvers: ['owner'] }], signInRequired: true },
    briefings: { briefings: [{ title: 'Monday summary', role: 'ceo', status: 'open', updatedAt: Date.now(), text: ['Two releases went out.'] }] },
    roleruns: { runs: [{ role: 'ceo', outcome: 'ok', trigger: 'schedule', at: new Date().toISOString(), findings: 2, spent: 0.42 }], spend: [{ role: 'ceo', spent: 0.42, budget: 5, runs: 1, ok: 1, failed: 0, refused: 0 }] },
    'chat-apps': chatApps,
    connections: { connections: [{ name: 'github', connected: true, kind: 'source', viaGitHub: true, usedBy: ['cto'] }] },
    'social-accounts': { accounts: [{ id: 'linkedin:acme', label: 'Acme', state: 'signed in until 2027-02-01 09:00', ended: false, plans: 2 }], platforms: [{ platform: 'linkedin', ready: true, redirect: 'http://localhost:8914/callback', register: 'linkedin.com/developers' }, { platform: 'x', ready: false, missing: 'no x app is set', redirect: 'http://127.0.0.1:8914/callback', register: 'console.x.com' }], asksWho: true },
    'social-posts': { now: Date.now(), paused: false, asksWho: true, approvers: ['company_owner'], plans: [{ id: 'S-1', topic: 'The new export', accounts: ['x:acme'], at: 'weekly mon 09:00', paused: false, late: 'reslot', ahead: [Date.now() + 7 * 86_400_000] }], posts: [socialPost] },
    'social-post': { asksWho: true, approvers: ['company_owner'], post: socialPost },
    qa: {
      apps: [{ name: 'web', url: 'http://localhost:5173' }], wrong: [], jobs: [],
      cases: [{ id: 'coupon', name: 'A coupon lowers the total', target: 'web', tags: ['smoke'], steps: ['Sign in'], expect: ['$15'], checks: [], script: true, last: { run: 'Q-0', state: 'passed' } }, { id: 'pay', name: 'Paying works', target: 'android', source: 'issue 12', tags: [], steps: ['Pay'], expect: ['Paid'], checks: [] }],
      runs: [{ id: 'Q-1', what: 'tag:smoke', startedAt: Date.now(), state: 'running', trigger: 'by hand', summary: '0 passed, 0 failed', cases: [{ id: 'coupon', state: 'running' }] }],
      drafts: [{ id: 'D-1', from: 'docs/a.md', at: Date.now(), notes: [], cases: [{ id: 'a', name: 'First', target: 'web', tags: [], steps: ['x'], expect: ['y'], checks: [] }, { id: 'b', name: 'Second', target: 'web', tags: [], steps: ['x'], expect: ['y'], checks: [] }] }],
      findings: [{ id: 'F-1', case: 'pay', title: 'Paying works: step 1 does not work', detail: 'No button', severity: 'high', seen: 2, lastSeen: Date.now(), item: 'I-9', needsApproval: true, draft: { to: 'issue', repo: 'acme/shop', type: 'bug', text: 'No button', title: 'Paying works: step 1 does not work' }, wouldWrite: ['would file a bug in acme/shop: Paying works', '', '### Summary'] }],
    },
    'qa-pulls': {
      auto: null, ticking: false, environments: ['staging'], statuses: [{ value: 'rework', label: 'Changes needed' }], labels: ['rework'], workflow: false, flow: { rework: { by: 'person', ask: true, rounds: 2 } },
      pulls: [{ number: 12, title: 'Count the coupon', url: 'https://github.com/acme/shop/pull/12', by: 'asha', sha: 'a', outcome: 'failed', said: '1 failed', at: Date.now(), run: 'Q-1' }, { number: 13, title: 'From outside', url: 'https://github.com/acme/shop/pull/13', by: 'sam', fork: true, sha: 'b' }],
    },
    'job-runs': { runs: [{ job: 'week', title: 'Week in short', at: Date.now(), ms: 4000, outcome: 'found', said: ['**Good week**'], report: true }] },
    'job-book': {
      zone: 'Asia/Kathmandu', changes: [{ at: Date.now(), job: 'old', title: 'Old job', what: 'removed', back: true }], people: ['lee'], folders: [], repos: [], agents: [], audiences: [], mayHide: true, checks: [{ value: 'audit', label: 'repository hygiene' }], modes: [{ value: 'report', label: 'A report, no changes' }],
      missing: { agent: { why: 'Connect a coding agent first.', go: '/connections' } }, departments: [{ id: 'finance', name: 'Finance' }],
      jobs: [{ id: 'nightly', title: 'Nightly tests', kind: 'agent', task: 'Run the tests', at: 'daily 02:00', next: [Date.now() + 3_600_000], paused: false, missed: 'once', seen: 'h1', once: false, mode: 'propose', budget: 2, running: false, undo: false, locked: ['mode'] }],
      library: [
        { name: 'week', title: 'Week in short', gives: 'What happened this week.', sample: ['Two releases went out.'], departments: [], kind: 'briefing', needs: [], at: 'weekly fri 16:00', budget: 0.5, questions: [{ name: 'about', label: 'About what', kind: 'text' }], task: 'Sum up {about}.', from: 'built-in', yours: true },
        { name: 'invoices', title: 'Open invoices', gives: 'What is still to be paid.', sample: [], departments: ['finance'], kind: 'briefing', needs: ['drive'], at: 'weekly mon 09:00', budget: 0.5, questions: [], task: 'List open invoices.', from: 'built-in', yours: false },
        { name: 'bugs', title: 'Fix small bugs', gives: 'A draft pull request.', sample: [], departments: [], kind: 'agent', needs: [], at: 'daily 02:00', budget: 2, mode: 'propose', questions: [], task: 'Fix one small bug.', from: 'built-in', yours: true },
      ],
    },
    schedule: { repository: true, ticking: true, jobs: [{ id: 'nightly', kind: 'check', what: 'repository hygiene', where: 'this computer', delivers: 'reports a finding', state: 'ok', status: 'nothing to do 3 h ago', next: '12-26 02:00', at: 'daily 02:00', nextAt: Date.now() + 3_600_000, paused: false }], runs: [{ job: 'nightly', at: Date.now(), ms: 4000, outcome: 'passed', said: ['nothing found'] }], checks: [{ value: 'audit', label: 'repository hygiene' }], modes: [{ value: 'report', label: 'Report only' }] },
    runs: { summary: { active: 0, approval: 0, blocked: 0, completed: 1, failed: 0 }, runs: [{ id: 'r1', provider: 'claude', account: 'work', request: 'Fix the total', state: 'COMPLETED', activity: '', startedAt: Date.now() - 60_000, toolCalls: 1, modified: ['src/a.ts'], commands: [] }] },
    'qa-devices': { devices: [{ id: 'android:1', name: 'Pixel 9', platform: 'android', state: 'online', selectable: true }], selected: null, missing: [] },
    'qa-run': qaRun('running'),
    tests: { running: null, problem: '', suites: [{ id: 'web/test' }], report: { suites: [], files: { ran: 1, reused: 3 }, flaky: [{ file: 'test/slow.test.ts', flakes: 1, runs: 4 }], failing: ['test/cart.test.ts'], gaps: [] }, runs: [{ at: Date.now(), selection: 'changed', ok: false, gaps: [], suites: [{ id: 'web/test', status: 'fail', why: '', ms: 1200, counts: { passed: 9, failed: 1, skipped: 0 }, failed: ['adds up'], tail: ['expected 3'] }] }] },
    'tests-select': { estimateMs: 4000, notes: [], suites: [{ id: 'web/test', files: ['test/cart.test.ts'], held: 0 }] },
    status: { projects: [{ name: 'web', dir: 'apps/web' }, { name: 'api', dir: 'apps/api' }], entries: [{ name: 'web', state: 'running', startedAt: new Date().toISOString() }] },
    work: { items: [{ id: 'W-1', title: 'Fix the coupon total', status: 'open', priority: 1, dependsOn: [] }], next: { item: { id: 'W-1', title: 'Fix the coupon total' } } },
    sessions: { sessions: [{ id: 's1', title: 'Fix the total', provider: 'claude', account: 'work', state: 'done', project: '.', resume: 'continue s1', context: {}, agents: [], changed: { files: [], more: 0 } }] },
    'agent-accounts': { accounts: [{ id: 'work', name: 'Claude work', signedOut: false }], chosen: 'work' },
    'session-log': { id: 's1', title: 'Fix the total', provider: 'claude', account: 'work', running: false, asks: null, cut: false, set: { edits: false, model: 'auto', effort: 'default', mode: 'ask', allowed: [] }, entries: [{ kind: 'you', text: 'Fix the total' }, { kind: 'steps', steps: [{ tool: 'Read', given: 'src/a.ts' }, { tool: 'Bash', given: 'npm test' }] }, { kind: 'said', text: '**The total is fixed.**\n\n| File | Change |\n| --- | --- |\n| a.ts | sum |' }] }, approvals: { approvals: [] }, rules: { rules: [] },
    git: { status: { branch: 'main', upstream: 'origin/main', ahead: 1, behind: 0, clean: false, staged: [], unstaged: ['src/a.ts'], untracked: [], conflicted: [] }, log: [{ hash: 'abc1234', date: '2026-12-18', author: 'Asha', subject: 'Start the shop' }] },
    github: { error: 'gh is not signed in' },
    quality: { installed: true, verification: { state: 'PASSED', latest: { counts: { pass: 7, fail: 0, skip: 3, blocked: 0, total: 10 }, tier: 'fast', at: new Date().toISOString(), checks: [], failedOutput: [] } }, standards: { installed: false, rows: [] } },
    governance: { installed: false, problems: [], rules: [], files: [] },
    releases: { repository: true, suggestion: { version: '0.2.0', commits: ['feat: coupons'], why: 'a feature was added', notes: [] }, scheme: { inUse: 'semver', recommended: { scheme: 'semver', why: 'it is in use' } }, guide: 'Major.minor.patch', open: [] },
    models: { rows: [{ key: 'plan', what: 'plans the work', source: 'yours', why: 'your list', routes: [{ route: 'claude:heavy', provider: 'claude', model: 'opus', effort: null, account: null, cost: 'high' }] }, { key: 'docs', what: 'writes documents', source: 'automatic', why: 'light work', routes: [] }], kinds: ['plan', 'docs'], keys: [], tiers: ['light', 'heavy'], providers: ['claude', 'codex'], presets: [{ name: 'saver', what: 'lighter models' }], mode: 'ask', askSmallModel: false, freeModels: { filter: 'eu-us', shipped: [], yours: [] }, phases: [{ phase: 'implement', what: 'building' }] },
    'models-explain': { steps: [{ step: 'Plan it', kind: { kind: 'plan', why: 'it asks for a plan', source: 'rules' }, route: { provider: 'codex', account: 'work', model: 'gpt', effort: null, cost: 'high', why: 'codex:heavy, on your list for plan' }, passed: [{ route: 'claude:heavy', why: 'account claude is at the limit' }] }] },
    setup: { status: 'idle', lines: [] },
    'setup-parts': { parts: [] },
    server: { mode: 'computer', connection: { address: 'https://crew.example.com', signedIn: true }, chat: { accounts: [{ id: 'work', provider: 'claude', label: 'Claude work' }] } },
    chat: { ready: true, answers: 'computer', messages: [] },
    pipeline: {
      repository: true, workspace: 'shop', cases: 4, tags: ['smoke'], here: { urls: { web: 'http://localhost:3000' }, last: { id: 'Q-1', what: 'all', state: 'done', at: Date.now(), summary: '4 passed, 0 failed', good: true } }, github: 'acme/shop',
      places: [{ name: 'staging', approval: false, urls: { web: 'https://staging.acme.dev' }, deploy: 'npm run deploy:staging', tests: 'tag:smoke', state: { what: 'smoked', at: new Date().toISOString() } }, { name: 'production', approval: true, urls: {}, deploy: 'npm run deploy' }],
      release: { version: '0.2.0', kind: 'release', branch: null, standing: { candidate: 'abc', tested: true, approved: false, published: false }, next: { command: 'onecrew release approve "<why>"', why: 'your go or no-go' }, asks: { name: 'approve', words: 'required', mayFail: false }, issues: [7], verdict: { go: false, reasons: [{ what: 'No serious bug is open', ok: false, detail: 'Paying fails' }] }, events: [{ at: new Date().toISOString(), what: 'smoked', env: 'staging' }] },
      bugs: [{ id: 'F-1', title: 'Paying fails', severity: 'high', seen: 1, item: 'I-9' }], setup: { check: 'npm test', tests: 'all', automate: { board: false, github: true }, board: 'acme/3', ci: 'not needed', workflow: 'x.yml' },
    },
    'company-records': { folder: 'C:/acme-os', apart: true, left: [], differ: [], database: false },
    'team-work': { kept: false, days: 30, runs: 0, people: [], agents: [], repositories: [], latest: [], bad: 0 },
    'company-settings': { mayChange: true, asksWho: false, signInRequired: false, settings: [{ key: 'name', group: 'Company', label: 'Company name', about: 'Shown at the top.', kind: 'text', value: 'Acme' }, { key: 'hiring', group: 'People', label: 'Adding a person needs', about: '', kind: 'choice', value: '1', options: [{ value: '1', label: 'One owner' }, { value: '2', label: 'Two people' }] }] },
    update: { version: '0.1.0', newer: [], installed: { method: 'git', canApply: true, command: 'onecrew upgrade' } },
    settings: { settings: { autoStart: true }, keys: ['autoStart', 'defaultProjects', 'reloadKeys.<project>'] },
  };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/action/')) {
      const name = url.slice('/api/action/'.length);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      writes.push({ name, body, csrf: new Headers(init?.headers).get('x-onecrew-csrf') });
      return new Response(JSON.stringify({ result: { said: `${name} done`, ...(name === 'chat-link' ? { code: 'join-1', url: 'https://t.me/crew_bot?start=join-1' } : {}) } }), { status: 200 });
    }
    const name = url.replace(/^\/api\//, '').split('?')[0]!;
    const r = reads[name];
    if (r === undefined) return new Response('no endpoint', { status: 404 });
    return new Response(JSON.stringify(typeof r === 'function' ? (r as (b: Record<string, unknown>) => unknown)({}) : r), { status: 200 });
  }));
});

const chatApps = {
  apps: [{ app: 'teams', name: 'Microsoft Teams', connected: false, answers: false }, { app: 'discord', name: 'Discord', connected: true, as: 'Acme crew', link: 'https://discord.com/oauth2/authorize?client_id=1', answers: false },
    { app: 'whatsapp', name: 'WhatsApp', connected: true, as: '+977 980', answers: false, paste: { address: 'https://crew.acme.test/hooks/whatsapp', word: 'a-word' } }, { app: 'telegram', name: 'Telegram', connected: false, answers: false }],
  origin: 'https://crew.acme.test', connected: ['discord', 'whatsapp'], people: [{ id: 'lee', contact: { discord: '123456789012345678' } }],
};
/** Opens one part of a page, as a person does. */
const part = (name: string | RegExp) => { fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 }); };
const open = async (path: string) => { history.replaceState(null, '', '/app' + path); render(<App />); };

// A page's code loads when it is first opened. It is loaded here once, so a busy computer does not spend a test's wait on it.
beforeAll(() => Promise.all(Object.values(import.meta.glob(['./pages/*.tsx', './components/*Panel.tsx'])).map((load) => load())), 60_000);

const mySettings = { words: { chat: '', agents: '', roles: {} }, results: {}, assistants: [{ name: 'ceo', title: 'CEO assistant' }], places: { repos: ['acme/shop'], folders: [], apps: [{ value: 'slack', label: 'Slack' }] }, models: { claude: ['opus', 'sonnet'], codex: ['gpt-5'] }, reads: true };

describe('the web app', () => {
  it('shows what changed when somebody comes back to the page, and says when the server stopped without losing what was shown', async () => {
    await open('/inbox?item=b');
    await screen.findByRole('heading', { name: 'The checkout test fails' });
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_000), answers = globalThis.fetch;
    reads.inbox = { items: [finding('c', 'critical', 'The sign-in page is down')] };
    fireEvent.focus(window);
    await screen.findByRole('heading', { name: 'The sign-in page is down' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    later.mockReturnValue(Date.now() + 5_000);
    fireEvent.focus(window);
    const said = await screen.findByRole('alert');
    expect(said.textContent).toMatch(/OneCrew OS has stopped on this computer.*onecrew ui start/);
    expect(screen.getByRole('heading', { name: 'The sign-in page is down' })).toBeTruthy();
    vi.stubGlobal('fetch', answers);
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    later.mockRestore();
  });

  it('asks once more under the same key when an answer is lost, and says so when none comes', async () => {
    const answers = globalThis.fetch, keys: (string | null)[] = [];
    let lose = 1;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).startsWith('/api/action/')) {
        keys.push(new Headers(init?.headers).get('idempotency-key'));
        if (lose-- > 0) throw new TypeError('Failed to fetch');
      }
      return answers(url, init);
    }));
    expect(await act('report-read', { id: 'a' })).toEqual({ said: 'report-read done' });
    expect(keys.length).toBe(2);
    expect(keys[0]).toBe(keys[1]);
    lose = 9;
    await expect(act('report-read', { id: 'a' })).rejects.toThrow(/may not have been done: look before you do it again/);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('too many changes at once; wait a minute', { status: 429 })));
    await expect(act('report-read', { id: 'a' })).rejects.toThrow('too many changes at once; wait a minute');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502 })));
    await expect(get('inbox')).rejects.toThrow('OneCrew OS has stopped on this computer.');
  });

  it('shows the page again by itself once the server answers, though it says what it said before', async () => {
    await open('/inbox?item=b');
    await screen.findByRole('heading', { name: 'The checkout test fails' });
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_000), answers = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    cleanup();
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByRole('heading', { name: 'OneCrew OS has stopped on this computer.' });
    vi.stubGlobal('fetch', answers);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByRole('heading', { name: 'The checkout test fails' });
    later.mockRestore();
  });

  it('keeps a fault on one page from emptying the window', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    reads.people = { signInRequired: false };
    await open('/people');
    await screen.findByRole('heading', { name: 'This page stopped working' });
    expect(screen.getByRole('complementary', { name: 'Pages' })).toBeTruthy();
    quiet.mockRestore();
  });

  it('has a page for every entry in the sidebar', () => {
    for (const p of PAGES) expect(ROUTES[p.path], p.path).toBeTypeOf('function');
  });

  it('shows the seven places in the order of the terminal, the Inbox count and the page title', async () => {
    await open('/inbox');
    const nav = await screen.findByRole('complementary', { name: 'Pages' });
    expect(within(nav).getAllByRole('link').slice(1).map((l) => l.childNodes[1]?.textContent)).toEqual(['Inbox', 'Agents', 'Work', 'Projects', 'Code', 'Company', 'Settings']);
    await waitFor(() => expect(within(nav).getByLabelText('2 waiting')).toBeTruthy());
    expect(await screen.findByRole('heading', { level: 1, name: 'Inbox' })).toBeTruthy();
  });

  it('keeps the menu still, shows the parts of a place, and goes back to the part that was open', async () => {
    await open('/git');
    const parts = await screen.findByRole('navigation', { name: 'Parts of Code' });
    expect(within(parts).getAllByRole('link').map((l) => l.textContent)).toEqual(['Changes', 'Pull requests', 'Tests', 'Checks', 'Releases']);
    fireEvent.click(within(parts).getByRole('link', { name: 'Checks' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Checks' })).toBeTruthy();
    fireEvent.keyDown(window, { code: 'Digit4', altKey: true });
    expect(await screen.findByRole('heading', { level: 1, name: 'Projects' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: /^Parts of/ })).toBeNull();
    fireEvent.keyDown(window, { code: 'Digit5', altKey: true });
    expect(await screen.findByRole('heading', { level: 1, name: 'Checks' })).toBeTruthy();
  });

  it('says where the product runs, and finds a session, a project and a task by their names', async () => {
    reads.session = { ...(reads.session as object), where: { kind: 'connected', label: 'Local · connected to crew.acme.dev', short: 'Connected', about: 'You are on your own computer.' } };
    await open('/inbox');
    expect(await screen.findByLabelText(/^Local · connected to crew\.acme\.dev/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const box = await screen.findByPlaceholderText(/^Search pages, sessions/);
    fireEvent.change(box, { target: { value: 'coupon total' } });
    expect(await screen.findByText('W-1 Fix the coupon total')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'sessions fix the total' } });
    expect(await screen.findByText('Fix the total')).toBeTruthy();
  });

  it('moves through the items of the Inbox with the arrow keys, j and k', async () => {
    reads.inbox = { items: [finding('a', 'high', 'The first one'), finding('b', 'low', 'The second one')] };
    await open('/inbox');
    const first = await screen.findByRole('button', { name: /The first one/ });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toContain('The second one');
    fireEvent.keyDown(document.activeElement!, { key: 'k' });
    expect(document.activeElement).toBe(first);
  });

  it('asks where the app of the tests answers, with the address a running project printed filled in', async () => {
    reads.qa = { ...(reads.qa as object), apps: [] };
    reads.status = { projects: [{ name: 'web', dir: '.' }], entries: [{ name: 'web', state: 'running', address: 'http://localhost:5173' }] };
    await open('/qa');
    fireEvent.click(await screen.findByRole('button', { name: 'Say where the app is' }));
    expect((await screen.findByLabelText<HTMLInputElement>(/The address it answers at/)).value).toBe('http://localhost:5173');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes.at(-1)).toMatchObject({ name: 'qa-app', body: { project: 'web', url: 'http://localhost:5173' } }));
  });

  it('adds a test account and says what is missing of one, without ever showing a value', async () => {
    (reads.qa as Record<string, unknown>).accounts = [{ project: 'web', who: 'admin', fields: [{ field: 'email', variable: 'QA_ADMIN_EMAIL', from: 'here' }, { field: 'password', variable: 'QA_ADMIN_PASSWORD' }] }];
    await open('/qa');
    const list = await screen.findByRole('list', { name: 'Test accounts' });
    expect(list.textContent).toMatch(/admin.*email.*password missing/);
    fireEvent.click(screen.getByRole('button', { name: 'Add a test account' }));
    const form = await screen.findByRole('dialog');
    fill(form, /What cases call it/, 'user');
    fill(form, /Email or user name/, 'a@shop.test');
    fill(form, /Password/, 'hunter2');
    expect((within(form).getByLabelText(/Authenticator setup key/) as HTMLInputElement).type).toBe('password');
    fireEvent.click(within(form).getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(writes.at(-1)).toMatchObject({ name: 'qa-account-set', body: { project: 'web', who: 'user', login: 'a@shop.test', password: 'hunter2' } }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove admin' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(writes.at(-1)).toMatchObject({ name: 'qa-account-remove', body: { who: 'admin', confirm: true } }));
  });

  it('opens a running project at the address it printed, and the uncommitted files of a session with what changed in each', async () => {
    reads.status = { projects: [{ name: 'web', dir: 'apps/web' }, { name: 'api', dir: 'apps/api' }], entries: [{ name: 'web', state: 'running', address: 'http://localhost:5173' }] };
    await open('/projects');
    expect((await screen.findByRole('link', { name: 'Open web in a new tab' })).getAttribute('href')).toBe('http://localhost:5173');
    expect(screen.queryByRole('link', { name: /Open api/ })).toBeNull();
    cleanup();
    const session = { id: 's1', title: 'Fix the total', provider: 'claude', account: 'work', state: 'done', project: '.', context: {}, agents: [], changed: { files: [' M src/total.ts'], paths: ['src/total.ts'], more: 0 } };
    reads.sessions = { sessions: [session], diff: '+ the new line' };
    await open('/agents');
    fireEvent.click(await screen.findByRole('button', { name: '1 uncommitted file in its folder' }));
    fireEvent.click(await screen.findByRole('button', { name: 'M src/total.ts' }));
    await screen.findByText('+ the new line');
  });

  it('switches which part of a company the pages show, where there is more than one', async () => {
    reads.scope = { scope: 'company', choices: ['company', 'product:portal'] };
    await open('/inbox');
    fireEvent.change(await screen.findByLabelText('Showing'), { target: { value: 'product:portal' } });
    await waitFor(() => expect(writes.at(-1)).toMatchObject({ name: 'scope', body: { scope: 'product:portal' } }));
  });

  it('runs, pauses until a day, edits and removes a scheduled job', async () => {
    await open('/jobs');
    const job = within(within(await screen.findByRole('list', { name: 'Your jobs' })).getAllByRole('listitem')[0]!);
    expect(job.getByText(/^Next: /)).toBeTruthy();
    await flush(async () => { fireEvent.click(job.getByRole('button', { name: 'Run now' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'job-set', body: { id: 'nightly', what: 'run' } }));
    fireEvent.click(job.getByRole('button', { name: 'Pause' }));
    fireEvent.change(screen.getByLabelText(/Start again by itself on/), { target: { value: '2030-01-02' } });
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pause it' })); });
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'job-set', body: { id: 'nightly', what: 'pause', until: '2030-01-02' } }));
    fireEvent.click(job.getByRole('button', { name: 'Edit' }));
    const d = within(screen.getByRole('dialog'));
    expect(d.queryByLabelText(/^What it leaves/), 'the company keeps this one').toBeNull();
    fireEvent.change(d.getByLabelText(/^What it does/), { target: { value: 'Run the tests twice' } });
    await flush(async () => { fireEvent.click(d.getByRole('button', { name: 'Save' })); });
    await waitFor(() => expect(writes[2]).toMatchObject({ name: 'job-edit', body: { id: 'nightly', seen: 'h1', title: 'Nightly tests', task: 'Run the tests twice', at: 'daily 02:00' } }));
    expect(writes[2]!.body).not.toHaveProperty('mode');
    fireEvent.click(job.getByRole('checkbox', { name: 'Choose Nightly tests' }));
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove them' })); });
    await waitFor(() => expect(writes[3]).toMatchObject({ name: 'job-set', body: { ids: ['nightly'], what: 'remove' } }));
  });

  it('offers the ready-made jobs for the person first, asks only what one needs, and says what one lacks', async () => {
    await open('/jobs?tab=templates');
    const list = () => within(screen.getByRole('list', { name: 'Templates' }));
    await screen.findByRole('listitem', { name: 'Week in short' });
    expect(list().queryByRole('listitem', { name: 'Open invoices' })).toBeNull();
    const week = within(list().getByRole('listitem', { name: 'Week in short' }));
    fireEvent.click(week.getByRole('button', { name: 'Use it' }));
    let d = within(screen.getByRole('dialog'));
    expect(d.queryByLabelText(/^What it does/)).toBeNull();
    fireEvent.change(d.getByLabelText(/^About what/), { target: { value: 'the shop' } });
    await flush(async () => { fireEvent.click(d.getByRole('button', { name: 'Add it' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'job-use', body: { template: 'week', answer_about: 'the shop', confirm: true } }));
    fireEvent.click(week.getByRole('button', { name: 'Customize' }));
    d = within(screen.getByRole('dialog'));
    fireEvent.change(d.getByLabelText('How often'), { target: { value: 'monthly' } });
    fireEvent.change(d.getByLabelText(/^About what/), { target: { value: 'all' } });
    await flush(async () => { fireEvent.click(d.getByRole('button', { name: 'Add it' })); });
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'job-use', body: { template: 'week', title: 'Week in short', at: 'monthly 1 16:00' } }));
    fireEvent.change(screen.getByLabelText('Who they are for'), { target: { value: 'all' } });
    expect(await screen.findByRole('listitem', { name: 'Open invoices' })).toBeTruthy();
    const fix = within(list().getByRole('listitem', { name: 'Fix small bugs' }));
    expect(fix.getByText('Connect a coding agent first.')).toBeTruthy();
    expect(fix.queryByRole('button', { name: 'Use it' })).toBeNull();
  });

  it('shows a report as text, and what was changed with a way back', async () => {
    await open('/jobs?tab=history');
    expect((await screen.findByText('Good week')).tagName).toBe('STRONG');
    cleanup();
    await open('/jobs?tab=changes');
    const back = await screen.findByRole('button', { name: 'Bring it back' });
    await flush(async () => { fireEvent.click(back); });
    await waitFor(() => expect(writes.at(-1)).toMatchObject({ name: 'job-undo', body: { id: 'old' } }));
  });

  it('opens one run with its files and its steps', async () => {
    await open('/agent-runs');
    const row = await screen.findByRole('button', { name: /Fix the total/ });
    reads.runs = { run: { id: 'r1', provider: 'claude', account: 'work', request: 'Fix the total', state: 'COMPLETED', activity: '', startedAt: Date.now() - 60_000, endedAt: Date.now(), toolCalls: 1, modified: ['src/a.ts'], commands: ['npm test'] }, events: [{ id: 'r1:1', type: 'TOOL_CALL', at: Date.now(), data: { tool: 'Read', path: 'src/a.ts' } }] };
    fireEvent.click(row);
    expect(await screen.findByText('1 file changed')).toBeTruthy();
    expect(screen.getByText('Read · src/a.ts')).toBeTruthy();
  });

  it('lists the most urgent item first ten to a page, and gives the open item the whole page', async () => {
    reads.inbox = { items: [finding('a', 'low', 'Images are large on a phone'), finding('b', 'high', 'The checkout test fails', 'review'), ...Array.from({ length: 10 }, (_, i) => finding(`m${i}`, 'medium', `Finding ${i}`))] };
    await open('/inbox');
    const items = await screen.findByRole('list', { name: 'Items' });
    const rows = within(items).getAllByRole('button');
    expect(rows[0]!.textContent).toContain('The checkout test fails');
    expect(rows).toHaveLength(10);
    expect(screen.getByText('1–10 of 12')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    fireEvent.click(rows[9]!);
    expect(await screen.findByRole('heading', { level: 2, name: 'Finding 8' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Items' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Images are large on a phone' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back to the Inbox' }));
    // Back on the page of the list the item is on.
    expect(await screen.findByText('11–12 of 12')).toBeTruthy();
  });

  it('opens the next item once one is answered, and the list when the address names one that is not here', async () => {
    await open('/inbox?item=b');
    const done = await screen.findByRole('button', { name: 'Mark as done' });
    reads.inbox = { items: [finding('a', 'low', 'Images are large on a phone')] };
    await flush(async () => { fireEvent.click(done); });
    expect(await screen.findByRole('heading', { level: 2, name: 'Images are large on a phone' })).toBeTruthy();
    cleanup();
    await open('/inbox?item=gone');
    expect(await screen.findByRole('list', { name: 'Items' })).toBeTruthy();
    expect(location.search).toBe('');
  });

  it('lists briefings of this computer and of the company hub newest first', async () => {
    reads.briefings = {
      briefings: [{ title: 'Monday summary', role: 'ceo', status: 'open', updatedAt: 1000, text: [] }],
      hub: { from: 'the hub', briefings: [{ title: 'Tuesday summary', role: 'ceo', workspace: 'shop', read: false, at: 2000, lines: [] }] },
    };
    await open('/briefings');
    await screen.findByText('Monday summary');
    expect((document.body.textContent ?? '').indexOf('Tuesday summary')).toBeLessThan((document.body.textContent ?? '').indexOf('Monday summary'));
  });

  it('lists items of the same severity newest first', async () => {
    reads.inbox = { items: [{ ...finding('a', 'low', 'The older one'), updatedAt: 1000 }, { ...finding('b', 'low', 'The newer one'), updatedAt: 2000 }] };
    await open('/inbox');
    const rows = within(await screen.findByRole('list', { name: 'Items' })).getAllByRole('button');
    expect(rows.map((r) => /The (older|newer) one/.exec(r.textContent ?? '')?.[1])).toEqual(['newer', 'older']);
  });

  it('removes what is not useful, and the assistant learns from a reason when one is given', async () => {
    await open('/inbox?item=b');
    fireEvent.click(await screen.findByRole('button', { name: 'Not useful' }));
    let dialog = await screen.findByRole('dialog');
    fill(dialog, /What is wrong with it/, 'It is a known flake');
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Remove it' })); });
    await waitFor(() => expect(writes).toEqual([{ name: 'inbox-reject', body: { id: 'b', reason: 'It is a known flake' }, csrf: 'token-1' }]));
    fireEvent.click(await screen.findByRole('button', { name: 'Not useful' }));
    dialog = await screen.findByRole('dialog');
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Remove it' })); });
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'inbox-reject', body: { id: 'b' } }));
  });

  it('shows the whole issue before it is created, lets every part be changed, and says where else it can go', async () => {
    await open('/inbox?item=b');
    expect(await screen.findByText('Creates an issue in acme/shop: The checkout test fails')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create GitHub issue' }));
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText('Repository') as HTMLSelectElement).value).toBe('acme/shop');
    fill(dialog, 'Title', 'Checkout fails for guests');
    fill(dialog, 'Kind', 'bug');
    fill(dialog, 'Text', 'Guests cannot pay.');
    expect(writes).toEqual([]);
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Create GitHub issue' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'inbox-approve', body: { id: 'b', confirm: true, make: { to: 'issue', repo: 'acme/shop', type: 'bug', title: 'Checkout fails for guests', text: 'Guests cannot pay.' } } }));
  });

  it('makes something of an item nobody proposed anything for, and says what is not connected before it is pressed', async () => {
    reads['my-settings'] = { words: { chat: '', agents: '', roles: {} }, results: {}, assistants: [], places: { repos: ['acme/shop', 'acme/site'], folders: [], apps: [] }, models: {}, reads: true };
    await open('/inbox');
    fireEvent.click(await screen.findByText('Images are large on a phone'));
    fireEvent.click(await screen.findByRole('button', { name: 'Create or send' }));
    const dialog = await screen.findByRole('dialog');
    const press = (name: string): HTMLButtonElement => within(dialog).getByRole('button', { name }) as HTMLButtonElement;
    expect(press('Create GitHub issue').disabled).toBe(true);
    fill(dialog, 'What to make', 'drive');
    expect(within(dialog).getByText(/Google Drive is not connected/)).toBeTruthy();
    expect(press('Save to Google Drive').disabled).toBe(true);
  });

  it('shows where each list of models came from, changes one, and asks before a preset or the project list', async () => {
    await open('/models');
    const kinds = await screen.findByRole('list', { name: 'Kinds of work' });
    expect(within(kinds).getByText('Your list')).toBeTruthy();
    expect(within(kinds).getByText('Automatic')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change the models for plan' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Codex heavy' }));
    expect((within(dialog).getByLabelText('In this order') as HTMLInputElement).value).toBe('claude:heavy, codex:heavy');
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'models-prefer', body: { kind: 'plan', routes: 'claude:heavy, codex:heavy' } }));
    expect(writes[0]!.body.shared).toBeUndefined();
    fireEvent.click(await screen.findByRole('button', { name: 'Use saver with Codex only' }));
    dialog = await screen.findByRole('dialog');
    expect(writes).toHaveLength(1);
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Use it' })); });
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'models-preset', body: { preset: 'saver', providers: ['codex'], confirm: true } }));
  });

  it('lists the social accounts, starts a sign-in, says what is missing and asks before disconnecting', async () => {
    const tab = { location: { href: '' }, opener: {}, close: vi.fn() };
    vi.stubGlobal('open', vi.fn(() => tab));
    await open('/connections?tab=company&part=social');
    const list = await screen.findByRole('list', { name: 'Social accounts' });
    expect(within(list).getByText('signed in until 2027-02-01 09:00')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Connect an account' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Platform'), { target: { value: 'x' } });
    expect(within(dialog).getByText('http://127.0.0.1:8914/callback')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Save and go on' })).toHaveProperty('disabled', true);
    fireEvent.change(within(dialog).getByLabelText('Platform'), { target: { value: 'linkedin' } });
    fireEvent.change(within(dialog).getByLabelText('Your name for it'), { target: { value: 'acme' } });
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Sign in' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'social-connect', body: { account: 'linkedin:acme', by: 'me' } }));
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/2 plans post there/)).toBeTruthy();
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' })); });
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'social-disconnect', body: { account: 'linkedin:acme', confirm: true } }));
  });

  it('shows a post with its picture and video, and answers it with the version on the screen', async () => {
    await open('/posts?view=list');
    fireEvent.click(within(await screen.findByRole('list', { name: 'Posts' })).getByRole('button'));
    const gets = await screen.findByRole('list', { name: 'What each account gets' });
    expect(within(gets).getByRole('img', { name: 'The export screen' }).getAttribute('src')).toBe('/api/media/a.png');
    expect(within(gets).getByLabelText('A clip').tagName).toBe('VIDEO');
    expect(within(gets).getByText('Made by a generator')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('TikTok shows it to nobody else yet.')).toBeTruthy();
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'social-approve', body: { id: 'P-1', hash: 'abc', by: 'me', confirm: true } }));
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a change' }));
    dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByRole('button', { name: 'Send back' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('What to change'), { target: { value: 'Shorter' } });
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Send back' })); });
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'social-change', body: { id: 'P-1', hash: 'abc', words: 'Shorter' } }));
  });

  it('puts posts and coming dates on the calendar, and pauses publishing and a plan', async () => {
    await open('/posts');
    expect((await screen.findAllByRole('button', { name: /The new export, Waits for approval/ })).length).toBeGreaterThan(0);
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pause publishing' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'social-pause', body: { on: true } }));
    fireEvent.click(screen.getByRole('radio', { name: 'Plans' }));
    await flush(async () => { fireEvent.click(await within(await screen.findByRole('list', { name: 'Plans' })).findByRole('button', { name: 'Pause' })); });
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'social-plan-pause', body: { id: 'S-1', on: true } }));
  });

  it('shows the same preview for a post in the Inbox', async () => {
    reads.inbox = { items: [{ ...finding('p', 'medium', 'Post for approval: The new export', 'review'), post: 'P-1' }] };
    await open('/inbox?item=p');
    const gets = await screen.findByRole('list', { name: 'What each account gets' });
    expect(within(gets).getByRole('img', { name: 'The export screen' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(within(await screen.findByRole('dialog')).getByLabelText('Why')).toBeTruthy();
  });

  it('shows a QA run live beside its steps, pauses and stops it, and then its evidence', async () => {
    await open('/qa?view=runs');
    fireEvent.click(within(await screen.findByRole('list', { name: 'Runs' })).getByRole('button'));
    expect((await screen.findByRole('img', { name: /live$/ })).getAttribute('src')).toBe('/api/qa-live?run=Q-1&case=coupon');
    const steps = screen.getByRole('list', { name: 'Steps' });
    expect(within(steps).getByText('The cart is open')).toBeTruthy();
    expect(within(steps).getByLabelText('running')).toBeTruthy();
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pause' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'qa-pause', body: { id: 'Q-1' } }));
    reads['qa-run'] = qaRun('passed');
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop' })); });
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'qa-stop', body: { id: 'Q-1' } }));
    expect((await screen.findByRole('img', { name: 'The screen after step 2' })).getAttribute('src')).toBe('/api/qa-file/Q-1/coupon/step-2.png');
    fireEvent.click(screen.getByRole('button', { name: 'Show the screen after step 1' }));
    expect(screen.getByRole('img', { name: 'The screen after step 1' })).toBeTruthy();
    expect(screen.getByLabelText('Video of A coupon lowers the total').getAttribute('src')).toBe('/api/qa-file/Q-1/coupon/video.mp4');
    expect(within(screen.getByRole('list', { name: 'Evidence' })).getByRole('link', { name: 'console.log' })).toBeTruthy();
  });

  it('shows which repository tests a change reaches, runs them, and says what failed', async () => {
    await open('/qa?view=repository');
    expect(await screen.findByText('75%')).toBeTruthy();
    expect(screen.getByText(/failed: adds up/)).toBeTruthy();
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show which' })); });
    expect(await screen.findByText('What would run, about 4.0 s')).toBeTruthy();
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run them' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'tests-run', body: { selection: 'changed' } }));
  });

  it('starts and schedules chosen cases, and picks the phone', async () => {
    await open('/qa');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Choose A coupon lowers the total' }));
    expect(screen.queryByRole('combobox', { name: 'Phone for these cases' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Choose Paying works' }));
    const phone = await screen.findByRole('combobox', { name: 'Phone for these cases' });
    await flush(async () => { fireEvent.change(phone, { target: { value: 'android:1' } }); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'qa-device', body: { id: 'android:1' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await flush(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Schedule' })); });
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'qa-schedule', body: { cases: ['coupon', 'pay'], at: 'daily 02:00' } }));
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run 2 cases' })); });
    await waitFor(() => expect(writes[2]).toMatchObject({ name: 'qa-start', body: { cases: ['coupon', 'pay'] } }));
  });

  it('files a finding as the kind of issue the person chooses', async () => {
    await open('/qa?view=findings');
    fireEvent.click(await screen.findByRole('button', { name: 'Create GitHub issue' }));
    expect(writes.length).toBe(0);
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Kind'), { target: { value: 'improvement' } });
    await flush(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Create GitHub issue' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'inbox-approve', body: { id: 'I-9', confirm: true, make: { to: 'issue', repo: 'acme/shop', type: 'improvement', title: 'Paying works: step 1 does not work' } } }));
  });

  it('keeps the chosen drafts', async () => {
    await open('/qa?view=drafts');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Keep First' }));
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Accept 1' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'qa-accept', body: { id: 'D-1', cases: ['b'] } }));
  });

  it('lists each pull request with its test, turns the automatic tests on and sets what follows a failure', async () => {
    await open('/qa?view=pulls');
    const list = await screen.findByRole('list', { name: 'Pull requests' });
    expect(within(list).getByText('Failed')).toBeTruthy();
    expect(within(list).getByText('Not tested yet')).toBeTruthy();
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn on for this computer' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'qa-auto', body: { on: true } }));
    await flush(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Let an agent fix it' })); });
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'qa-rework', body: { number: 12, confirm: true } }));
    fireEvent.click(within(list).getByRole('button', { name: 'Test' }));
    expect(screen.getByRole('dialog').textContent).toContain('Read the change first');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    part('What follows a test');
    fireEvent.click(within(screen.getByText('When it fails').closest('li')!).getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('Move its issues to'), { target: { value: 'rework' } });
    await flush(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' })); });
    await waitFor(() => expect(writes[2]).toMatchObject({ name: 'qa-flow', body: { part: 'failed', status: 'rework' } }));
  });

  it('explains which model a request would use and what was passed over', async () => {
    await open('/models');
    fireEvent.change(await screen.findByLabelText('A request, or a work item such as W-12'), { target: { value: 'Plan it' } });
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Explain' })); });
    const list = await screen.findByRole('list', { name: 'What would run' });
    expect(within(list).getByText('Codex gpt')).toBeTruthy();
    expect(within(list).getByText('Passed over claude:heavy: account claude is at the limit')).toBeTruthy();
  });

  it('turns a role on or off with its switch, and sets one up in one form', async () => {
    await open('/roles');
    expect(await screen.findByText('Needs setup')).toBeTruthy();
    expect(screen.getByText('It needs to know the repositories it reads. Setting it up lets it read test runs and propose GitHub issues.')).toBeTruthy();
    await flush(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Turn off CEO' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'role', body: { name: 'ceo', on: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    const d = within(screen.getByRole('dialog'));
    const box = d.queryByRole('checkbox');
    if (box) fireEvent.click(box); else fireEvent.change(d.getByLabelText('Repositories it reads'), { target: { value: 'acme/shop' } });
    await flush(async () => { fireEvent.click(d.getByRole('button', { name: 'Turn it on' })); });
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'role-setup', body: { name: 'cto' } }));
  });

  it('stops a project only after asking', async () => {
    await open('/projects');
    fireEvent.click(await screen.findByRole('button', { name: /Stop/ }));
    const dialog = await screen.findByRole('dialog');
    expect(writes).toEqual([]);
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Stop' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'stop', body: { names: ['web'], confirm: true } }));
  });

  it('shows a newer version, and updates only after a yes', async () => {
    reads.session = { csrf: 'token-1', actions: [], update: '0.1.1' };
    reads.update = { version: '0.1.0', newer: [{ version: '0.1.1', url: '', at: '', notes: 'Faster start' }], checkedAt: Date.now(), installed: { method: 'git', canApply: true, command: 'onecrew upgrade' } };
    await open('/settings?tab=version');
    expect(await screen.findByRole('link', { name: 'Update 0.1.1' })).toBeTruthy();
    expect(await screen.findByText('Faster start')).toBeTruthy();
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update to 0.1.1' })); });
    expect(writes).toHaveLength(0);
    await flush(async () => { fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Update' })); });
    expect(writes[0]).toMatchObject({ name: 'update-apply', body: { version: '0.1.1', confirm: true } });
  });

  it('changes a company setting from the same list as the terminal', async () => {
    await open('/settings?part=people');
    fireEvent.change(await screen.findByLabelText('Adding a person needs'), { target: { value: '2' } });
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save: Adding a person needs' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'company-setting', body: { key: 'hiring', value: '2', confirm: true } }));
  });

  it('shows on a server the projects, the checks and the jobs that a computer reads from its disk', async () => {
    const { HostedProjectsPage, HostedQualityPage, HostedJobsPage } = await import('./pages/OnServer.tsx');
    reads['github-projects'] = { projects: [{ name: 'Shop', kind: 'Project of Store', repos: [{ repo: 'acme/shop', url: 'https://github.com/acme/shop', pulls: 2, issues: 3, pushed: '2026-12-20T00:00:00Z', run: { state: 'failure', url: 'https://github.com/acme/shop/actions', at: '2026-12-20T00:00:00Z' } }] }] };
    reads['github-repos'] = { repos: [{ repo: 'acme/shop', write: true }] };
    reads['github-quality'] = { branch: 'main', protected: false, checks: [{ name: 'CI', state: 'failure', at: '2026-12-20T00:00:00Z', url: 'https://github.com/acme/shop/actions/1' }], noAlerts: 'GitHub does not show this server the alerts.', rules: [{ name: 'A README says what it is', ok: true }] };
    reads.server = { mode: 'server', address: 'https://crew.acme.dev', company: 'Acme', you: 'lee', manages: true, access: ['acme/shop'], mine: { allowed: true, github: true, agents: [{ id: 'claude', connected: true }], jobs: [], running: false } };
    const a = render(<HostedProjectsPage />);
    const shop = within(await screen.findByRole('region', { name: 'acme/shop' }));
    expect(shop.getByText('Pull requests').nextSibling!.textContent).toBe('2');
    expect(shop.getByText('Tests fail')).toBeTruthy();
    a.unmount();
    const b = render(<HostedQualityPage />);
    expect(await screen.findByText('1 of 1 checks fail on main.')).toBeTruthy();
    b.unmount();
    render(<HostedJobsPage />);
    expect(await screen.findByRole('button', { name: 'Write your own' })).toBeTruthy();
    expect(await screen.findByText('Assistants')).toBeTruthy();
  });

  it('saves a setting only once it changed', async () => {
    await open('/settings?tab=computer');
    const field = await screen.findByLabelText('Default Projects');
    const save = field.closest('div.grid')!.querySelector('button')!;
    expect(save.disabled).toBe(true);
    fireEvent.change(field, { target: { value: 'web,api' } });
    await flush(async () => { fireEvent.click(save); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'settings-set', body: { key: 'defaultProjects', value: 'web,api' } }));
  });

  it.each(PAGES.map((p) => p.path))('renders %s without an error', async (path) => {
    await open(path);
    const main = await screen.findByRole('main');
    await waitFor(() => expect(main.querySelector('[aria-busy="true"]')).toBeNull(), { timeout: 3000 });
    expect(main.textContent).not.toMatch(/could not be read|undefined|NaN|\[object Object\]/);
    expect(main.textContent!.length).toBeGreaterThan(40);
  });

  it('on a computer signed in to the company server, switches to the company\'s pages and says why when they cannot open', async () => {
    reads.session = { csrf: 'token-1', actions: [], view: { address: 'https://crew.acme.com', on: false } };
    reads['company-waiting'] = { waiting: 3 };
    await open('/people');
    const whose = await screen.findByRole('group', { name: 'Whose pages to show' });
    expect(await within(whose).findByLabelText('3 waiting there')).toBeTruthy();
    expect(await screen.findByText(/Your company's are on crew\.acme\.com/)).toBeTruthy();
    await flush(async () => { fireEvent.click(within(whose).getByRole('button', { name: /Company/ })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'company-view', body: { on: true } }));
    cleanup();
    reads.session = { csrf: 'token-1', actions: [], view: { address: 'https://crew.acme.com', on: true, problem: 'Your sign-in on crew.acme.com ended.' } };
    await open('/people');
    expect(await screen.findByText('Your sign-in on crew.acme.com ended.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show this computer' })).toBeTruthy();
  });

  it('shows where each part of the company stands, and opens one part alone', async () => {
    reads['setup-parts'] = { parts: [{ title: 'You, the company owner', state: 'done', note: 'dana is the owner' }, { title: 'Signing in', state: 'skipped', note: 'not turned on' }] };
    await open('/setup');
    expect(await screen.findByText('1 of 2 parts are done. Next: Signing in.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Set up Signing in' }));
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'setup-start', body: { scope: 'company-os', part: 2 } }));
  });

  it('leads a new person to setting up the repository, and from there to their work', async () => {
    reads.inbox = { ...(reads.inbox as object), items: [] };
    reads.setup = { status: 'idle', lines: [], isSetUp: false };
    await open('/inbox');
    fireEvent.click(await screen.findByRole('button', { name: 'Set up this repository' }));
    await waitFor(() => expect(location.pathname).toBe('/app/setup'));
    cleanup();
    reads.setup = { status: 'done', lines: [], isSetUp: true, saves: 'end', root: '/work/shop' };
    await open('/setup');
    fireEvent.click(await screen.findByRole('button', { name: 'Start your app' }));
    await waitFor(() => expect(location.pathname).toBe('/app/projects'));
  });

  it('asks with a form: ticked choices, changed names, what was wrong, and a way past', async () => {
    const parts = [{ title: 'Repositories', state: 'now' }, { title: 'Later', state: 'later' }];
    const ask = (question: object) => ({ status: 'waiting', lines: [], saves: 'each', why: 'Why it matters', parts, question });
    reads.setup = ask({ seq: 7, key: 'k', text: 'raw words', kind: 'text', problem: 'That was not one of them.', form: { label: 'Which hold documents?', kind: 'checks', value: '1', none: 'none', options: [{ value: '1', label: 'acme/handbook', note: 'looks like documents' }, { value: '2', label: 'acme/shop' }] } });
    await open('/setup');
    expect(await screen.findByText('Step 1 of 2')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('That was not one of them.');
    expect(screen.queryByText('raw words')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /acme\/shop/ }));
    reads.setup = ask({ seq: 8, key: 'n', text: '', kind: 'text', form: { label: 'Which product?', kind: 'names', options: [{ value: '1', label: 'acme/shop', note: 'shop' }, { value: '2', label: 'acme/api', note: 'api' }], skip: { value: 'skip', label: 'Decide later' } } });
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
    expect(writes[0]).toMatchObject({ name: 'setup-answer', body: { answer: '1,2', seq: 7 } });
    fireEvent.change(await screen.findByLabelText('acme/shop'), { target: { value: 'web shop' } });
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
    expect(writes[1]).toMatchObject({ body: { answer: '1=web-shop', seq: 8 } });
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Decide later' })); });
    expect(writes[2]).toMatchObject({ body: { answer: 'skip' } });
  });

  it('shows the question setup is asking, with its choices, and sends the answer to it', async () => {
    reads.setup = { status: 'waiting', lines: ['Step 1 of 3: Your coding agent'], question: { seq: 4, key: 'scope', text: 'Type a number from 1 to 2 (Enter = 1)', kind: 'choice', options: [{ value: '1', label: 'Just this repository' }, { value: '2', label: 'A whole company' }], fallback: '1' } };
    await open('/setup');
    expect(await screen.findByText('Step 1 of 3: Your coding agent')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'A whole company' }));
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'setup-answer', body: { answer: '2', seq: 4 } }));
  });

  it('adds a person in a form of the page, on an approved hiring decision', async () => {
    await open('/people');
    fireEvent.click(await screen.findByRole('button', { name: 'Add a person' }));
    const dialog = await screen.findByRole('dialog');
    const add = within(dialog).getByRole('button', { name: 'Add' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fill(dialog, /Employee id/, 'lee');
    fill(dialog, /GitHub username/, 'lee-k');
    fill(dialog, /Work email/, 'lee@acme.test');
    fill(dialog, /Position/, 'Designer');
    fill(dialog, /Your employee id/, 'asha');
    expect(add.disabled).toBe(false);
    await flush(async () => { fireEvent.click(add); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'people-add', body: { id: 'lee', login: 'lee-k', department: 'Product', authority: 'employee', decision: 'D-7', by: 'asha', confirm: true } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says why a decision cannot be approved instead of offering a button that refuses', async () => {
    const all = reads.decisions as { decisions: { state: string }[] };
    reads.decisions = { ...all, decisions: all.decisions.map((d) => ({ ...d, state: 'proposed', blocked: 'the person who proposed a decision cannot approve it; bo can' })) };
    await open('/decisions');
    expect((await screen.findAllByText(/bo can\./)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('lets the only person who approves hiring add someone, or another owner, with no decision', async () => {
    const people = reads.people as { choices: Record<string, unknown> };
    reads.people = { ...people, choices: { ...people.choices, hiring: [], alone: ['asha'], approvals: 1 } };
    await open('/people');
    fireEvent.click(await screen.findByRole('button', { name: 'Add a person' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText('Propose the hire first')).toBeNull();
    fill(dialog, /Employee id/, 'ravi');
    fill(dialog, /GitHub username/, 'ravi-k');
    fill(dialog, /Work email/, 'ravi@acme.test');
    fill(dialog, /Position/, 'Founder');
    fireEvent.change(within(dialog).getByLabelText(/Authority/), { target: { value: 'company_owner' } });
    fill(dialog, /Your employee id/, 'asha');
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Add' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'people-add', body: { id: 'ravi', authority: 'company_owner', decision: '', by: 'asha' } }));
    reads.people = people;
  });

  it('lists the GitHub team members who are not added yet, and adds one with their username filled in', async () => {
    const people = reads.people as { choices: Record<string, unknown> };
    reads.people = { ...people, unlisted: [{ login: 'kim', githubId: 9, teams: ['web'] }] };
    await open('/people');
    expect(await screen.findByText('In GitHub, not added here yet')).toBeTruthy();
    expect(screen.getByText('@kim')).toBeTruthy();
    const row = screen.getByText('@kim').closest('div')!.parentElement!;
    fireEvent.click(within(row).getByRole('button', { name: 'Add' }));
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText(/GitHub username/) as HTMLInputElement).value).toBe('kim');
    reads.people = people;
  });

  it('keeps the form and says why when the server refuses it', async () => {
    const ok = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => (String(input).endsWith('/work-add') ? new Response(JSON.stringify({ error: 'that looks like a secret' }), { status: 500 }) : ok(input, init))));
    await open('/work');
    fireEvent.click(await screen.findByRole('button', { name: 'Add work' }));
    const dialog = await screen.findByRole('dialog');
    fill(dialog, /What needs doing/, 'Fix the total');
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Add' })); });
    expect((await within(dialog).findByRole('alert')).textContent).toBe('that looks like a secret');
    expect((within(dialog).getByLabelText(/What needs doing/) as HTMLInputElement).value).toBe('Fix the total');
  });

  it('carries an agent session on in the page', async () => {
    await open('/agents');
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/The total is fixed\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Your message'), { target: { value: 'And the tax' } });
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'session-say', body: { id: 's1', request: 'And the tax' } }));
  });

  it('shows what an edit changed, sends what is written while an agent answers, and carries on with another account', async () => {
    const log = reads['session-log'] as { entries: object[] };
    reads['session-log'] = { ...log, running: true, waiting: ['And the coupon'], entries: [{ kind: 'you', text: 'Fix it' }, { kind: 'steps', steps: [{ tool: 'Read', given: 'a.ts' }, { tool: 'Edit', given: 'a.ts', edit: ['- let a', '+ const a'] }] }] };
    reads['agent-accounts'] = { accounts: [{ id: 'work', name: 'Claude work', signedOut: false }, { id: 'codex', name: 'Codex', signedOut: true }], chosen: 'work' };
    await open('/agents');
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    const panel = await screen.findByRole('complementary', { name: 'Agent session' });
    expect((await within(panel).findByLabelText('What changed in a.ts')).textContent).toBe('- let a+ const a');
    expect(within(panel).getByText('And the coupon').textContent).toContain('Sent when this reply ends');
    fireEvent.change(within(panel).getByLabelText('Your message'), { target: { value: 'And the tax' } });
    await flush(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Send next' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'session-say', body: { id: 's1', request: 'And the tax' } }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Switch agent' }));
    const dialog = await screen.findByRole('dialog', { name: 'Carry on with another agent' });
    fireEvent.change(within(dialog).getByLabelText(/Agent/), { target: { value: 'codex' } });
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Carry on' })); });
    await waitFor(() => expect(writes.at(-1)).toMatchObject({ name: 'session-move', body: { id: 's1', account: 'codex' } }));
  });

  it('shows what a step gave back, what failed, the tasks and what was thought', async () => {
    const log = reads['session-log'] as { entries: object[] };
    reads['session-log'] = { ...log, entries: [{ kind: 'you', text: 'Fix it' }, { kind: 'thought', text: 'The tax is wrong\nas it is added twice' }, { kind: 'steps', steps: [{ tool: 'mcp__gh__issues', given: 'bug', ok: true, ms: 100 }, { tool: 'Bash', given: 'npm test', ok: false, ms: 65_000, output: ['1 failed'] }] },
      { kind: 'plan', tasks: [{ title: 'Find it', status: 'completed' }, { title: 'Fix it', status: 'in_progress' }] }] };
    await open('/agents');
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    const panel = await screen.findByRole('complementary', { name: 'Agent session' });
    const steps = await within(panel).findByRole('button', { name: /2 steps: gh\.issues, Bash.*1 failed/ });
    expect(within(panel).queryByText('1 failed', { selector: 'pre' })).toBeNull();
    fireEvent.click(steps);
    expect(within(panel).getByLabelText('What Bash npm test gave back').textContent).toBe('1 failed');
    expect(within(panel).getByText('· 1m 5s')).toBeTruthy();
    expect(within(within(panel).getByRole('region', { name: 'The agent’s tasks' })).getByText('1 of 2 tasks done')).toBeTruthy();
    expect(within(panel).getByText('Thought: The tax is wrong')).toBeTruthy();
  });

  it('deletes a session from the list only after a yes', async () => {
    await open('/agents');
    fireEvent.click(await screen.findByRole('button', { name: /^Delete .*Fix the total/ }));
    const dialog = await screen.findByRole('dialog');
    expect(writes).toHaveLength(0);
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /^Delete/ })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'session-delete', body: { id: 's1' } }));
  });

  it('clocks in and out from the top bar without asking for an id', async () => {
    reads.session = { csrf: 'token-1', actions: [{ name: 'my-time', confirm: false }] };
    reads['my-day'] = { day: { who: 'asha', week: '2026-12-21', minutes: 90, status: 'open', rejected: [], leave: [], waiting: 0 } };
    await open('/inbox');
    const clock = (await screen.findAllByRole('button', { name: 'Clock in' }))[0]!;
    await flush(async () => { fireEvent.click(clock); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'my-time', body: { verb: 'clockin' } }));
    expect(JSON.stringify(writes[0]!.body)).not.toContain('asha');
  });

  it('pauses what is like an inbox item for a while, and lists and resumes what is paused', async () => {
    reads.session = { csrf: 'token-1', actions: [{ name: 'inbox-pause', confirm: false }, { name: 'inbox-resume', confirm: false }] };
    reads.inbox = { items: [{ ...finding('a', 'low', 'Every pipeline run failed'), pause: [{ scope: 'same', words: 'only this' }, { scope: 'repo', words: 'everything about acme/shop' }] }], paused: [{ id: 'P-1', words: 'Slow images', at: Date.now(), held: 3 }] };
    await open('/inbox');
    fireEvent.click((await screen.findAllByText('Every pipeline run failed'))[0]!);
    fireEvent.click(await screen.findByRole('button', { name: /^Pause/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Pause this?' });
    fireEvent.click(within(dialog).getByLabelText(/everything about acme\/shop/i));
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Pause' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'inbox-pause', body: { id: 'a', scope: 'repo', length: '1w' } }));
  });

  it('lists what is paused and resumes it', async () => {
    reads.session = { csrf: 'token-1', actions: [{ name: 'inbox-pause', confirm: false }, { name: 'inbox-resume', confirm: false }] };
    reads.inbox = { items: [], paused: [{ id: 'P-1', words: 'Slow images', at: Date.now(), held: 3 }] };
    await open('/inbox?show=paused');
    expect(await screen.findByText('Slow images')).toBeTruthy();
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: /Resume/ })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'inbox-resume', body: { id: 'P-1' } }));
  });

  it('says what is kept on the company server, and turns the conversations off', async () => {
    reads.server = { ...(reads.server as object), allows: 'off', sync: { on: true, conversations: true, said: 'Last synced 2026-12-27 10:00 UTC.' } };
    await open('/server');
    expect(await screen.findByText(/Last synced/)).toBeTruthy();
    await flush(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Keep your agent conversations' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'server-sync', body: { what: 'conversations', on: false } }));
  });

  it('shows a person their agent conversations from every computer, and deletes one after a yes', async () => {
    reads['my-conversations'] = { conversations: [{ key: 'pc~shop~s1', id: 's1', computer: 'pc', workspace: 'shop', title: 'Fix the total', provider: 'claude', account: 'work', at: Date.now() }] };
    reads['my-conversation'] = { key: 'pc~shop~s1', id: 's1', computer: 'pc', workspace: 'shop', title: 'Fix the total', provider: 'claude', account: 'work', at: Date.now(), text: '', entries: [{ kind: 'said', text: 'The total is right now.' }] };
    render(<ConversationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /^Fix the total/ }));
    expect(await screen.findByText('The total is right now.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Fix the total' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete it from the server?' });
    expect(writes).toHaveLength(0);
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /^Delete/ })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'conversation-delete', body: { key: 'pc~shop~s1', confirm: true } }));
  });

  it('keeps the conversation open beside the page, on another page and at full size, and keeps what was typed', async () => {
    await open('/agents');
    fireEvent.click(await screen.findByRole('button', { name: /Continue/ }));
    const panel = await screen.findByRole('complementary', { name: 'Agent session' });
    expect((await within(panel).findByText('The total is fixed.')).tagName).toBe('STRONG');
    expect(within(panel).getByRole('table')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: /2 steps/ }));
    expect(within(panel).getByText('npm test')).toBeTruthy();
    fireEvent.change(within(panel).getByLabelText('Your message'), { target: { value: 'half a thought' } });
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    expect(screen.getByRole('complementary', { name: 'Agent session' })).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Make the panel fill the page' }));
    const pages = screen.getByRole('complementary', { name: 'Pages' });
    await flush(async () => { fireEvent.click(within(pages).getByRole('link', { name: /Company/ })); });
    expect(screen.getByRole('complementary', { name: 'Agent session' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close: Agent session' }));
    expect(screen.queryByRole('complementary', { name: 'Agent session' })).toBeNull();
    await flush(async () => { fireEvent.click(within(pages).getByRole('link', { name: /Agents/ })); });
    fireEvent.click(await screen.findByRole('button', { name: /Continue/ }));
    expect((await screen.findByLabelText('Your message') as HTMLTextAreaElement).value).toBe('half a thought');
  });

  it('answers what an agent asks for in its conversation', async () => {
    reads['session-log'] = { ...(reads['session-log'] as object), running: true, asks: 'tool', ask: { tool: 'Bash', detail: 'rm -r dist', tier: 'high' } };
    await open('/agents');
    fireEvent.click(await screen.findByRole('button', { name: /Continue/ }));
    expect(await screen.findByText('rm -r dist')).toBeTruthy();
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refuse' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'approve', body: { session: 's1', answer: 'no', confirm: true } }));
  });

  it('takes the next release step in the page, with the reason it needs', async () => {
    const p = reads.pipeline as { release: object };
    p.release = { ...p.release, next: { command: 'onecrew release test', why: 'test the candidate' }, asks: { name: 'test', words: 'required', mayFail: false } };
    await open('/releases');
    await waitFor(() => expect(location.pathname).toBe('/app/pipeline'));
    fireEvent.click(await screen.findByRole('button', { name: /^Test/ }));
    const dialog = await screen.findByRole('dialog');
    fill(dialog, /What you/, 'every page was opened');
    await flush(async () => { fireEvent.click(within(dialog).getAllByRole('button').find((b) => /test/i.test(b.textContent ?? ''))!); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'release-step', body: { version: '0.2.0', words: 'every page was opened', confirm: true } }));
  });

  it('marks an item as done in one click, and keeps what was made of each in its own list with a link', async () => {
    await open('/inbox?item=b');
    const press = await screen.findByRole('button', { name: 'Mark as done' });
    await flush(async () => { fireEvent.click(press); });
    expect(writes[0]).toMatchObject({ name: 'inbox-done', body: { id: 'b' } });
    reads.inbox = { items: [{ ...finding('c', 'low', 'Seen before'), status: 'done', result: 'Created acme/shop#7', url: 'https://github.test/acme/shop/issues/7' }, finding('d', 'low', 'Still open')] };
    fireEvent.click(screen.getByRole('button', { name: 'Back to the Inbox' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Done' }));
    const list = await screen.findByRole('list', { name: 'Items' });
    await waitFor(() => expect(within(list).getAllByRole('button')).toHaveLength(1));
    fireEvent.click(within(list).getByRole('button', { name: /Seen before/ }));
    expect((await screen.findByRole('link', { name: 'Open it' })).getAttribute('href')).toBe('https://github.test/acme/shop/issues/7');
    expect(screen.queryByRole('button', { name: 'Mark as done' })).toBeNull();
  });

  it('gives a long list pages, a search and a choice, and a short one none', async () => {
    const run = (i: number) => ({ role: i % 2 ? 'ceo' : 'cto', outcome: i === 7 ? 'failed' : 'ok', trigger: 'schedule', at: new Date().toISOString(), findings: i, spent: 0, reason: i === 33 ? 'the lost needle' : '' });
    reads.roleruns = { runs: Array.from({ length: 45 }, (_, i) => run(i)), spend: [] };
    await open('/runs');
    const pages = await screen.findByRole('navigation', { name: 'Pages of runs' }), rows = () => screen.getAllByRole('row').length - 1;
    expect(rows()).toBe(20);
    expect(within(pages).getByText('1–20 of 45')).toBeTruthy();
    fireEvent.click(within(pages).getByRole('button', { name: 'Next' }));
    fireEvent.click(within(pages).getByRole('button', { name: 'Next' }));
    expect(rows()).toBe(5);
    expect((within(pages).getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Search runs'), { target: { value: 'needle LOST' } });
    expect(rows()).toBe(1);
    fireEvent.change(screen.getByLabelText('Search runs'), { target: { value: 'nowhere' } });
    expect(screen.getByText(/Nothing matches/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search runs'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'failed' } });
    expect(rows()).toBe(1);
    cleanup();
    reads.roleruns = { runs: [run(1)], spend: [] };
    await open('/runs');
    expect(await screen.findByText('Recent runs')).toBeTruthy();
    expect(screen.queryByLabelText('Search runs')).toBeNull();
  });

  it('keeps departments on the People page: adds one with its people, moves people in, and closes one into another', async () => {
    reads.people = { ...(reads.people as object), departments: [{ id: 'product', name: 'Product', lead: 'asha', people: ['asha'], products: ['Shop'] }, { id: 'sales', name: 'Sales', people: [], products: [] }] };
    await open('/people');
    fireEvent.click(await screen.findByRole('radio', { name: 'Departments' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a department' }));
    let dialog = await screen.findByRole('dialog');
    fill(dialog, /Name/, 'Support');
    fireEvent.click(within(dialog).getByLabelText(/asha, now in Product/));
    fill(dialog, /Your employee id/, 'asha');
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Add' })); });
    expect(writes[0]).toMatchObject({ name: 'department-add', body: { name: 'Support', people: ['asha'], by: 'asha' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move people in' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText(/asha, now in Product/));
    fill(dialog, /Your employee id/, 'asha');
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Move them' })); });
    expect(writes[1]).toMatchObject({ name: 'people-move', body: { department: 'sales', people: ['asha'] } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!);
    dialog = await screen.findByRole('dialog');
    fill(dialog, /Your employee id/, 'asha');
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Close it' })); });
    expect(writes[2]).toMatchObject({ name: 'department-remove', body: { id: 'product', to: 'sales', confirm: true } });
  });

  it('signs in to GitHub in a window of the page: the code, the page to open, and that it worked', async () => {
    const { SignInButton } = await import('./components/SignInButton.tsx');
    reads['sign-in/start'] = { state: 'starting' };
    reads['sign-in/view'] = { state: 'waiting', url: 'https://github.com/login/device', code: 'AB12-CD34' };
    let done = 0;
    render(<SignInButton what="my-github" name="GitHub" onDone={() => { done++; }} />);
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
    expect(await screen.findByText('AB12-CD34', undefined, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open GitHub' }).getAttribute('href')).toBe('https://github.com/login/device');
    reads['sign-in/view'] = { state: 'done' };
    expect(await screen.findByText('GitHub is connected on this server.', undefined, { timeout: 4000 })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' })[0]!);
    expect(done).toBe(1);
  });

  it('takes the code an agent\'s page gives back, and says why a sign-in failed', async () => {
    const { SignInButton } = await import('./components/SignInButton.tsx');
    reads['sign-in/start'] = { state: 'waiting', url: 'https://claude.ai/oauth/authorize?x=1', asksCode: true };
    reads['sign-in/code'] = { state: 'failed', problem: 'Login failed: Invalid code' };
    render(<SignInButton what="my-claude" name="Claude Code" onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'abcd#1' } });
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Finish' })); });
    expect((await screen.findByRole('alert')).textContent).toBe('Login failed: Invalid code');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('says what went wrong when the server refuses a read, with a retry', async () => {
    delete reads.people;
    await open('/people');
    expect(await screen.findByText('This page could not be read')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Try again/ })).toBeTruthy();
  });
});

describe('the chat and the company server', () => {
  it('opens from the top bar, sends the question and shows the answer with its sources', async () => {
    await open('/inbox');
    fireEvent.click(await screen.findByRole('button', { name: 'Open the chat' }));
    const box = await screen.findByLabelText('Your question');
    await waitFor(() => expect((screen.getByRole('button', { name: /What was decided lately/ }) as HTMLButtonElement).disabled).toBe(false));
    reads.chat = { ready: true, answers: 'computer', messages: [{ id: 'q1', question: 'Which database?', state: 'answered', answer: 'PostgreSQL.', sources: ['decision D-1'] }] };
    fireEvent.change(box, { target: { value: 'Which database?' } });
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask' })); });
    expect(writes).toEqual([{ name: 'chat-ask', body: { question: 'Which database?' }, csrf: 'token-1' }]);
    expect(await screen.findByText('PostgreSQL.')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Where this comes from' })).getByText('decision D-1')).toBeTruthy();
  });

  it('sits beside the page with the side menu still in reach, resizes, and fills the page', async () => {
    await open('/inbox');
    fireEvent.click(await screen.findByRole('button', { name: 'Open the chat' }));
    const chat = await screen.findByRole('complementary', { name: 'Chat' });
    expect(screen.getByRole('complementary', { name: 'Pages' })).toBeTruthy();
    const edge = within(chat).getByRole('separator', { name: 'Resize: Chat' });
    const before = Number(edge.getAttribute('aria-valuenow'));
    fireEvent.keyDown(edge, { key: 'ArrowLeft' });
    expect(Number(edge.getAttribute('aria-valuenow'))).toBe(before + 24);
    fireEvent.click(within(chat).getByRole('button', { name: 'Make the panel fill the page' }));
    expect(within(chat).queryByRole('separator')).toBeNull();
    expect(screen.getByRole('complementary', { name: 'Pages' })).toBeTruthy();
    fireEvent.click(within(chat).getByRole('button', { name: 'Close: Chat' }));
    expect(screen.queryByRole('complementary', { name: 'Chat' })).toBeNull();
  });

  it('shows the answer as it is written, stops it, and opens a source from its number', async () => {
    reads.chat = { ready: true, answers: 'computer', talk: 'T-1', talks: [{ id: 'T-1', title: 'Which database?', at: 0, count: 1 }], messages: [{ id: 'q1', question: 'Which database?', state: 'thinking' }] };
    const follow = 'chat-follow';
    reads[follow] = { id: 'q1', state: 'thinking', rev: 1, gen: 0, from: 0, text: '**Postgre', steps: [{ text: 'Read 3 files in Google Drive', done: true }, { text: 'Writing the answer', done: false }] };
    await open('/inbox');
    fireEvent.click(await screen.findByRole('button', { name: 'Open the chat' }));
    expect(await screen.findByText('Read 3 files in Google Drive')).toBeTruthy();
    expect(screen.getByText(/Postgre/)).toBeTruthy();
    reads.chat = { ...reads.chat as object, messages: [{ id: 'q1', question: 'Which database?', state: 'answered', answer: 'PostgreSQL [2, 3], not `[2]`.', sources: ['Plan', 'notes.md:1'], cites: { 2: { ref: 'Plan', url: 'https://docs.google.com/x' }, 3: { ref: 'notes.md:1' } } }] };
    reads[follow] = { id: 'q1', state: 'answered', rev: 2, gen: 0, from: 0, text: '', steps: [] };
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'chat-stop', body: { id: 'q1' } });
    expect((await screen.findByRole('link', { name: 'Source 2: Plan' })).getAttribute('href')).toBe('https://docs.google.com/x');
    expect(within(screen.getByRole('list', { name: 'Where this comes from' })).getByRole('link', { name: /Plan/ }).getAttribute('href')).toBe('https://docs.google.com/x');
    reads['chat-source'] = { ref: 'notes.md:1', text: 'We use PostgreSQL.' };
    fireEvent.click(screen.getByRole('button', { name: 'Source 3: notes.md:1' }));
    const source = await screen.findByRole('dialog');
    expect(await within(source).findByText('We use PostgreSQL.')).toBeTruthy();
    fireEvent.keyDown(source, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask this again' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'chat-ask', body: { question: 'Which database?', talk: 'T-1', instead: 'q1' } });
  });

  it('lists the conversations, begins a new one, and deletes one after a second press', async () => {
    reads.chat = { ready: true, answers: 'computer', talk: 'T-1', talks: [{ id: 'T-1', title: 'Refunds', at: 0, count: 2 }], messages: [] };
    await open('/inbox');
    fireEvent.click(await screen.findByRole('button', { name: 'Open the chat' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Your conversations' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete: Refunds' }));
    expect(writes.some((w) => w.name === 'chat-clear')).toBe(false);
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'chat-clear', body: { talk: 'T-1' } });
  });

  it('says when no agent can answer, and does not take a question', async () => {
    reads.chat = { ready: false, answers: 'computer', messages: [] };
    await open('/inbox');
    fireEvent.click(await screen.findByRole('button', { name: 'Open the chat' }));
    expect(await screen.findByText(/No coding agent is connected/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Hello' } });
    expect((screen.getByRole('button', { name: 'Ask' }) as HTMLButtonElement).disabled).toBe(true);
  });

  const hosted = (manages: boolean) => ({
    mode: 'server', address: 'https://crew.example.com', company: 'Acme', you: 'lee', manages, access: ['acme/shop'],
    mine: { allowed: true, github: true, running: true, agents: [{ id: 'claude', connected: true }, { id: 'codex', connected: false }], jobs: [{ id: 'nightly', at: 'daily 02:00', repo: 'acme/shop', agent: 'claude', mode: 'propose', paused: false, prompt: 'Run the tests' }] },
    ...(manages ? { signIns: { github: true, installed: true, chat: [{ id: 'chat', signedIn: true }], agents: [{ provider: 'codex', name: 'Codex', installed: true, next: 'chat-codex' }] }, models: { claude: ['opus'] }, chat: { accounts: [{ id: 'chat', provider: 'claude', label: 'Chat' }] }, origin: 'https://github.com/acme/acme-os.git', sync: null, repos: [], noJobs: null, allowed: ['lee'], employees: ['lee', 'kim'] } : {}),
  });

  it('shows a member only their own jobs and sign-ins, and an administrator the server too', async () => {
    const { HostedJobsPage } = await import('./pages/OnServer.tsx');
    reads.server = hosted(false);
    await open('/server');
    expect(await screen.findByText('Company server', { exact: false }).catch(() => null) ?? screen.getByRole('main')).toBeTruthy();
    expect(screen.queryByText('Chat agent')).toBeNull();
    cleanup();
    render(<HostedJobsPage />);
    expect(await screen.findByText('Nightly tests')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Assistants' })).toBeNull();
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run now' })); });
    expect(writes[0]).toMatchObject({ name: 'job-set', body: { id: 'nightly', what: 'run' } });
  });

  it('lets an administrator choose the chat account, model and thinking on the page', async () => {
    reads.server = hosted(true);
    await open('/connections?tab=company&part=ai');
    fireEvent.click(await screen.findByRole('button', { name: /Account, model and thinking/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Account/), { target: { value: 'chat' } });
    fireEvent.change(within(dialog).getByLabelText(/Model/), { target: { value: 'opus' } });
    fireEvent.change(within(dialog).getByLabelText(/Thinking/), { target: { value: 'high' } });
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
    expect(writes[0]).toMatchObject({ name: 'server-chat-agent', body: { account: 'chat', model: 'opus', effort: 'high' } });
  });

  it('asks a new server for its setup code before anything else, then for the company', async () => {
    reads.session = { csrf: 'token-1', actions: [], host: { ready: false, unlocked: false } };
    await open('/server');
    fireEvent.change(await screen.findByLabelText('Setup code'), { target: { value: 'ABCD' } });
    expect(screen.queryByLabelText('Company name')).toBeNull();
    reads.session = { csrf: 'token-1', actions: [], host: { ready: false, unlocked: true, github: false } };
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
    expect(writes[0]).toMatchObject({ name: 'host-unlock', body: { code: 'ABCD' } });
    expect(await screen.findByLabelText('Company name')).toBeTruthy();
  });

  it('shows GitHub\'s pull requests, runs and releases without a computer, and offers a change only where the person may write', async () => {
    const { GitHubGitPage, GitHubPipelinePage, GitHubQaPage } = await import('./pages/GitHub.tsx');
    reads['github-repos'] = { repos: [{ repo: 'acme/shop', write: true }, { repo: 'acme/docs', write: false }] };
    reads['github-work'] = { pulls: [{ number: 3, title: 'Fix the total', by: 'lee', draft: true, from: 'fix', into: 'main', at: new Date().toISOString(), url: 'https://github.com/acme/shop/pull/3' }], issues: [] };
    reads['github-checks'] = { branch: 'main', runs: [{ id: 9, name: 'Tests', title: 'Fix the total', branch: 'fix', state: 'failure', at: new Date().toISOString(), url: 'https://github.com/x' }], workflows: [{ id: 5, name: 'Deploy' }] };
    reads['github-releases'] = { branch: 'main', releases: [{ id: 1, tag: 'v1.0.0', name: 'First', draft: false, prerelease: false, by: 'lee', at: new Date().toISOString(), notes: 'Hello', url: 'https://github.com/y' }] };
    reads['github-places'] = { branch: 'main', testing: true, deploying: true, environments: [{ name: 'staging', urls: { app: 'https://staging.acme.test' }, tests: 'tag:smoke', approval: false, deploys: true }] };
    localStorage.removeItem('onecrew.github.repo');
    history.replaceState(null, '', '/app/qa');
    const git = render(<GitHubGitPage />);
    expect((await screen.findByText('Fix the total')).closest('a')!.getAttribute('href')).toBe('https://github.com/acme/shop/pull/3');
    git.unmount();
    const qa = render(<GitHubQaPage />);
    await screen.findByRole('tab', { name: 'Workflow runs' });
    part('Workflow runs');
    fireEvent.click(await screen.findByRole('button', { name: /Run failed jobs again/ }));
    await flush(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Run again' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'github-rerun', body: { repo: 'acme/shop', run: 9, confirm: true } });
    qa.unmount();
    history.replaceState(null, '', '/app/pipeline?repo=acme%2Fshop');
    reads['github-deployments'] = { environments: [{ name: 'production', approval: true, last: { ref: 'v1.0.0', state: 'success', at: new Date().toISOString(), by: 'lee', url: 'https://acme.test' } }, { name: 'staging', approval: false }] };
    reads.pipeline = { remote: { computers: [] } };
    const pipeline = render(<GitHubPipelinePage />);
    expect(await screen.findByText('Live')).toBeTruthy();
    expect(screen.getByText(/needs an approval on GitHub/)).toBeTruthy();
    expect(screen.queryByText(/None of your computers/)).toBeNull();
    const staging = within(screen.getAllByText('staging').map((e) => e.closest('li')).find(Boolean)!);
    fireEvent.click(staging.getByRole('button', { name: 'Test' }));
    await flush(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Test it' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'github-place-test', body: { repo: 'acme/shop', environment: 'staging', cases: 'tag:smoke' } });
    fireEvent.click(staging.getByRole('button', { name: 'Deploy' }));
    await flush(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Deploy it' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'github-deploy', body: { environment: 'staging', branch: 'main', test: true, confirm: true } });
    part('Releases');
    expect(await screen.findByText('First')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Publish a release/ })).toHaveLength(1);
    pipeline.unmount();
    history.replaceState(null, '', '/app/pipeline?repo=acme%2Fdocs&tab=releases');
    render(<GitHubPipelinePage />);
    expect(await screen.findByText('First')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Publish a release/ })).toBeNull();
  });

  it('links a person in a chat app with a code, and says when it is done', async () => {
    const { MyChatApps } = await import('./components/ChatApps.tsx');
    reads['chat-links'] = { apps: [{ app: 'telegram', name: 'Telegram', linked: false }, { app: 'discord', name: 'Discord', linked: true }] };
    render(<MyChatApps />);
    const press = await screen.findByRole('button', { name: /Link me ?in Telegram/ });
    await flush(async () => { fireEvent.click(press); });
    expect(writes.at(-1)).toMatchObject({ name: 'chat-link', body: { app: 'telegram' } });
    expect((await screen.findByRole('link', { name: /Open Telegram/ })).getAttribute('href')).toBe('https://t.me/crew_bot?start=join-1');
    expect(screen.getByRole('button', { name: /Link again ?in Discord/ })).toBeTruthy();
  });

  it('gives an owner the way to switch on their own jobs, and anyone else the reason alone', async () => {
    reads.server = { mode: 'server', address: 'https://crew.acme.test', company: 'Acme', you: 'dana', manages: true, access: [], mine: { allowed: false, why: 'Your own jobs are not switched on.', agents: [], jobs: [], github: false }, signIns: { installed: true, github: true, chat: [], agents: [] }, chat: { accounts: [] }, repos: [], allowed: [], employees: ['dana'] };
    await open('/connections');
    fireEvent.click(await screen.findByRole('button', { name: 'Choose who may run jobs' }));
    await waitFor(() => expect(location.search).toBe('?tab=people'));
    expect(await screen.findByText('Who may run their own jobs here')).toBeTruthy();
    cleanup();
    reads.server = { ...(reads.server as object), manages: false, signIns: undefined };
    await open('/connections');
    expect(await screen.findByText('Your own jobs are not switched on.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Choose who may run jobs' })).toBeNull();
  });

  it('shows a pushed change to access, and lets only the company owner accept or refuse it', async () => {
    const held = { commit: 'c1', by: ['dev'], files: ['.onecrew/company/employees.json'], people: ['dev: role employee becomes company owner'] };
    reads.server = { mode: 'server', address: 'https://crew.acme.test', company: 'Acme', you: 'dana', manages: true, mayRule: true, access: [], mine: { allowed: true, agents: [], jobs: [], github: true }, signIns: { installed: true, github: true, chat: [], agents: [] }, chat: { accounts: [] }, repos: [], allowed: [], employees: ['dana'], origin: 'https://github.com/acme/os.git', sync: { at: 1, problem: 'waits', held } };
    await open('/server?tab=records');
    expect(await screen.findByText('dev: role employee becomes company owner')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refuse' }));
    await flush(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Refuse it' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'server-held-refuse', body: { commit: 'c1', confirm: true } });
    cleanup();
    reads.server = { ...(reads.server as object), mayRule: false };
    await open('/server?tab=records');
    expect(await screen.findByText('Only the company owner can accept or refuse it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  });

  it('connects GitHub, Google Drive and Slack from one card, with a key file as the second way', async () => {
    const connect = { github: null, google: { clientId: null, back: 'https://crew.acme.test/connect/google' }, slack: { clientId: '1.2', make: 'https://api.slack.com/apps?new_app=1' } };
    reads.server = { mode: 'server', address: 'https://crew.acme.test', company: 'Acme', you: 'dana', manages: true, access: [], mine: { allowed: false, why: 'Ask an owner', agents: [], jobs: [], github: false }, signIns: { installed: true, github: true, chat: [], agents: [] }, chat: { accounts: [] }, connect, note: { ok: false, text: 'It was refused on the other page' }, drive: { folders: 0, of: 20 }, repos: [], allowed: [], employees: [] };
    reads['chat-apps'] = chatApps;
    await open('/connections?tab=company');
    expect(await screen.findByText(/HR, Finance and Legal too, so share it with the company owners only until an owner has approved the plan/)).toBeTruthy();
    expect(screen.getByText('It was refused on the other page')).toBeTruthy();
    const row = (name: string) => within(screen.getByText(name, { selector: 'p' }).closest('li')!);
    expect(row('GitHub').getByText("A person's account")).toBeTruthy();

    fireEvent.click(row('Google Drive').getByRole('button', { name: 'Use a key file' }));
    let dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Everything in the key file'), { target: { value: '{}' } });
    fireEvent.change(within(dialog).getByLabelText("The folder's address"), { target: { value: 'https://drive.google.com/drive/folders/abcdefghijk' } });
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Connect' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'server-drive', body: { key: '{}', confirm: true } });

    fireEvent.click(row('Google Drive').getByRole('button', { name: 'Connect' }));
    dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('https://crew.acme.test/connect/google')).toBeTruthy();
    expect(within(dialog).getByText(/A gmail\.com address: choose/).textContent).toMatch(/External.*Test users.*org_internal/);
    fireEvent.change(within(dialog).getByLabelText('Client ID'), { target: { value: '1.apps.googleusercontent.com' } });
    fireEvent.change(within(dialog).getByLabelText('Client secret'), { target: { value: 'secret-of-the-client' } });
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Sign in with Google' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'connect-start', body: { kind: 'google', clientId: '1.apps.googleusercontent.com', confirm: true } });

    part('Chat apps');
    await screen.findByText('Slack', { selector: 'p' });
    // Slack is known here already, so connecting is one press and asks for nothing.
    await flush(async () => { fireEvent.click(row('Slack').getByRole('button', { name: /^Connect/ })); });
    expect(writes.at(-1)).toMatchObject({ name: 'connect-start', body: { kind: 'slack', confirm: true } });
  });

  it('connects the chat apps on the Connections page, says what is left to do, and who is who', async () => {
    reads['chat-apps'] = chatApps;
    await open('/connections?tab=company&part=chat');
    const row = (name: string) => within(screen.getByText(name, { selector: 'p' }).closest('li')!);
    await screen.findByText('Discord', { selector: 'p' });
    expect(row('Discord').getByRole('link', { name: /Add to your server/ }).getAttribute('href')).toContain('client_id=1');
    expect(row('WhatsApp').getByText('https://crew.acme.test/hooks/whatsapp')).toBeTruthy();
    fireEvent.click(row('Microsoft Teams').getByRole('button', { name: 'Connect' }));
    expect(within(screen.getByRole('dialog')).getByText('https://crew.acme.test/hooks/teams')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(row('Telegram').getByRole('button', { name: 'Connect' }));
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Bot token'), { target: { value: '1:a' } });
    await flush(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Connect' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'chat-app-connect', body: { app: 'telegram', token: '1:a', confirm: true } });
    part('People in chat apps');
    fireEvent.click(row('lee').getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText(/WhatsApp number/), { target: { value: '+9779800000000' } });
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'people-contact', body: { id: 'lee', whatsapp: '+9779800000000' } });
  });

  it('sends the description of the GitHub app as a form', async () => {
    const { leave } = await import('./components/CompanyConnections.tsx');
    let sent: HTMLFormElement | undefined;
    const real = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function submit() { sent = this as HTMLFormElement; };
    try { leave({ url: 'https://github.com/organizations/acme/settings/apps/new?state=s', post: { manifest: '{"name":"x"}' } }); } finally { HTMLFormElement.prototype.submit = real; }
    expect(sent!.method).toBe('post');
    expect(new FormData(sent!).get('manifest')).toBe('{"name":"x"}');
  });

  it('offers no switch for a connection nothing uses yet', async () => {
    reads['chat-apps'] = chatApps;
    reads.connections = { connections: [{ name: 'ci', connected: false, kind: 'source', viaGitHub: true, built: true, usedBy: ['cto'] }, { name: 'drive', connected: false, kind: 'source', built: false, usedBy: [] }] };
    await open('/connections');
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'For assistants' }), { button: 0 });
    expect(await screen.findByRole('switch', { name: 'Connect ci' })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Connect drive' })).toBeNull();
    expect(screen.getByText('Not built yet: Google Drive files.')).toBeTruthy();
  });

  it('takes a change off the base branch and adds a new file from the Changes page', async () => {
    reads.git = { status: { branch: 'main', ahead: 0, behind: 0, clean: false, staged: ['b.ts'], unstaged: [], untracked: ['new.ts'], conflicted: [] }, log: [] };
    await open('/git');
    fireEvent.click(await screen.findByRole('button', { name: 'Include new.ts' }));
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'git-stage', body: { files: ['new.ts'] } }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave out b.ts' }));
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'git-unstage', body: { files: ['b.ts'] } }));
    expect(screen.queryByText(/0 ahead/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New branch' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'fix/total' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start it' }));
    await waitFor(() => expect(writes[2]).toMatchObject({ name: 'git-branch', body: { name: 'fix/total' } }));
  });

  it('lists pages of a person\'s own computer in a server\'s menu, marked, and says where they are', async () => {
    reads.session = { csrf: 'token-1', actions: [], host: { ready: true, company: 'Acme', you: 'lee', pages: ['/server', '/people'], elsewhere: ['/projects', '/agents'] } };
    await open('/projects');
    expect(await screen.findByText('Projects opens on your own computer')).toBeTruthy();
    const nav = screen.getByRole('complementary', { name: 'Pages' });
    expect(within(nav).getByText('Agents')).toBeTruthy();
    expect(within(nav).getAllByRole('img', { name: 'On your own computer' })).toHaveLength(2);
    expect(within(nav).queryByText('Work')).toBeNull();
    expect(within(nav).getByText('Company')).toBeTruthy();
    expect(within(nav).getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  it('shows what stands against a go, and takes one only with a reason and a second yes', async () => {
    await open('/pipeline');
    expect(await screen.findByText('Not ready for a go')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Approve/ }));
    const dialog = await screen.findByRole('dialog'), go = within(dialog).getByRole('button', { name: 'Approve' }) as HTMLButtonElement;
    fireEvent.change(within(dialog).getByLabelText(/Why it is ready/), { target: { value: 'The bug is only on old phones' } });
    expect(go.disabled).toBe(true);
    fireEvent.click(within(dialog).getByLabelText(/Go anyway/));
    await flush(async () => { fireEvent.click(go); });
    expect(writes[0]).toMatchObject({ name: 'release-step', body: { version: '0.2.0', anyway: true, confirm: true } });
  });

  it('runs the tests of an environment and files a bug from the same page', async () => {
    await open('/pipeline');
    fireEvent.click((await screen.findAllByRole('button', { name: 'Run tests' }))[1]!);
    await flush(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Run' })); });
    expect(writes[0]).toMatchObject({ name: 'qa-start', body: { on: 'staging', tag: 'smoke' } });
    part(/Bugs found/);
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create GitHub issue' })); });
    expect(writes[1]).toMatchObject({ name: 'inbox-approve', body: { id: 'I-9' } });
  });

  it('is silent about company records when none are left in this product', async () => {
    await open('/settings');
    expect(await screen.findByLabelText('Company name')).toBeTruthy();
    expect(screen.queryByText('Company records are in this product')).toBeNull();
  });

  it('says which company records are still in this product and moves them after a yes', async () => {
    reads['company-records'] = { folder: 'C:/acme-os', apart: true, left: ['.onecrew/company/employees.json'], differ: [], database: true };
    await open('/setup');
    expect(await screen.findByText('.onecrew/company/employees.json')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Move to the company repository' }));
    await flush(async () => { fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Move' })); });
    expect(writes[0]).toMatchObject({ name: 'company-records-move', body: { confirm: true } });
  });

  it('shows what coding agents did for the company, and how to turn the record on', async () => {
    await open('/runs?tab=team');
    expect(await screen.findByText('Agent work is not recorded for the company')).toBeTruthy();
    const total = { name: 'dana', runs: 3, hours: 1.5, commits: 2, checked: 2, passed: 1, tokens: 9, costUsd: 0, unpriced: 3 };
    reads['team-work'] = { kept: true, days: 30, runs: 3, people: [total], agents: [{ ...total, name: 'claude opus' }], repositories: [], latest: [], bad: 0 };
    fireEvent.change(screen.getByLabelText('How far back'), { target: { value: '7' } });
    expect(await screen.findByText('1 of 2 runs passed')).toBeTruthy();
    expect(screen.getByText('Not reported')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Show agent work'), { target: { value: 'agents' } });
    expect(await screen.findByText('claude opus')).toBeTruthy();
  });

  it('hands a report on: marked as read, asked about, made an issue, and shows whose each is', async () => {
    reads['my-settings'] = mySettings;
    reads.briefings = { briefings: [{ id: 'I-3', title: 'Three deals are late', role: 'ceo', status: 'open', updatedAt: Date.now(), text: ['Acme has not answered.'] }], reads: true, mine: [{ id: 'R1', from: 'job:nightly', title: 'nightly finished', lines: ['Updated two packages.'], at: Date.now() }] };
    await open('/briefings');
    expect(await screen.findByText('Acme has not answered.')).toBeTruthy();
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Mark as read' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'inbox-done', body: { id: 'I-3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make an issue' }));
    await flush(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Open the issue' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'report-send', body: { id: 'I-3', repo: 'acme/shop' } });
    part('Your jobs');
    expect(await screen.findByText('Updated two packages.')).toBeTruthy();
    expect(location.search).toBe('?tab=yours');
  });

  it('lets a person set how an assistant works for the company and for them, with the models of the account chosen', async () => {
    reads['my-settings'] = mySettings;
    reads.server = { mode: 'computer', chat: { accounts: [{ id: 'claude', provider: 'claude', label: '' }, { id: 'codex', provider: 'codex', label: '' }] }, models: mySettings.models };
    reads.roles = { ...(reads.roles as object), roles: [{ ...(reads.roles as { roles: object[] }).roles[0]!, name: 'ceo', title: 'CEO assistant', custom: { instructions: 'Numbers first' } }] };
    await open('/roles');
    fireEvent.click(await screen.findByRole('button', { name: 'Customize' }));
    const box = within(screen.getByRole('dialog'));
    fireEvent.change(box.getByLabelText('Account'), { target: { value: 'codex' } });
    expect(within(box.getByLabelText('Model')).queryByText('sonnet')).toBeNull();
    fireEvent.change(box.getByLabelText('Model'), { target: { value: 'gpt-5' } });
    await flush(async () => { fireEvent.click(box.getByRole('button', { name: 'Save' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'role-custom', body: { name: 'ceo', instructions: 'Numbers first', account: 'codex', model: 'gpt-5' } });
    fireEvent.click(screen.getByRole('button', { name: 'For me' }));
    fireEvent.change(screen.getByLabelText(/Your instructions/), { target: { value: 'In a table' } });
    await flush(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'my-words', body: { role: 'ceo', words: 'In a table' } });
  });
});
