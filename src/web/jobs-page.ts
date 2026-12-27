/**
 * Scheduled jobs on the web: what is planned, how each last ended, and adding, starting, pausing and removing one. Every
 * change is the `onecrew schedule` command itself, given as words and never as a command line.
 */
import { spawn } from 'node:child_process';
import { onecrewEntry } from '../core/entry.ts';
import { repoRoot } from '../core/repo/api.ts';
import { scheduleCommand } from '../core/schedule/cli.ts';
import { ticking } from '../core/schedule/install.ts';
import { jobUsage } from '../core/schedule/usage.ts';
import { overview } from '../core/schedule/overview.ts';
import { history, lastRuns } from '../core/schedule/run.ts';
import { argsOf, editArgs, whoHere } from '../core/schedule/book.ts';
import { changes } from '../core/schedule/change.ts';
import { readSchedule } from '../core/schedule/file.ts';
import { choices } from '../core/results/places.ts';
import { jobBookApi } from './job-book.ts';
import { LedgerStore } from '../core/ledger/store.ts';
import { CHECKS } from '../core/schedule/schedule.ts';
import { AgentOpsStore } from '../core/agentops/store.ts';
import { placesOf, setPlaces } from '../core/company/preferences.ts';
import { dataHome } from '../core/paths.ts';
import { join } from 'node:path';
import { modelsOf } from './mine-page.ts';
import type { WebAction } from './server.ts';

const MODES: Record<string, string> = { report: 'Report only', propose: 'Open a draft pull request', branch: 'Push a branch' };

export function jobsPageApi(o: { root: string; home?: string; /** Replaced in tests. */ start?: (args: string[], cwd: string) => void }): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const { root, home } = o;
  const start = o.start ?? ((args, cwd) => { spawn(process.execPath, [onecrewEntry(), ...args], { cwd, detached: true, windowsHide: true, stdio: 'ignore' }).unref(); });
  const word = (v: unknown, name: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${name} is missing`); return v.trim(); };
  const id = (v: unknown): string => { const s = word(v, 'the name'); if (!/^[a-z0-9][a-z0-9-]*$/.test(s)) throw new Error('a name is lowercase letters, digits and dashes, such as nightly-audit'); return s; };
  const run = async (args: string[]): Promise<{ said: string; lines?: string[] }> => {
    const out: string[] = [];
    const code = await scheduleCommand(args, root, { out: (t) => out.push(t), onecrew: [process.execPath, onecrewEntry()], ...(home ? { home } : {}) });
    const [said = 'Done.', ...lines] = out.join('\n').split('\n');
    if (code !== 0) throw new Error(out.join('\n') || 'it could not be done');
    return { said, ...(lines.length ? { lines } : {}) };
  };
  const accounts = (): { id: string; provider: string; label: string }[] => new AgentOpsStore(join(home ?? dataHome(), 'agentops')).accounts().filter((a) => a.enabled && a.provider !== 'other').map((a) => ({ id: a.id, provider: a.provider, label: a.label }));
  const here = (): string => repoRoot(root);
  const orNone = <T>(f: () => T, none: T): T => { try { return f(); } catch { return none; } };
  const go = (id: string): void => { start(['schedule', 'run', id], here()); };
  const kept = jobBookApi({
    place: () => ({ root: orNone(here, root), home: home ?? dataHome(), ...whoHere(root) }),
    folders: () => choices(root, undefined).folders,
    book: {
      // A folder that is no repository has no jobs, and the page says so; a schedule file with a mistake is an error to show.
      jobs: () => { const r = orNone(here, ''); return r ? readSchedule(r).jobs : []; }, lastRun: () => orNone(() => lastRuns(here(), home), {}), changes: () => orNone(() => changes(here(), home), []),
      running: (id) => orNone(() => overview(here(), home, Date.now()).jobs.some((j) => j.id === id && j.state === 'running'), false),
      missing: (kind) => (!orNone(here, '') ? { why: 'Jobs belong to a repository, and this folder is not one.', go: '' } : (kind === 'agent' || kind === 'briefing') && !accounts().length ? { why: 'Connect a coding agent first.', go: '/agents?tab=accounts' } : undefined),
      add: (id, p) => run(['add', id, ...argsOf(p)]), edit: (id, p, seen) => run(['edit', id, ...editArgs(p, seen)]), copy: (id, to) => run(['copy', id, to]), undo: async (id) => (await run(['undo', id])).said,
      change: (ids, what, until) => run([what, ...ids, ...(until ? ['--until', until] : [])]), run: go, runs: () => orNone(() => history(here(), 200, home), []), repos: () => [], agents: accounts, modes: Object.entries(MODES).map(([value, label]) => ({ value, label })),
    },
  });
  return {
    endpoints: {
      ...kept.endpoints,
      schedule: async () => {
        const offered = { checks: Object.entries(CHECKS).map(([name, c]) => ({ value: name, label: c.what })), modes: Object.entries(MODES).map(([value, label]) => ({ value, label })), accounts: accounts(), models: modelsOf(new AgentOpsStore(join(home ?? dataHome(), 'agentops'))) };
        let repo: string;
        try { repo = repoRoot(root); } catch { return { repository: false, ticking: false, jobs: [], runs: [], ...offered }; }
        const v = overview(repo, home, Date.now()), ran = history(repo, 10_000, home);
        const ops = new AgentOpsStore(join(home ?? dataHome(), 'agentops'));
        const spent = new Map(jobUsage(ran, (await new LedgerStore(ops.ledgerRoot(), 'schedule-usage').readAll()).records, Date.now(), 30).map((u) => [u.job, { runs: u.runs, usd: u.costReported + u.costEstimated }]));
        return { repository: true, ticking: v.jobs.length ? await ticking(repo, home) : true, jobs: v.jobs.map((j) => ({ ...j, ...(spent.has(j.id) ? { spent: spent.get(j.id) } : {}) })), runs: ran.slice(-200).reverse().map((r) => ({ job: r.job, at: r.startedAt, ms: r.ms, outcome: r.outcome, said: r.summary ?? r.tail })), ...offered };
      },
    },
    actions: {
      ...kept.actions,
      'schedule-add': { run: (b) => {
        const args = ['add', id(b.id), '--at', word(b.at, 'when it runs')], kind = word(b.kind, 'what it does');
        const account = kind === 'agent' && typeof b.account === 'string' && b.account ? accounts().find((a) => a.id === b.account) : undefined;
        if (kind === 'agent' && b.account && !account) throw new Error('that account is not connected here');
        const model = typeof b.model === 'string' ? b.model.trim() : '';
        if (model && !/^[\w][\w.:/@[\]-]{0,99}$/.test(model)) throw new Error(`'${model}' is not a model name`);
        if (kind === 'agent') args.push('--agent', account?.provider ?? 'any', ...(account ? ['--account', account.id] : []), ...(model ? ['--model', model] : []), '--prompt', word(b.prompt, 'what the agent does'), '--mode', Object.hasOwn(MODES, String(b.mode)) ? String(b.mode) : 'report', '--budget', /^\d+(\.\d+)?$/.test(String(b.budget ?? '').trim()) ? String(b.budget).trim() : '2');
        else if (kind === 'pulls') args.push('--pulls');
        else args.push('--check', word(b.check, 'the check'));
        const to = b.results === true && kind === 'agent' ? placesOf(b) : undefined, name = id(b.id);
        return run(args).then((r) => { if (to) setPlaces(home ?? dataHome(), undefined, `job:${name}`, to); return r; });
      } },
      'schedule-pause': { run: (b) => run(['pause', id(b.id)]) },
      'schedule-resume': { run: (b) => run(['resume', id(b.id)]) },
      'schedule-remove': { confirm: true, run: (b) => run(['remove', id(b.id)]) },
      // It can take an hour, so it goes on in a process of its own and the page reads how it stands.
      'schedule-run': { run: (b) => {
        const name = id(b.id), repo = repoRoot(root);
        if (!overview(repo, home, Date.now()).jobs.some((j) => j.id === name)) throw new Error(`there is no job ${name}`);
        start(['schedule', 'run', name], repo);
        return { said: `${name} is running. Its result is listed here when it ends.` };
      } },
    },
  };
}
