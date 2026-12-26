/**
 * The Git and Work map pages' data and actions. Each is one call into the repository API (`repoApi`), the service the
 * `git` and `work` commands call, so a change made on a page is the change the terminal makes. Options the terminal
 * keeps for itself (amend, skipping checks, committing or pushing to the base branch, a forced push) are not offered.
 */
import { cutDiff, folderFileDiff } from '../core/agentpane/board.ts';
import { showWhole } from '../core/git/git.ts';
import { callRepo } from '../core/repo/api.ts';
import type { WebAction } from './server.ts';

/**
 * Who the web is in the work map. The web serves one trusted team (web app plan, 2026-12-13), so an item claimed on a
 * page is held by the web, as one held in a terminal is held by that terminal's session.
 */
export const WEB_ACTOR = { session: 'web', agent: 'web' } as const;

type Call = (method: string, params?: object) => Promise<unknown>;

/**
 * GitHub's part of the Git page: the open pull requests with their checks and review, the issues assigned to
 * the person, and what changed since they last looked, read without marking it seen. A part GitHub did not answer is
 * null with the reason, so the page shows the rest.
 */
async function github(call: Call): Promise<Record<string, unknown>> {
  const read = async (method: string, params: object): Promise<unknown> => {
    try { return await call(method, params); } catch (err) { return { error: (err as Error).message.split('\n')[0] }; }
  };
  const pulls = await read('pr.list', { state: 'open' });
  if (!Array.isArray(pulls)) return { pulls: null, issues: null, updates: null, error: (pulls as { error?: string }).error ?? 'GitHub did not answer' };
  const [issues, news] = await Promise.all([read('issue.list', { state: 'open', who: 'assigned' }), read('pr.updates', { peek: true })]);
  const n = news as { updates?: unknown; first?: unknown };
  return {
    pulls,
    issues: Array.isArray(issues) ? issues : null,
    updates: Array.isArray(n?.updates) ? n.updates : null,
    first: n?.first === true,
  };
}

export function repoPagesApi(root: string, call: Call = (method, params = {}) => callRepo(root, method, params)): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const ref = (v: unknown): string => { const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.replace(/^#/, '') : ''; if (!/^\d+$/.test(s)) throw new Error('a number is required'); return s; };
  const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} is required`); return v; };
  const who = WEB_ACTOR;
  const files = (v: unknown): string[] => { const l = Array.isArray(v) ? v.filter((f): f is string => typeof f === 'string' && f.trim() !== '') : []; if (!l.length) throw new Error('choose a file'); return l; };
  // The base branch takes no commit or push from a page, so what is said names the page's own way out, not a terminal option.
  const offBase = async (run: () => Promise<unknown>): Promise<unknown> => {
    try { return await run(); } catch (e) {
      const base = /the base branch (\S+?)[,:] /.exec((e as Error).message)?.[1];
      throw base ? new Error(`${base} takes changes only through a pull request. Press New branch first: your changes come along.`) : e;
    }
  };
  return {
    endpoints: {
      // With `file`, what changed in one uncommitted file; with `commit`, one commit whole; else where the branch stands.
      git: async (q) => (q.get('file') ? folderFileDiff(root, q.get('file')!) : q.get('commit') ? cutDiff(showWhole(root, q.get('commit')!)) : { status: await call('git.status'), log: await call('git.log', { n: 30 }) }),
      work: async () => ({ items: await call('work.list'), next: await call('work.next', { who }) }),
      github: () => github(call),
    },
    actions: {
      'git-commit': { run: (b) => offBase(async () => { const r = await call('git.commit', { message: text(b.message, 'a message'), all: b.all === true }) as { head?: string; branch?: string } | undefined; return { ...r, said: `Committed${r?.head ? ` ${r.head.slice(0, 7)}` : ''}${r?.branch ? ` on ${r.branch}` : ''}. Push sends it to GitHub.` }; }) },
      'git-stage': { run: async (b) => { const f = files(b.files); await call('git.stage', { files: f }); return { said: `${f.join(', ')} will be in the next commit` }; } },
      'git-unstage': { run: async (b) => { const f = files(b.files); await call('git.unstage', { files: f }); return { said: `${f.join(', ')} is left out of the next commit; your edits are kept` }; } },
      'git-branch': { run: async (b) => ({ said: `You are on ${String(await call('git.branchCreate', { name: text(b.name, 'a name').trim() }))}` }) },
      'git-pull': { run: async () => { if (!(await call('git.status') as { upstream?: string }).upstream) throw new Error('This branch is not on GitHub yet, so there is nothing to pull. Press Push first.'); const said = String(await call('git.pull') ?? ''); return { said: !said || /up to date/i.test(said) ? 'Nothing new to take in' : 'The newest changes are in' }; } },
      // The terminal asks before a push; the page sends that answer as confirm.
      'git-push': { confirm: true, run: () => offBase(async () => { const r = await call('git.push') as { branch?: string } | undefined; return { ...r, said: r?.branch ? `${r.branch} is on GitHub` : 'Pushed' }; }) },
      // GitHub writes speak as the person, through their gh login, so each one is confirmed on the page, as the
      // terminal asks before it sends.
      'pr-updates-seen': { run: () => call('pr.updates', { peek: false }) },
      'pr-comment': { confirm: true, run: (b) => call('pr.comment', { ref: ref(b.number), text: text(b.text, 'a comment'), yes: true }) },
      'pr-review': {
        confirm: true,
        run: (b) => {
          const verdict = b.verdict === 'approve' || b.verdict === 'changes' || b.verdict === 'comment' ? b.verdict : null;
          if (!verdict) throw new Error('verdict is approve, changes or comment');
          return call('pr.review', { ref: ref(b.number), verdict, text: typeof b.text === 'string' ? b.text : '', yes: true });
        },
      },
      'issue-comment': { confirm: true, run: (b) => call('issue.comment', { ref: ref(b.number), text: text(b.text, 'a comment'), yes: true }) },
      'issue-close': {
        confirm: true,
        run: (b) => call('issue.state', { ref: ref(b.number), to: b.reason === 'not planned' ? 'not planned' : 'completed', yes: true }),
      },
      'work-add': {
        run: async (b) => {
          const priority = b.priority === undefined || b.priority === '' ? undefined : Number(b.priority);
          if (priority !== undefined && (!Number.isInteger(priority) || priority < 0 || priority > 3)) throw new Error('priority is 0 to 3');
          const labels = typeof b.labels === 'string' ? b.labels.split(',').map((l) => l.trim()).filter(Boolean) : [];
          const it = await call('work.add', { who, title: text(b.title, 'a title').trim(), ...(priority !== undefined ? { priority } : {}), ...(labels.length ? { labels } : {}), ...(typeof b.due === 'string' && b.due.trim() ? { due: b.due.trim() } : {}) }) as { id: string };
          return { said: `${it.id} is in the work map`, id: it.id };
        },
      },
      'work-claim': {
        run: (b) => {
          // Taking over another session's item is explicit in the terminal (--take), so the page must confirm it.
          if (b.take === true && b.confirm !== true) throw new Error('taking over an item another session holds needs confirm');
          return call('work.start', { who, id: text(b.id, 'id'), take: b.take === true });
        },
      },
      'work-note': { run: (b) => call('work.note', { who, id: text(b.id, 'id'), text: text(b.text, 'a note') }) },
      'work-done': { run: (b) => call('work.done', { who, id: text(b.id, 'id'), ...(typeof b.force === 'string' && b.force.trim() ? { force: b.force } : {}) }) },
    },
  };
}
