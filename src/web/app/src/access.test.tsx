// The Access and Documents pages as a company server shows them.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act as flush, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

let App: () => React.ReactNode, reads: Record<string, unknown>, writes: { name: string; body: Record<string, unknown> }[];
const accessData = (over: object = {}) => ({
  me: 'dana', owner: true, sees: true, decides: true, folders: ['', 'finance', 'policies'], apart: [], to: [{ value: 'everyone', label: 'Everyone' }, { value: 'person:lee', label: 'lee' }],
  mine: { id: 'dana', authority: 'company_owner', department: 'Leadership', teams: ['dev'], status: 'active', repos: [], documents: [{ path: 'finance', level: 'view', why: 'dana: given by dana on 2026-12-20' }], drive: [], jobs: false, runs: true },
  rules: [{ id: 'r1', path: 'finance', words: 'the Finance department', level: 'edit', by: 'dana', at: '2026-12-20T00:00:00Z', over: false, mayEnd: true }],
  people: ['dana', 'lee'], leaving: [], check: null, repo: 'acme/os', drive: true, staff: { apart: false, files: ['employees.json'], changes: 0 }, history: [], backups: { on: false, files: [] }, ...over,
});
const open = async (path: string) => { history.replaceState(null, '', '/app' + path); render(<App />); };
const ACTIONS = ['access-give', 'access-end', 'access-apart', 'access-check', 'document-save', 'document-move', 'drive-apply', 'staff-move', 'backup-start', 'backup-test', 'offboard-start', 'offboard-finish', 'repo-access-change'];

beforeAll(async () => {
  // Read once when the app loads, as the server's page has it.
  document.documentElement.dataset.host = '1';
  ({ App } = await import('./App.tsx'));
  await Promise.all([import('./pages/Access.tsx'), import('./pages/Documents.tsx')]);
}, 60_000);
beforeEach(() => {
  writes = [];
  reads = { session: { csrf: 't', actions: ACTIONS.map((name) => ({ name, confirm: true })), host: { ready: true, company: 'Acme', you: 'dana', authority: 'company_owner', pages: ['/inbox', '/access', '/documents'] } }, inbox: { items: [] } };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/action/')) { const name = url.slice(12); writes.push({ name, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> }); return new Response(JSON.stringify({ result: { said: `${name} done` } }), { status: 200 }); }
    const r = reads[url.replace(/^\/api\//, '').split('?')[0]!];
    return r === undefined ? new Response('no endpoint', { status: 404 }) : new Response(JSON.stringify(r), { status: 200 });
  }));
});

describe('access and documents on a company server', () => {
  it('shows who can open a repository, and closes what should not be open after saying what it does', async () => {
    reads.access = accessData();
    const fix = { kind: 'team', who: 'dev', from: 'write', to: 'none' };
    reads['repo-access'] = { repos: ['acme/os'], mayChange: true, teams: ['dev', 'design'], access: { repo: 'acme/os', private: true, company: true, everyone: 'read', teams: [{ team: 'dev', level: 'write', people: ['lee'] }], people: [], findings: [{ text: 'Team dev can change all company records.', fix, effect: 'They keep using OneCrew OS as before.' }] } };
    await open('/access?tab=github');
    fireEvent.click(await screen.findByRole('button', { name: 'Close it' }));
    const box = await screen.findByRole('dialog');
    expect(within(box).getByText('They keep using OneCrew OS as before.')).toBeTruthy();
    await flush(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Close it' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'repo-access-change', body: { repo: 'acme/os', ...fix, confirm: true } });
    cleanup();
    reads['repo-access'] = { ...(reads['repo-access'] as object), mayChange: false };
    await open('/access?tab=github');
    expect(await screen.findByText('Only the company owner changes this.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close it' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
  });

  it('shows each person what they can open and why, and the owner gives, ends and moves', async () => {
    reads.access = accessData({ owner: false, sees: false, decides: false, folders: [], to: [], people: undefined });
    await open('/access');
    expect(await screen.findByText(/given by dana on 2026-12-20/)).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Google Drive' })).toBeNull();
    cleanup();
    reads.access = accessData();
    await open('/access?tab=documents');
    const folder = async (name: string) => { const tree = await screen.findByRole('list', { name: 'Company documents' }); fireEvent.click(within(tree).getByRole('button', { name })); };
    await folder('policies');
    fireEvent.click(await screen.findByRole('button', { name: 'Give access' }));
    const box = await screen.findByRole('dialog');
    fireEvent.change(within(box).getByLabelText('Who'), { target: { value: 'person:lee' } });
    await flush(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Give access' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'access-give', body: { path: 'policies', to: 'person:lee', level: 'view', confirm: true } });
    await folder('finance');
    const end = await screen.findByRole('button', { name: /End\s*the Finance department on finance/i });
    fireEvent.click(end);
    await flush(async () => { fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'End it' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'access-end', body: { id: 'r1', confirm: true } });
    reads['document-move'] = { from: 'policies', to: 'rules', files: [{ from: 'policies/a.md', to: 'rules/a.md' }], links: ['README.md'], settings: [], clash: [], hash: 'h1' };
    await folder('policies');
    fireEvent.click(await screen.findByRole('button', { name: 'Move or rename' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'rules' } });
    expect(screen.queryByRole('button', { name: 'Approve and move' })).toBeNull();
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show what moves' })); });
    expect(await screen.findByText(/1 file move, 1 document has its links put right|1 file/)).toBeTruthy();
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Approve and move' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'document-move', body: { from: 'policies', to: 'rules', hash: 'h1', confirm: true } });
  });

  it('shows every Drive change before it is made, and sends the plan that was looked at', async () => {
    reads.access = accessData();
    const plan = { steps: [{ do: 'make', words: 'Make OneCrew OS' }, { do: 'end', words: 'Stop sharing Finance with everyone at acme.test' }], wide: ['everyone at acme.test'], others: [{ id: 'f1', name: 'HR', suggest: 'hr' }], notes: [], places: [{ key: 'hr', name: 'OneCrew OS / Restricted / People (HR)' }], hash: 'p1' };
    reads['access-drive'] = { connected: true, plan, undo: false };
    await open('/access?tab=drive');
    expect(await screen.findByText('Stop sharing Finance with everyone at acme.test')).toBeTruthy();
    expect(writes.some((w) => w.name === 'drive-apply')).toBe(false);
    await flush(async () => { fireEvent.change(screen.getByLabelText('Place for HR'), { target: { value: 'hr' } }); });
    await flush(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Approve 2 changes' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'drive-apply', body: { hash: 'p1', places: { f1: 'hr' }, close: true, confirm: true } });
  });

  it('keeps the recovery key on the page until it is read, and says when backups are off or untested', async () => {
    reads.access = accessData();
    await open('/access?tab=staff');
    expect(await screen.findByText(/everyone who can open it reads them/)).toBeTruthy();
    expect(screen.getByText(/so are the records only it has/)).toBeTruthy();
    cleanup();
    reads.access = accessData({ staff: { apart: true, files: [], changes: 3 }, backups: { on: true, files: [{ file: 'onecrew-x.ocbackup', at: '2026-12-27T01-00-00Z' }] } });
    await open('/access?tab=staff');
    expect(await screen.findByText(/Not tested yet/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Move them|Take them out/ })).toBeNull();
  });

  it('opens a document, and lets only someone who may edit it change it', async () => {
    reads.documents = { changes: true, documents: [{ path: 'policies/leave.md', bytes: 10, level: 'edit' }, { path: 'finance/budget.md', bytes: 10, level: 'view' }] };
    await open('/documents');
    expect((await screen.findByRole('link', { name: /^leave\.md/ })).getAttribute('href')).toBe('/app/documents?path=policies%2Fleave.md');
    cleanup();
    reads.document = { path: 'policies/leave.md', bytes: 10, level: 'edit', text: '# Leave', whole: true, hash: 'd1' };
    await open('/documents?path=policies%2Fleave.md');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Text of policies/leave.md'), { target: { value: '# Leave\nMore' } });
    await flush(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(writes.at(-1)).toMatchObject({ name: 'document-save', body: { path: 'policies/leave.md', text: '# Leave\nMore', hash: 'd1' } });
    cleanup();
    reads.document = { ...(reads.document as object), level: 'view' };
    await open('/documents?path=policies%2Fleave.md');
    expect(await screen.findByRole('button', { name: 'Download' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});
