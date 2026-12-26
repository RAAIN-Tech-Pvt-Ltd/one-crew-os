/** The web app's side of QA runs: cases, runs as they happen, their evidence, drafts and findings. */
import { accountStates, removeAccount, setAccount } from '../core/qa/accounts.ts';
import type { SecretStore } from '../core/storage/types.ts';
import { saveApp } from '../core/qa/app.ts';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { discover, list, select, selected } from '../core/devices.ts';
import { readCases } from '../core/qa/cases.ts';
import { liveFile } from '../core/qa/cast.ts';
import { FrameTail, liveVideo } from '../core/qa/stream.ts';
import { TARGETS, type Target } from '../core/qa/cases.ts';
import { draftCases } from '../core/qa/draft.ts';
import { acceptDraft, dropDraft, readDrafts } from '../core/qa/plan.ts';
import { openTrace } from '../core/qa/trace.ts';
import type { Ask } from '../core/agentops/ask.ts';
import type { GitHubApi } from '../core/roles/github.ts';
import { QA_ROLE } from '../core/qa/propose.ts';
import { QaRuns, summary, type QaRun } from '../core/qa/runs.ts';
import { scriptPath } from '../core/qa/script.ts';
import { environmentsOf, flowOf, inEnvironment, qaSettings, type QaSettings } from '../core/qa/settings.ts';
import { startPull, startRework, startRun } from '../core/qa/start.ts';
import { autopilot, setAutopilot } from '../core/qa/auto.ts';
import { QA_WORKFLOW, writeWorkflow } from '../core/qa/ci.ts';
import { MOMENTS, NO_FLOW, setFlow, type Flow, type Moment } from '../core/qa/flow.ts';
import { pullOf, pullRecords } from '../core/qa/pull.ts';
import { readBoardConfig } from '../core/board/config.ts';
import { VERSION } from '../core/daemon/supervisor.ts';
import { ghAsync, type Gh } from '../core/host/github-work.ts';
import { originRepo } from '../core/hub/report.ts';
import { applyInstall, planHere, ticking } from '../core/schedule/install.ts';
import { inboxEntries } from '../core/roles/service.ts';
import { RoleStore } from '../core/roles/store.ts';
import { readSchedule, writeSchedule } from '../core/schedule/file.ts';
import { validate, type Job } from '../core/schedule/schedule.ts';
import { typeOf } from '../core/social/media.ts';
import type { Screen, Tape, WebAction } from './server.ts';

const TYPES: Record<string, string> = { yml: 'text/plain; charset=utf-8', txt: 'text/plain; charset=utf-8', log: 'text/plain; charset=utf-8', json: 'application/json' };

/** Each project the tests know: where its app answers, and how a pull request's copy of it is started. */
const appsOf = (s: QaSettings): object[] => Object.entries(s.projects).map(([name, x]) => ({ name, ...(x.url ? { url: x.url } : {}), ...x.pulls }));

export function qaPageApi(o: { root: string; home?: string; env?: NodeJS.ProcessEnv; /** Replaced in tests. */ secrets?: SecretStore; ask?: Ask; api?: GitHubApi; gh?: Gh; open?: (cmd: string, args: string[]) => void }): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction>; files: Record<string, (name: string) => { file: string; type: string } | undefined>; screens: Record<string, (q: URLSearchParams) => Screen>; tapes: Record<string, (q: URLSearchParams) => Tape> } {
  const { root, home } = o, runs = new QaRuns(root, home), where = { root, ...(home ? { home } : {}) }, desk = { ...where, env: o.env ?? process.env, ...(o.secrets ? { secrets: o.secrets } : {}) };
  const text = (v: unknown, name: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${name} is missing`); return v.trim(); };
  const control = (word: 'pause' | 'go' | 'stop', said: string): WebAction => ({ run: async (b) => { runs.control(text(b.id, 'the run'), word); return { said }; } });
  /** Only cases that exist are started or scheduled, by their names and nothing that reads as an option. */
  const chosen = (v: unknown): string[] => {
    const all = readCases(root).cases, ids = Array.isArray(v) ? v.map(String) : [];
    if (!ids.length) throw new Error('choose at least one case');
    for (const id of ids) if (!all.some((c) => c.id === id)) throw new Error(`no case is '${id}'`);
    return ids;
  };
  const draftId = (v: unknown): string => { const id = text(v, 'the draft'); if (!readDrafts(root, home).drafts.some((d) => d.id === id)) throw new Error(`there is no draft ${id}`); return id; };
  const pullNumber = (v: unknown): number => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new Error('name a pull request by its number'); return n; };
  const tagged = (v: unknown): string => { const t = text(v, 'the tag'); if (!readCases(root).cases.some((c) => c.tags.includes(t))) throw new Error(`no case has the tag '${t}'`); return t; };
  /** Where they run: an environment the settings name, or this computer's own app. */
  const place = (v: unknown): string | undefined => { const on = typeof v === 'string' ? v.trim() : ''; if (!on || on === 'local') return undefined; inEnvironment(qaSettings(root), on); return on; };
  const line = (r: QaRun): object => ({ id: r.id, what: r.what, startedAt: r.startedAt, endedAt: r.endedAt, state: r.state, trigger: r.trigger, summary: summary(r), cases: r.cases.map((c) => ({ id: c.id, state: c.state })) });
  /** The case a viewer watches, and whether it is over. */
  const caseOf = (q: URLSearchParams): { folder: string; caseId: string; over: () => boolean } => {
    const id = q.get('run') ?? '', caseId = q.get('case') ?? '';
    const state = (): string | undefined => runs.get(id).cases.find((c) => c.id === caseId)?.state;
    if (state() === undefined) throw new Error(`${id} has no case ${caseId}`);
    return { folder: runs.folder(id), caseId, over: () => { try { return !['waiting', 'running'].includes(state()!); } catch { return true; } } };
  };
  return {
    endpoints: {
      qa: () => {
        const { cases, wrong } = readCases(root), all = runs.list();
        let problem: string | undefined, apps: object[] = [], environments: string[] = [], accounts: object[] = [];
        try { const s = qaSettings(root); apps = appsOf(s); environments = environmentsOf(s); accounts = accountStates(desk, s); } catch (e) { problem = (e as Error).message; }
        const open = inboxEntries(where).filter((i) => i.role === QA_ROLE.name);
        return {
          ...(problem ? { problem } : {}), apps, environments, accounts, wrong,
          cases: cases.map((c) => { const last = all.find((r) => r.cases.some((x) => x.id === c.id)); return { id: c.id, name: c.name, target: c.target, project: c.project, source: c.source, tags: c.tags, steps: c.steps, expect: c.expect, checks: c.checks, script: existsSync(join(root, scriptPath(c))), ...(last ? { last: { run: last.id, state: last.cases.find((x) => x.id === c.id)!.state } } : {}) }; }),
          runs: all.map(line),
          drafts: readDrafts(root, home).drafts,
          findings: new RoleStore(root, home).findings().filter((f) => f.role === QA_ROLE.name && !['done', 'dismissed'].includes(f.status)).map((f) => { const it = open.find((i) => i.findingId === f.id); return { id: f.id, case: f.subject.replace(/^case /, ''), title: f.title, detail: f.detail, severity: f.severity, seen: f.seen, lastSeen: f.lastSeen, ...(it ? { item: it.id, needsApproval: it.kind === 'review', ...(it.proposed && it.draft ? { draft: it.draft, ...(it.again ? { again: it.again } : {}) } : {}), ...(f.proposal?.output === 'agent-rework' ? { rework: true } : {}), wouldWrite: it.wouldWrite } : {}) }; }),
          jobs: (() => { try { return readSchedule(root).jobs.filter((j) => j.check === 'qa').map((j) => ({ id: j.id, at: j.at, what: j.pulls ? 'every open pull request' : j.fixes ? 'the issues new commits refer to' : `${j.cases}${j.on ? ` on ${j.on}` : ''}`, paused: j.paused === true })); } catch { return []; } })(),
        };
      },
      'qa-run': (q) => { const r = runs.get(q.get('id') ?? ''); return { run: { ...r, cases: r.cases.map((c) => ({ ...c, evidence: c.evidence.filter((e) => !/\/resources\/|\/screencast\//.test(e.file)) })) }, paused: r.state === 'running' && runs.word(r.id) === 'pause', summary: summary(r) }; },
      // GitHub is asked beside the page's other work, never in its way.
      'qa-pulls': async () => {
        const repo = originRepo(root), known = pullRecords(root, home), job = autopilot(root), gh = o.gh ?? ghAsync;
        const { config } = readBoardConfig(root), base = { auto: job ? { at: job.at, paused: job.paused === true } : null, ticking: job ? await ticking(root, home) : false, workflow: existsSync(join(root, QA_WORKFLOW)), statuses: (config?.statuses ?? []).map((s) => ({ value: s.role ?? s.name, label: s.name })) };
        const tested = known.map((r) => ({ number: r.number, title: r.title, url: r.url, sha: r.sha, outcome: r.outcome, said: r.said, at: r.at, run: r.run, rounds: r.rounds }));
        let settings: { apps: object[]; environments: string[]; flow: Flow };
        try { const s = qaSettings(root); settings = { apps: appsOf(s), environments: environmentsOf(s), flow: flowOf(s) }; } catch (e) { return { ...base, apps: [], environments: [], flow: NO_FLOW, labels: [], problem: (e as Error).message, pulls: tested }; }
        if (!repo) return { ...base, ...settings, labels: [], problem: 'This repository has no GitHub remote, so it has no pull requests to test.', pulls: tested };
        try {
          const [open, labels] = await Promise.all([gh('GET', `repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=50`), gh('GET', `repos/${repo}/labels?per_page=100`)]) as [Record<string, any>[], { name?: string }[]];
          return { ...base, ...settings, labels: labels.map((l) => String(l.name ?? '')).filter(Boolean), pulls: open.map((x) => pullOf(x, repo)).map((p) => {
            const r = known.find((k) => k.number === p.number);
            return { number: p.number, title: p.title, url: p.url, by: p.author, draft: p.draft, fork: p.fork, sha: p.sha, ...(r ? { outcome: r.outcome, stale: r.sha !== p.sha && r.outcome !== 'running', said: r.said, at: r.at, run: r.run, rounds: r.rounds } : {}) };
          }) };
        } catch (e) { return { ...base, ...settings, labels: [], problem: `GitHub did not answer, so only what was tested here is listed. ${(e as Error).message}`, pulls: tested }; }
      },
      // Asked only when a case for a phone is chosen, because the tools take a moment.
      'qa-devices': () => { const d = discover(); return { devices: list(root, d, home).map((x) => ({ id: x.id, name: x.name, platform: x.platform, state: x.state, selectable: x.selectable, note: x.note })), selected: selected(root, home), missing: d.missing }; },
    },
    actions: {
      'qa-start': { run: async (b) => { const on = place(b.on), id = await startRun(root, ['run', ...(b.draft ? [`draft:${draftId(b.draft)}`] : b.tag ? [`tag:${tagged(b.tag)}`] : chosen(b.cases)), ...(on ? ['--on', on] : []), ...(b.fresh === true ? ['--fresh'] : [])], { ...(home ? { home } : {}), ...(o.env ? { env: o.env } : {}) }); return { said: 'The run started', id }; } },
      'qa-pull': { run: async (b) => {
        const n = pullNumber(b.number), on = place(b.on);
        // Code from outside the repository runs only when a person says that they read it.
        if (b.fork === true && b.confirm !== true) throw new Error('say that you read the change first');
        await startPull(root, n, [...(on ? ['--on', on] : []), ...(b.post === false ? [] : ['--post']), ...(b.fork === true ? ['--fork'] : [])], { ...(home ? { home } : {}), ...(o.env ? { env: o.env } : {}) });
        return { said: `#${n} is being tested. The result comes to your Inbox${b.post === false ? '' : ' and to the pull request'}` };
      } },
      'qa-rework': { confirm: true, run: async (b) => ({ said: `${await startRework(root, pullNumber(b.number), { ...(home ? { home } : {}), ...(o.env ? { env: o.env } : {}) })}. It is tested again when it is done` }) },
      // It changes this computer's own scheduler, so it runs only on a clear yes.
      'schedule-install': { confirm: true, run: async () => { applyInstall(planHere(root, home ? { home } : {})); return { said: 'This computer looks for due jobs every 15 minutes now' }; } },
      'qa-app': { run: async (b) => {
        const word = (k: string): string => (typeof b[k] === 'string' ? (b[k] as string).trim() : '');
        return { said: saveApp(root, { project: text(b.project, 'the project'), url: word('url'), install: word('install'), start: word('start'), preview: word('preview') }) };
      } },
      'qa-account-set': { run: async (b) => {
        const word = (k: string): string => (typeof b[k] === 'string' ? (b[k] as string).trim() : ''), login = word('login');
        const project = text(b.project, 'the project'), who = text(b.who, 'the account\'s name'), had = accountStates(desk).find((a) => a.project === project && a.who === who)?.fields.map((f) => f.field) ?? [];
        // One box on the page for whatever they sign in with; an account that has a name for it keeps that name.
        const as = ['email', 'username'].filter((f) => had.includes(f));
        return { said: setAccount(desk, { project, on: word('on'), who }, { [as.length === 1 ? as[0]! : login.includes('@') ? 'email' : 'username']: login, password: word('password'), authenticator: word('authenticator') }) };
      } },
      'qa-account-remove': { confirm: true, run: async (b) => ({ said: removeAccount(desk, { project: text(b.project, 'the project'), who: text(b.who, 'the account'), ...(typeof b.on === 'string' ? { on: b.on } : {}) }) }) },
      'qa-auto': { run: async (b) => ({ said: setAutopilot(root, b.on === true) }) },
      'qa-flow': { run: async (b) => {
        const part = text(b.part, 'the part'), list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
        if (part === 'rework') setFlow(root, 'rework', { by: b.by, ask: b.by === 'agent' ? b.ask === true : true, rounds: Number(b.rounds ?? 2) });
        else if ((MOMENTS as readonly string[]).includes(part)) setFlow(root, part as Moment, { ...(b.status ? { status: String(b.status) } : {}), ...(list(b.addLabels).length ? { addLabels: list(b.addLabels) } : {}), ...(list(b.removeLabels).length ? { removeLabels: list(b.removeLabels) } : {}), ...(b.review === true ? { review: part === 'passed' ? 'approve' : 'request-changes' } : {}) });
        else throw new Error('that is not a part of the flow');
        return { said: 'Saved in .onecrew/qa.json' };
      } },
      'qa-ci': { run: async () => { const w = writeWorkflow(root, qaSettings(root), VERSION); return { said: w.written ? `Wrote ${w.file}. Add these secrets to the repository on GitHub, then commit it: ${w.secrets.join(', ')}` : `${w.file} was changed by hand, so it is left as it is` }; } },
      'qa-schedule': { run: async (b) => {
        const cases = b.tag ? `tag:${text(b.tag, 'the tag')}` : chosen(b.cases).join(' '), file = readSchedule(root), at = text(b.at, 'the time');
        let id = 'qa';
        for (let n = 2; file.jobs.some((j) => j.id === id); n++) id = `qa-${n}`;
        const on = place(b.on), job: Job = { id, check: 'qa', cases, at, ...(on ? { on } : {}) }, ok = validate({ version: 1, jobs: [...file.jobs, job] });
        if (!ok.ok) throw new Error(ok.problems.join('; '));
        writeSchedule(root, { ...file, jobs: [...file.jobs, job] });
        return { said: `Scheduled as ${id}, ${at}` };
      } },
      'qa-device': { run: async (b) => ({ said: `Phone cases run on ${select(root, text(b.id, 'the device'), discover(), home).name}` }) },
      // As `qa plan` does: a document is read by the model set for tests, an issue from GitHub, a part of the app from its routes.
      'qa-draft': { run: async (b) => {
        const target = (b.target ?? 'web') as Target, source = text(b.source, 'where the cases come from');
        if (!TARGETS.includes(target)) throw new Error(`the target is one of ${TARGETS.join(', ')}`);
        const d = await draftCases(root, {
          target, ...(source === 'prompt' ? { prompt: text(b.prompt, 'what to test') } : source === 'issue' ? { issue: Number(String(b.issue ?? '').replace(/^#/, '')) } : source === 'module' ? { module: text(b.module, 'the folder') } : { from: text(b.document, 'the document') }),
        }, { now: Date.now(), ...(home ? { home } : {}), ...(o.ask ? { ask: o.ask } : {}), ...(o.api ? { api: o.api } : {}) });
        return { said: `${d.id}: ${d.cases.length} ${d.cases.length === 1 ? 'case' : 'cases'} drafted. Nothing is written until you accept`, id: d.id };
      } },
      // The page is on this computer, so the viewer's own window opens where the person is.
      'qa-trace': { run: async (b) => { openTrace(root, text(b.id, 'the run'), text(b.case, 'the case'), o); return { said: 'The trace opens in its own window' }; } },
      'qa-accept': { run: async (b) => ({ said: `Saved ${acceptDraft(root, text(b.id, 'the draft'), Array.isArray(b.cases) ? b.cases.map(String) : [], home).join(', ')}` }) },
      'qa-reject': { run: async (b) => { dropDraft(root, text(b.id, 'the draft'), home); return { said: 'The draft is gone; nothing was written' }; } },
      'qa-pause': control('pause', 'It waits before its next action'), 'qa-go': control('go', 'It goes on'), 'qa-stop': control('stop', 'It stops before its next action'),
    },
    files: {
      // Only a file the run's own record lists.
      'qa-file': (name) => {
        const at = name.indexOf('/');
        let r: QaRun;
        try { r = runs.get(name.slice(0, at)); } catch { return undefined; }
        const e = r.cases.flatMap((c) => c.evidence).find((x) => x.file === name.slice(at + 1));
        const file = e ? runs.folder(r.id, e.file) : '';
        return e && existsSync(file) ? { file, type: TYPES[e.file.split('.').at(-1)!] ?? typeOf(file) } : undefined;
      },
    },
    screens: {
      'qa-live': (q) => {
        const { folder, caseId, over } = caseOf(q), file = liveFile(folder, caseId);
        return { over, next: (after) => { try { const at = statSync(file).mtimeMs; return at > after ? { at, jpeg: readFileSync(file) } : undefined; } catch { return undefined; } } };
      },
    },
    tapes: {
      'qa-video': (q) => { const { folder, caseId, over } = caseOf(q), tail = new FrameTail(liveVideo(folder, caseId)); return { over: () => tail.gone || over(), next: () => tail.next() }; },
    },
  };
}
