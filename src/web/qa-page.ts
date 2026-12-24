/** The web app's side of QA runs: cases, runs as they happen, their evidence, drafts and findings (issues 397 and 403). */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { discover, list, select, selected } from '../core/devices.ts';
import { readCases } from '../core/qa/cases.ts';
import { liveFile } from '../core/qa/cast.ts';
import { TARGETS, type Target } from '../core/qa/cases.ts';
import { draftCases } from '../core/qa/draft.ts';
import { acceptDraft, dropDraft, readDrafts } from '../core/qa/plan.ts';
import { openTrace } from '../core/qa/trace.ts';
import type { Ask } from '../core/agentops/ask.ts';
import type { GitHubApi } from '../core/roles/github.ts';
import { QA_ROLE } from '../core/qa/propose.ts';
import { QaRuns, summary, type QaRun } from '../core/qa/runs.ts';
import { scriptPath } from '../core/qa/script.ts';
import { environmentsOf, inEnvironment, qaSettings } from '../core/qa/settings.ts';
import { startRun } from '../core/qa/start.ts';
import { inboxEntries } from '../core/roles/service.ts';
import { RoleStore } from '../core/roles/store.ts';
import { readSchedule, writeSchedule } from '../core/schedule/file.ts';
import { validate, type Job } from '../core/schedule/schedule.ts';
import { typeOf } from '../core/social/media.ts';
import type { Screen, WebAction } from './server.ts';

const TYPES: Record<string, string> = { yml: 'text/plain; charset=utf-8', txt: 'text/plain; charset=utf-8', log: 'text/plain; charset=utf-8', json: 'application/json' };

export function qaPageApi(o: { root: string; home?: string; env?: NodeJS.ProcessEnv; /** Replaced in tests. */ ask?: Ask; api?: GitHubApi; open?: (cmd: string, args: string[]) => void }): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction>; files: Record<string, (name: string) => { file: string; type: string } | undefined>; screens: Record<string, (q: URLSearchParams) => Screen> } {
  const { root, home } = o, runs = new QaRuns(root, home), where = { root, ...(home ? { home } : {}) };
  const text = (v: unknown, name: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${name} is missing`); return v.trim(); };
  const control = (word: 'pause' | 'go' | 'stop', said: string): WebAction => ({ run: async (b) => { runs.control(text(b.id, 'the run'), word); return { said }; } });
  /** Only cases that exist are started or scheduled, by their names and nothing that reads as an option. */
  const chosen = (v: unknown): string[] => {
    const all = readCases(root).cases, ids = Array.isArray(v) ? v.map(String) : [];
    if (!ids.length) throw new Error('choose at least one case');
    for (const id of ids) if (!all.some((c) => c.id === id)) throw new Error(`no case is '${id}'`);
    return ids;
  };
  const tagged = (v: unknown): string => { const t = text(v, 'the tag'); if (!readCases(root).cases.some((c) => c.tags.includes(t))) throw new Error(`no case has the tag '${t}'`); return t; };
  /** Where they run: an environment the settings name, or this computer's own app. */
  const place = (v: unknown): string | undefined => { const on = typeof v === 'string' ? v.trim() : ''; if (!on || on === 'local') return undefined; inEnvironment(qaSettings(root), on); return on; };
  const line = (r: QaRun): object => ({ id: r.id, what: r.what, startedAt: r.startedAt, endedAt: r.endedAt, state: r.state, trigger: r.trigger, summary: summary(r), cases: r.cases.map((c) => ({ id: c.id, state: c.state })) });
  return {
    endpoints: {
      qa: () => {
        const { cases, wrong } = readCases(root), all = runs.list();
        let problem: string | undefined, projects: string[] = [], environments: string[] = [];
        try { const s = qaSettings(root); projects = Object.keys(s.projects); environments = environmentsOf(s); } catch (e) { problem = (e as Error).message; }
        const open = inboxEntries(where).filter((i) => i.role === QA_ROLE.name);
        return {
          ...(problem ? { problem } : {}), projects, environments, wrong,
          cases: cases.map((c) => { const last = all.find((r) => r.cases.some((x) => x.id === c.id)); return { id: c.id, name: c.name, target: c.target, project: c.project, source: c.source, tags: c.tags, steps: c.steps, expect: c.expect, checks: c.checks, script: existsSync(join(root, scriptPath(c))), ...(last ? { last: { run: last.id, state: last.cases.find((x) => x.id === c.id)!.state } } : {}) }; }),
          runs: all.map(line),
          drafts: readDrafts(root, home).drafts,
          findings: new RoleStore(root, home).findings().filter((f) => f.role === QA_ROLE.name && !['done', 'dismissed'].includes(f.status)).map((f) => { const it = open.find((i) => i.findingId === f.id); return { id: f.id, case: f.subject.replace(/^case /, ''), title: f.title, detail: f.detail, severity: f.severity, seen: f.seen, lastSeen: f.lastSeen, ...(it ? { item: it.id, needsApproval: it.kind === 'review', wouldWrite: it.wouldWrite } : {}) }; }),
          jobs: (() => { try { return readSchedule(root).jobs.filter((j) => j.check === 'qa').map((j) => ({ id: j.id, at: j.at, what: j.fixes ? 'the issues new commits refer to' : `${j.cases}${j.on ? ` on ${j.on}` : ''}`, paused: j.paused === true })); } catch { return []; } })(),
        };
      },
      'qa-run': (q) => { const r = runs.get(q.get('id') ?? ''); return { run: { ...r, cases: r.cases.map((c) => ({ ...c, evidence: c.evidence.filter((e) => !/\/resources\/|\/screencast\//.test(e.file)) })) }, paused: r.state === 'running' && runs.word(r.id) === 'pause', summary: summary(r) }; },
      // Asked only when a case for a phone is chosen, because the tools take a moment.
      'qa-devices': () => { const d = discover(); return { devices: list(root, d, home).map((x) => ({ id: x.id, name: x.name, platform: x.platform, state: x.state, selectable: x.selectable, note: x.note })), selected: selected(root, home), missing: d.missing }; },
    },
    actions: {
      'qa-start': { run: async (b) => { const on = place(b.on), id = await startRun(root, ['run', ...(b.tag ? [`tag:${tagged(b.tag)}`] : chosen(b.cases)), ...(on ? ['--on', on] : []), ...(b.fresh === true ? ['--fresh'] : [])], { ...(home ? { home } : {}), ...(o.env ? { env: o.env } : {}) }); return { said: 'The run started', id }; } },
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
          target, ...(source === 'issue' ? { issue: Number(String(b.issue ?? '').replace(/^#/, '')) } : source === 'module' ? { module: text(b.module, 'the folder') } : { from: text(b.document, 'the document') }),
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
        const id = q.get('run') ?? '', caseId = q.get('case') ?? '';
        const state = (): string | undefined => runs.get(id).cases.find((c) => c.id === caseId)?.state;
        if (state() === undefined) throw new Error(`${id} has no case ${caseId}`);
        const file = liveFile(runs.folder(id), caseId);
        return {
          next: (after) => { try { const at = statSync(file).mtimeMs; return at > after ? { at, jpeg: readFileSync(file) } : undefined; } catch { return undefined; } },
          over: () => { try { return !['waiting', 'running'].includes(state()!); } catch { return true; } },
        };
      },
    },
  };
}
