// The web app against a stand-in server: what each page shows, and that answers reach the server as the right action.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act as flush, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App, ROUTES } from './App.tsx';
import { PAGES } from './pages.ts';

type Reply = unknown | ((body: Record<string, unknown>) => unknown);
let reads: Record<string, Reply>;
let writes: { name: string; body: Record<string, unknown>; csrf: string | null }[];

const finding = (id: string, severity: string, title: string, kind = 'notify') => ({ id, title, severity, kind, role: 'project-manager', status: 'open', updatedAt: Date.now(), wouldWrite: kind === 'review' ? ['Opens an issue: ' + title] : [], finding: { evidence: [{ source: 'repository', ref: 'checkout' }] } });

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

beforeEach(() => {
  writes = [];
  reads = {
    session: { csrf: 'token-1', actions: [] },
    inbox: { items: [finding('a', 'low', 'Images are large on a phone'), finding('b', 'high', 'The checkout test fails', 'review')] },
    roles: { roles: [{ name: 'ceo', title: 'CEO', state: 'on', runner: 'claude', cadence: 'every morning', events: [], origin: 'built in', description: 'Sums up the company.', needs: [] }, { name: 'cto', title: 'CTO', state: 'needs', runner: 'claude', cadence: 'weekly', events: ['push'], origin: 'built in', description: 'Reads the code.', needs: ['needs GitHub connected'] }], refused: [], limits: { limits: { title: 120 }, changed: [] } },
    people: { signInRequired: false, choices: { departments: ['Product'], authorities: ['company_owner', 'employee'], needsDecision: true, hiring: [{ id: 'D-7', title: 'Hire Lee' }], org: 'acme', teams: ['web', 'api'] }, people: [{ id: 'asha', login: 'asha-k', position: 'Engineer', department: 'Product', authority: 'member', status: 'active', teams: ['web'], access: { 'acme/shop': 'write' }, heldBelow: [], onboarding: { done: false, since: new Date().toISOString() } }] },
    decisions: { actions: ['hiring', 'budget', 'other'], decisions: [{ id: 'D-1', title: 'Use PostgreSQL for records', action: 'storage-plan', state: 'proposed', proposedBy: 'ceo', proposerKind: 'agent', proposedAt: new Date().toISOString(), sources: [], approvers: ['owner'] }], signInRequired: true },
    briefings: { briefings: [{ title: 'Monday summary', role: 'ceo', status: 'open', updatedAt: Date.now(), text: ['Two releases went out.'] }] },
    roleruns: { runs: [{ role: 'ceo', outcome: 'ok', trigger: 'schedule', at: new Date().toISOString(), findings: 2, spent: 0.42 }], spend: [{ role: 'ceo', spent: 0.42, budget: 5, runs: 1, ok: 1, failed: 0, refused: 0 }] },
    connections: { connections: [{ name: 'github', connected: true, kind: 'source', viaGitHub: true, usedBy: ['cto'] }] },
    'social-accounts': { accounts: [{ id: 'linkedin:acme', label: 'Acme', state: 'signed in until 2027-02-01 09:00', ended: false, plans: 2 }], platforms: [{ platform: 'linkedin', ready: true }, { platform: 'x', ready: false, missing: 'no x app is set' }], asksWho: true },
    'social-posts': { now: Date.now(), paused: false, asksWho: true, approvers: ['company_owner'], plans: [{ id: 'S-1', topic: 'The new export', accounts: ['x:acme'], at: 'weekly mon 09:00', paused: false, late: 'reslot', ahead: [Date.now() + 7 * 86_400_000] }], posts: [socialPost] },
    'social-post': { asksWho: true, approvers: ['company_owner'], post: socialPost },
    qa: {
      projects: ['web'], wrong: [], jobs: [],
      cases: [{ id: 'coupon', name: 'A coupon lowers the total', target: 'web', tags: ['smoke'], steps: ['Sign in'], expect: ['$15'], checks: [], script: true, last: { run: 'Q-0', state: 'passed' } }, { id: 'pay', name: 'Paying works', target: 'android', source: 'issue 12', tags: [], steps: ['Pay'], expect: ['Paid'], checks: [] }],
      runs: [{ id: 'Q-1', what: 'tag:smoke', startedAt: Date.now(), state: 'running', trigger: 'by hand', summary: '0 passed, 0 failed', cases: [{ id: 'coupon', state: 'running' }] }],
      drafts: [{ id: 'D-1', from: 'docs/a.md', at: Date.now(), notes: [], cases: [{ id: 'a', name: 'First', target: 'web', tags: [], steps: ['x'], expect: ['y'], checks: [] }, { id: 'b', name: 'Second', target: 'web', tags: [], steps: ['x'], expect: ['y'], checks: [] }] }],
      findings: [{ id: 'F-1', case: 'pay', title: 'Paying works: step 1 does not work', detail: 'No button', severity: 'high', seen: 2, lastSeen: Date.now(), item: 'I-9', needsApproval: true, wouldWrite: ['would file in acme/shop: Paying works', '', '### Summary'] }],
    },
    'qa-devices': { devices: [{ id: 'android:1', name: 'Pixel 9', platform: 'android', state: 'online', selectable: true }], selected: null, missing: [] },
    'qa-run': qaRun('running'),
    status: { projects: [{ name: 'web', dir: 'apps/web' }, { name: 'api', dir: 'apps/api' }], entries: [{ name: 'web', state: 'running', startedAt: new Date().toISOString() }] },
    work: { items: [{ id: 'W-1', title: 'Fix the coupon total', status: 'open', priority: 1, dependsOn: [] }], next: { item: { id: 'W-1', title: 'Fix the coupon total' } } },
    sessions: { sessions: [{ id: 's1', title: 'Fix the total', provider: 'claude', account: 'work', state: 'done', project: '.', resume: 'continue s1', context: {}, agents: [], changed: { files: [], more: 0 } }] },
    'agent-accounts': { accounts: [{ id: 'work', name: 'Claude work', signedOut: false }], chosen: 'work' },
    'session-log': { id: 's1', title: 'Fix the total', provider: 'claude', account: 'work', running: false, asks: null, lines: ['you> Fix the total', 'The total is fixed.'] }, approvals: { approvals: [] }, rules: { rules: [] },
    git: { status: { branch: 'main', upstream: 'origin/main', ahead: 1, behind: 0, clean: false, staged: [], unstaged: ['src/a.ts'], untracked: [], conflicted: [] }, log: [{ hash: 'abc1234', date: '2026-12-18', author: 'Asha', subject: 'Start the shop' }] },
    github: { error: 'gh is not signed in' },
    quality: { installed: true, verification: { state: 'PASSED', latest: { counts: { pass: 7, fail: 0, skip: 3, blocked: 0, total: 10 }, tier: 'fast', at: new Date().toISOString(), checks: [], failedOutput: [] } }, standards: { installed: false, rows: [] } },
    governance: { installed: false, problems: [], rules: [], files: [] },
    releases: { repository: true, suggestion: { version: '0.2.0', commits: ['feat: coupons'], why: 'a feature was added', notes: [] }, scheme: { inUse: 'semver', recommended: { scheme: 'semver', why: 'it is in use' } }, guide: 'Major.minor.patch', open: [] },
    models: { rows: [{ key: 'plan', what: 'plans the work', source: 'yours', why: 'your list', routes: [{ route: 'claude:heavy', provider: 'claude', model: 'opus', effort: null, account: null, cost: 'high' }] }, { key: 'docs', what: 'writes documents', source: 'automatic', why: 'light work', routes: [] }], kinds: ['plan', 'docs'], keys: [], tiers: ['light', 'heavy'], providers: ['claude', 'codex'], presets: [{ name: 'saver', what: 'lighter models' }], mode: 'ask', askSmallModel: false, freeModels: { filter: 'eu-us', shipped: [], yours: [] }, phases: [{ phase: 'implement', what: 'building' }] },
    'models-explain': { steps: [{ step: 'Plan it', kind: { kind: 'plan', why: 'it asks for a plan', source: 'rules' }, route: { provider: 'codex', account: 'work', model: 'gpt', effort: null, cost: 'high', why: 'codex:heavy, on your list for plan' }, passed: [{ route: 'claude:heavy', why: 'account claude is at the limit' }] }] },
    setup: { status: 'idle', lines: [] },
    server: { mode: 'computer', connection: { address: 'https://crew.example.com', signedIn: true }, chat: { accounts: [{ id: 'work', provider: 'claude', label: 'Claude work' }] } },
    chat: { ready: true, answers: 'computer', messages: [] },
    pipeline: {
      repository: true, workspace: 'shop', cases: 4, tags: ['smoke'], here: { urls: { web: 'http://localhost:3000' }, last: { id: 'Q-1', what: 'all', state: 'done', at: Date.now(), summary: '4 passed, 0 failed', good: true } }, github: 'acme/shop',
      places: [{ name: 'staging', approval: false, urls: { web: 'https://staging.acme.dev' }, deploy: 'npm run deploy:staging', tests: 'tag:smoke', state: { what: 'smoked', at: new Date().toISOString() } }, { name: 'production', approval: true, urls: {}, deploy: 'npm run deploy' }],
      release: { version: '0.2.0', kind: 'release', branch: null, standing: { candidate: 'abc', tested: true, approved: false, published: false }, next: { command: 'onecrew release approve "<why>"', why: 'your go or no-go' }, asks: { name: 'approve', words: 'required', mayFail: false }, issues: [7], verdict: { go: false, reasons: [{ what: 'No serious bug is open', ok: false, detail: 'Paying fails' }] }, events: [{ at: new Date().toISOString(), what: 'smoked', env: 'staging' }] },
      bugs: [{ id: 'F-1', title: 'Paying fails', severity: 'high', seen: 1, item: 'I-9' }], setup: { check: 'npm test', tests: 'all', automate: { board: false, github: true }, board: 'acme/3', ci: 'not needed', workflow: 'x.yml' },
    },
    settings: { settings: { autoStart: true }, keys: ['autoStart', 'defaultProjects', 'reloadKeys.<project>'] },
  };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/action/')) {
      const name = url.slice('/api/action/'.length);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      writes.push({ name, body, csrf: new Headers(init?.headers).get('x-onecrew-csrf') });
      return new Response(JSON.stringify({ result: { said: `${name} done` } }), { status: 200 });
    }
    const name = url.replace(/^\/api\//, '').split('?')[0]!;
    const r = reads[name];
    if (r === undefined) return new Response('no endpoint', { status: 404 });
    return new Response(JSON.stringify(typeof r === 'function' ? (r as (b: Record<string, unknown>) => unknown)({}) : r), { status: 200 });
  }));
});

const open = async (path: string) => { history.replaceState(null, '', '/app' + path); render(<App />); };

describe('the web app', () => {
  it('has a page for every entry in the sidebar', () => {
    for (const p of PAGES) expect(ROUTES[p.path], p.path).toBeTypeOf('function');
  });

  it('shows the sidebar grouped by area, the Inbox count and the page title', async () => {
    await open('/inbox');
    const nav = await screen.findByRole('complementary', { name: 'Pages' });
    for (const g of ['Home', 'Company', 'Work', 'Engineering', 'System']) expect(within(nav).getByText(g)).toBeTruthy();
    await waitFor(() => expect(within(nav).getByLabelText('2 waiting')).toBeTruthy());
    expect(await screen.findByRole('heading', { level: 1, name: 'Inbox' })).toBeTruthy();
  });

  it('lists the most urgent item first and opens it beside the list', async () => {
    await open('/inbox');
    const items = await screen.findByRole('list', { name: 'Items' });
    const rows = within(items).getAllByRole('button');
    expect(rows[0]!.textContent).toContain('The checkout test fails');
    expect(screen.getByRole('heading', { level: 2, name: 'The checkout test fails' })).toBeTruthy();
    fireEvent.click(rows[1]!);
    expect(screen.getByRole('heading', { level: 2, name: 'Images are large on a phone' })).toBeTruthy();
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

  it('rejects only with a reason, and sends it with the session token', async () => {
    await open('/inbox');
    fireEvent.click(await screen.findByRole('button', { name: /Reject/ }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Reject' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Why reject it'), { target: { value: 'It is a known flake' } });
    await flush(async () => { fireEvent.click(confirm); });
    await waitFor(() => expect(writes).toEqual([{ name: 'inbox-reject', body: { id: 'b', reason: 'It is a known flake' }, csrf: 'token-1' }]));
  });

  it('asks before approving a review item, and approving sends confirm', async () => {
    await open('/inbox');
    fireEvent.click(await screen.findByRole('button', { name: /Approve and write/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Opens an issue: The checkout test fails')).toBeTruthy();
    expect(writes).toEqual([]);
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Approve and write' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'inbox-approve', body: { id: 'b', confirm: true } }));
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
    await open('/connections');
    const list = await screen.findByRole('list', { name: 'Social accounts' });
    expect(within(list).getByText('signed in until 2027-02-01 09:00')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Connect an account' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Platform'), { target: { value: 'x' } });
    expect(within(dialog).getByText('no x app is set')).toBeTruthy();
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
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Plans' }), { button: 0 });
    await flush(async () => { fireEvent.click(await within(await screen.findByRole('list', { name: 'Plans' })).findByRole('button', { name: 'Pause' })); });
    await waitFor(() => expect(writes[1]).toMatchObject({ name: 'social-plan-pause', body: { id: 'S-1', on: true } }));
  });

  it('shows the same preview for a post in the Inbox', async () => {
    reads.inbox = { items: [{ ...finding('p', 'medium', 'Post for approval: The new export', 'review'), post: 'P-1' }] };
    await open('/inbox');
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

  it('starts and schedules chosen cases, picks the phone, and answers findings and drafts', async () => {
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

    await open('/qa?view=findings');
    fireEvent.click(await screen.findByRole('button', { name: 'File issue' }));
    expect(writes.length).toBe(3);
    await flush(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'File issue' })); });
    await waitFor(() => expect(writes[3]).toMatchObject({ name: 'inbox-approve', body: { id: 'I-9', confirm: true } }));

    await open('/qa?view=drafts');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Keep First' }));
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Accept 1' })); });
    await waitFor(() => expect(writes[4]).toMatchObject({ name: 'qa-accept', body: { id: 'D-1', cases: ['b'] } }));
  });

  it('explains which model a request would use and what was passed over', async () => {
    await open('/models');
    fireEvent.change(await screen.findByLabelText('A request, or a work item such as W-12'), { target: { value: 'Plan it' } });
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Explain' })); });
    const list = await screen.findByRole('list', { name: 'What would run' });
    expect(within(list).getByText('Codex gpt')).toBeTruthy();
    expect(within(list).getByText('Passed over claude:heavy: account claude is at the limit')).toBeTruthy();
  });

  it('turns a role on or off with its switch, and shows why a role cannot run', async () => {
    await open('/roles');
    expect(await screen.findByText('Needs a connection')).toBeTruthy();
    expect(screen.getByText('It needs GitHub connected.')).toBeTruthy();
    await flush(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Turn off CEO' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'role', body: { name: 'ceo', on: false } }));
  });

  it('stops a project only after asking', async () => {
    await open('/projects');
    fireEvent.click(await screen.findByRole('button', { name: /Stop/ }));
    const dialog = await screen.findByRole('dialog');
    expect(writes).toEqual([]);
    await flush(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Stop' })); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'stop', body: { names: ['web'], confirm: true } }));
  });

  it('saves a setting only once it changed', async () => {
    await open('/settings');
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

  it('shows the question setup is asking, with its choices, and sends the answer to it', async () => {
    reads.setup = { status: 'waiting', lines: ['Step 1 of 3: Your coding agent'], question: { seq: 4, key: 'scope', text: 'Type a number from 1 to 2 (Enter = 1)', kind: 'choice', options: [{ value: '1', label: 'Just this repository' }, { value: '2', label: 'A whole company' }], fallback: '1' } };
    await open('/setup');
    expect(await screen.findByText('Step 1 of 3: Your coding agent')).toBeTruthy();
    const second = await screen.findByRole('button', { name: /2\) A whole company/ });
    await flush(async () => { fireEvent.click(second); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'setup-answer', body: { answer: '2', seq: 4 } }));
  });

  const fill = (dialog: HTMLElement, label: RegExp, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });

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

  it('takes the next release step in the page, with the reason it needs', async () => {
    reads.releases = { ...(reads.releases as object), open: [{ version: '0.2.0', kind: 'release', active: true, standing: { tested: true, approved: false, published: false }, next: { command: 'onecrew release test', why: 'test the candidate' }, asks: { name: 'test', words: 'required', mayFail: false } }] };
    await open('/releases');
    fireEvent.click(await screen.findByRole('button', { name: /^Test/ }));
    const dialog = await screen.findByRole('dialog');
    fill(dialog, /What you/, 'every page was opened');
    await flush(async () => { fireEvent.click(within(dialog).getAllByRole('button').find((b) => /test/i.test(b.textContent ?? ''))!); });
    await waitFor(() => expect(writes[0]).toMatchObject({ name: 'release-step', body: { version: '0.2.0', words: 'every page was opened', confirm: true } }));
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
    ...(manages ? { signIns: { github: true, installed: true, chat: [{ id: 'chat', signedIn: true }] }, chat: { accounts: [{ id: 'chat', provider: 'claude', label: 'Chat' }] }, origin: 'https://github.com/acme/acme-os.git', sync: null, repos: [], noJobs: null, allowed: ['lee'], employees: ['lee', 'kim'] } : {}),
  });

  it('shows a member only their own jobs and sign-ins, and an administrator the server too', async () => {
    reads.server = hosted(false);
    await open('/server');
    expect(await screen.findByText('nightly')).toBeTruthy();
    expect(screen.queryByText('Chat agent')).toBeNull();
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run now' })); });
    expect(writes[0]).toMatchObject({ name: 'job-change', body: { id: 'nightly', what: 'run' } });
  });

  it('lets an administrator choose the chat account, model and thinking on the page', async () => {
    reads.server = hosted(true);
    await open('/server');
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

  it('keeps pages of a person\'s own computer out of a server\'s menu, and says where they are', async () => {
    reads.session = { csrf: 'token-1', actions: [], host: { ready: true, company: 'Acme', you: 'lee', pages: ['/server', '/people'] } };
    await open('/git');
    expect(await screen.findByText('This page is on your own computer')).toBeTruthy();
    const nav = screen.getByRole('complementary', { name: 'Pages' });
    expect(within(nav).queryByText('Coding agents')).toBeNull();
    expect(within(nav).getByText('People')).toBeTruthy();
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
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'File on GitHub' })); });
    expect(writes[1]).toMatchObject({ name: 'inbox-approve', body: { id: 'I-9' } });
  });
});
