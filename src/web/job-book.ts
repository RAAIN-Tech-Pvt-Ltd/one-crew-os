/**
 * Jobs and ready-made jobs on a page: one set of reads and writes for a person's own computer and for a company server.
 * Where the jobs are kept differs (`Book`); choosing, filling in, changing and sharing them does not.
 */
import { STANDARD, standardOf } from '../core/company/department-list.ts';
import { departments } from '../core/company/departments.ts';
import { employees, hasRegistry, resolve } from '../core/company/people.ts';
import { freeId, kindOf, type JobPlan } from '../core/schedule/book.ts';
import { differences, seenOf, type Change } from '../core/schedule/change.ts';
import type { RunRecord } from '../core/schedule/check-run.ts';
import { KINDS, type Kind } from '../core/schedule/library.ts';
import { CHECKS, nextTimes, resting, type Job } from '../core/schedule/schedule.ts';
import { approveReady, audiences, hideReady, keepLocked, library, LOCKABLE, mayHide, newerWords, ready, removeReady, saveReady, slug, startFrom, type Listed, type Place } from '../core/schedule/shared.ts';
import type { WebAction } from './server.ts';

/** Where somebody's jobs are kept, and what each kind of job still needs here. */
export interface Book {
  jobs: () => Job[];
  lastRun: () => Record<string, number>;
  changes: () => Change[];
  running: (id: string) => boolean;
  /** Why a kind of job cannot be added now, and where that is put right; nothing when it can. */
  missing: (kind: Kind) => { why: string; go: string } | undefined;
  add: (id: string, p: JobPlan) => Promise<unknown> | unknown;
  edit: (id: string, p: Partial<JobPlan>, seen?: string) => Promise<unknown> | unknown;
  copy: (id: string, to: string) => Promise<unknown> | unknown;
  undo: (id: string) => Promise<string> | string;
  change: (ids: string[], what: 'pause' | 'resume' | 'remove', until?: string) => Promise<unknown> | unknown;
  run: (id: string) => Promise<unknown> | unknown;
  runs: () => Promise<RunRecord[]> | RunRecord[];
  /** The repositories a job can work in; none where it always works in this one. */
  repos: () => string[];
  agents: () => { id: string; provider: string; label: string }[];
  /** How far an agent may go here. */
  modes: { value: string; label: string }[];
  /** What reports cost this month and may cost, where the company pays for them. */
  spent?: () => { usd: number; limit: number };
}
export interface BookOptions {
  place: () => Place; book: Book; now?: () => number;
  /** Folders and files to choose from, for a question that asks for one. */
  folders?: () => { value: string; label: string }[];
  /** What was shared or hidden is kept with the company's records. */
  shared?: (said: string) => string;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const need = (v: unknown, what: string): string => { const t = text(v); if (!t) throw new Error(`${what} is missing`); return t; };
const amount = (v: unknown, usual: number): number => { if (v === undefined || v === '') return usual; const n = Number(String(v).replace('$', '')); if (!(n >= 0)) throw new Error('the spending limit is an amount, such as 2'); return n; };
const pad = (n: number): string => String(n).padStart(2, '0');
/** This minute, as a job that runs once: it is started by hand and never comes back by itself. */
const onceNow = (t: number): string => { const d = new Date(t); return `once ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** One key for a department however its unit is named, so a company's `people` and the usual `hr` are found together. */
const keyOf = (id: string): string => standardOf(id)?.id ?? id;

export function jobBookApi(o: BookOptions): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const { book } = o, now = o.now ?? Date.now, saved = o.shared ?? ((said: string) => said);
  const find = (id: string): Job => { const j = book.jobs().find((x) => x.id === id); if (!j) throw new Error(`there is no job ${id}`); return j; };
  const idsOf = (v: unknown): string[] => { const ids = (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string' && x !== ''); if (!ids.length) throw new Error('choose a job'); for (const id of ids) find(id); return ids; };
  const answers = (b: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(b).filter(([k]) => k.startsWith('answer_')).map(([k, v]) => [k.slice(7), v]));

  /** Where a job works and with which account: only what this kind has. */
  const workOf = (b: Record<string, unknown>, kind: string): Partial<JobPlan> => {
    if (kind !== 'agent') return {};
    const account = text(b.account), a = account ? book.agents().find((x) => x.id === account) : undefined;
    if (account && !a) throw new Error('that account is not connected here');
    return { ...(text(b.repo) ? { repo: text(b.repo) } : {}), ...(a ? { agent: a.provider, account: a.id } : {}), ...(text(b.model) ? { model: text(b.model) } : {}) };
  };
  /** The plan from a ready-made job and what was filled in. */
  const planOf = (b: Record<string, unknown>, t: Listed): JobPlan => {
    const lacks = book.missing(t.kind);
    if (lacks) throw new Error(lacks.why);
    const given = answers(b), s = startFrom(t, given, { ...(text(b.title) ? { title: text(b.title) } : {}), ...(text(b.at) ? { at: text(b.at) } : {}), ...(b.budget !== undefined && b.budget !== '' ? { budget: amount(b.budget, t.budget) } : {}), ...(text(b.mode) ? { mode: text(b.mode) } : {}) });
    const p: JobPlan = { ...s, ...workOf(b, t.kind), ...(b.missed === 'skip' ? { missed: 'skip' } : {}) };
    if (p.kind === 'agent' && book.repos().length && !p.repo) throw new Error('choose the repository it works in');
    if (text(b.task) && text(b.task) !== p.task) { keepLocked([t], { name: t.name }, ['task']); p.task = text(b.task); }
    return p;
  };
  const taken = (): string[] => book.jobs().map((j) => j.id);
  const card = (j: Job, all: readonly Listed[], last: Record<string, number>, edited: ReadonlySet<string>) => {
    const t = new Date(now()), off = resting(j, t), kind = kindOf(j), newer = newerWords(all, j.made);
    let next: number[] = [];
    try { next = off ? [] : nextTimes(j.at, t); } catch { /* the page then shows the time as it is written */ }
    return {
      id: j.id, title: j.title ?? j.id, kind, task: j.prompt ?? j.run ?? j.cases ?? '', at: j.at, next, paused: off, ...(off && j.until ? { until: j.until } : {}), missed: j.missed ?? 'once', seen: seenOf(j), once: j.at.startsWith('once'),
      ...(j.repo ? { repo: j.repo } : {}), ...(j.agent && j.agent !== 'any' ? { agent: j.agent } : {}), ...(j.account ? { account: j.account } : {}), ...(j.model ? { model: j.model } : {}), ...(kind === 'agent' ? { mode: j.mode ?? 'report' } : {}), ...(kind === 'check' ? { check: j.check } : {}),
      ...(j.budgetUsd !== undefined ? { budget: j.budgetUsd } : {}), ...(last[j.id] ? { lastRun: last[j.id] } : {}), running: book.running(j.id), undo: edited.has(j.id), ...(j.made ? { from: all.find((x) => x.name === j.made!.name)?.title ?? j.made.name } : {}), ...(newer && newer !== j.prompt ? { newer } : {}),
      locked: all.find((x) => x.name === j.made?.name && !x.mayShare)?.locked ?? [],
    };
  };

  return {
    endpoints: {
      'job-book': () => {
        const p = o.place(), all = library(p), registry = hasRegistry(p.root), me = p.who ? resolve(p.root, p.who)?.employee : undefined, log = book.changes(), last = book.lastRun();
        return {
          zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          jobs: book.jobs().map((j) => card(j, all, last, new Set(log.map((c) => c.job)))),
          changes: log.slice(-40).reverse().map((c) => ({ at: c.at, job: c.job, title: (c.after ?? c.before)?.title ?? c.job, what: c.before && c.after ? differences(c.before, c.after).join(', ') : c.what, back: !c.after && !book.jobs().some((j) => j.id === c.job) })),
          library: all.map((t) => ({ ...t, departments: t.departments.map(keyOf), yours: !t.departments.length || !me || t.departments.some((x) => keyOf(x) === keyOf(me.department)) })), missing: Object.fromEntries(KINDS.flatMap((k) => { const m = book.missing(k); return m ? [[k, m]] : []; })),
          departments: [...new Map([...STANDARD, ...(registry ? departments(p.root) : [])].map((d) => [keyOf(d.id), { id: keyOf(d.id), name: d.name }])).values()], modes: book.modes,
          people: registry ? employees(p.root).filter((e) => e.status === 'active').map((e) => e.id) : [], folders: o.folders?.() ?? [], repos: book.repos(), agents: book.agents(),
          audiences: audiences(p), lockable: LOCKABLE, mayHide: registry && mayHide(p), checks: Object.entries(CHECKS).map(([value, c]) => ({ value, label: c.what })), ...(book.spent ? { spent: book.spent() } : {}),
        };
      },
      'job-runs': async () => {
        const jobs = new Map(book.jobs().map((j) => [j.id, j]));
        return { runs: (await book.runs()).sort((a, b) => b.startedAt - a.startedAt).slice(0, 200).map((r) => ({ job: r.job, title: jobs.get(r.job)?.title ?? r.job, report: jobs.get(r.job)?.check === 'briefing', at: r.startedAt, ms: r.ms, outcome: r.outcome, said: r.summary?.length ? r.summary : r.tail })) };
      },
    },
    actions: {
      // A job goes on by itself and spends its owner's account, so the page asks first.
      'job-use': { confirm: true, run: async (b) => {
        const p = planOf(b, ready(o.place(), need(b.template, 'the ready-made job'))), id = freeId(taken(), slug(p.title));
        await book.add(id, p);
        return { said: `${p.title} is added.`, id };
      } },
      // Several at once: only those that ask nothing and lack nothing; each other one is named with the reason.
      'job-use-set': { confirm: true, run: async (b) => {
        const names = Array.isArray(b.names) ? b.names.filter((x): x is string => typeof x === 'string').slice(0, 20) : [], done: string[] = [], not: string[] = [];
        if (!names.length) throw new Error('choose at least one');
        for (const n of names) {
          const t = ready(o.place(), n);
          try { if (book.jobs().some((j) => j.made?.name === n)) throw new Error('you have it already'); const p = planOf(b, t); await book.add(freeId(taken(), slug(p.title)), p); done.push(t.title); } catch (e) { not.push(`${t.title}: ${(e as Error).message}`); }
        }
        if (!done.length) throw new Error(not.join('\n'));
        return { said: `Added: ${done.join(', ')}.`, ...(not.length ? { lines: ['Not added:', ...not] } : {}) };
      } },
      // It runs now and once, and leaves only a report.
      'job-try': { confirm: true, run: async (b) => {
        const t = ready(o.place(), need(b.template, 'the ready-made job')), p = planOf(b, t), id = freeId(taken(), `try-${slug(p.title)}`.slice(0, 34));
        await book.add(id, { ...p, title: `Try: ${p.title}`.slice(0, 80), at: onceNow(now()), ...(p.kind === 'agent' ? { mode: 'report' } : {}) });
        await book.run(id);
        return { said: `${p.title} runs once now. Its result comes under What they did, and to your Inbox.`, id };
      } },
      'job-new': { confirm: true, run: async (b) => {
        const kind = need(b.kind, 'what it does') as Kind;
        if (!KINDS.includes(kind)) throw new Error('choose what it does');
        const lacks = book.missing(kind);
        if (lacks) throw new Error(lacks.why);
        const p: JobPlan = { title: need(b.title, 'the name'), kind, task: kind === 'agent' || kind === 'briefing' ? need(b.task, 'what it does') : '', at: need(b.at, 'when it runs'), budget: amount(b.budget, kind === 'briefing' ? 0.5 : 2), ...(text(b.mode) ? { mode: text(b.mode) } : {}), ...(kind === 'check' ? { check: need(b.check, 'the check') } : {}), ...(b.missed === 'skip' ? { missed: 'skip' } : {}), ...workOf(b, kind) };
        if (kind === 'agent' && book.repos().length && !p.repo) throw new Error('choose the repository it works in');
        const id = freeId(taken(), slug(p.title));
        await book.add(id, p);
        return { said: `${p.title} is added.`, id };
      } },
      'job-edit': { run: async (b) => {
        const j = find(need(b.id, 'the job')), kind = kindOf(j), p: Partial<JobPlan> = {}, changed: string[] = [];
        const put = <K extends keyof JobPlan>(k: K, v: JobPlan[K], was: unknown, lock?: string): void => { if (v !== was) { p[k] = v; if (lock) changed.push(lock); } };
        if (b.title !== undefined) put('title', need(b.title, 'the name'), j.title ?? j.id);
        if (b.at !== undefined) put('at', need(b.at, 'when it runs'), j.at, 'at');
        if (b.task !== undefined && (kind === 'agent' || kind === 'briefing')) put('task', need(b.task, 'what it does'), j.prompt, 'task');
        if (b.budget !== undefined && (kind === 'agent' || kind === 'briefing')) put('budget', amount(b.budget, j.budgetUsd ?? 0), j.budgetUsd, 'budget');
        if (b.missed !== undefined) put('missed', b.missed === 'skip' ? 'skip' : 'once', j.missed ?? 'once');
        if (kind === 'check' && b.check !== undefined) put('check', need(b.check, 'the check'), j.check);
        if (kind === 'agent') {
          if (b.mode !== undefined) put('mode', need(b.mode, 'what it leaves'), j.mode ?? 'report', 'mode');
          if (b.repo !== undefined && text(b.repo)) put('repo', text(b.repo), j.repo);
          if (b.account !== undefined && text(b.account) !== (j.account ?? '')) { const a = workOf(b, kind); p.account = a.account ?? ''; p.agent = a.agent ?? 'any'; }
          if (b.model !== undefined) put('model', text(b.model), j.model ?? '');
        }
        if (!Object.keys(p).length) return { said: 'Nothing was changed.' };
        keepLocked(library(o.place()), j.made, changed);
        await book.edit(j.id, p, text(b.seen) || undefined);
        return { said: `${p.title ?? j.title ?? j.id} is changed${book.running(j.id) ? '. The run that is going on ends as it was' : ''}. You can undo it.` };
      } },
      // The words of its ready-made job changed; what was answered then is put in again.
      'job-new-words': { run: async (b) => {
        const j = find(need(b.id, 'the job')), all = library(o.place()), words = newerWords(all, j.made);
        if (!words) throw new Error('there are no newer words for it');
        await book.edit(j.id, { task: words, made: { ...j.made!, words: all.find((x) => x.name === j.made!.name)!.words } }, text(b.seen) || undefined);
        return { said: `${j.title ?? j.id} has the new wording. You can undo it.` };
      } },
      'job-copy': { run: async (b) => {
        const j = find(need(b.id, 'the job')), to = freeId(taken(), `${j.id.slice(0, 29)}-copy`);
        await book.copy(j.id, to);
        return { said: 'Copied. The copy is paused until you resume it, so the work is not done twice.', id: to };
      } },
      'job-undo': { run: async (b) => ({ said: await book.undo(need(b.id, 'the job')) }) },
      'job-set': { run: async (b) => {
        const ids = idsOf(b.ids ?? b.id), what = text(b.what), until = text(b.until);
        if (what === 'run') { for (const id of ids) await book.run(id); return { said: ids.length === 1 ? 'It is running. Its result is listed when it ends.' : `${ids.length} jobs are running.` }; }
        if (what !== 'pause' && what !== 'resume' && what !== 'remove') throw new Error('a job is run, paused, resumed or removed');
        if (until && (!/^\d{4}-\d{2}-\d{2}$/.test(until) || !resting({ paused: true, until }, new Date(now())))) throw new Error('choose a day to come');
        const names = ids.map((id) => find(id).title ?? id).join(', ');
        await book.change(ids, what, until || undefined);
        return { said: `${names}: ${what === 'pause' ? `paused${until ? ` until ${until}` : ''}` : what === 'resume' ? 'resumed' : 'removed. You can undo it under Changes'}.` };
      } },
      'job-template-save': { run: (b) => {
        const from = text(b.id) ? find(text(b.id)) : undefined, kind = from ? kindOf(from) : text(b.kind), place = o.place(), old = text(b.name) ? library(place).find((x) => x.name === text(b.name) && x.mayChange) : undefined, had = from?.made ? library(place).find((x) => x.name === from.made!.name) : old;
        if (!KINDS.includes(kind as Kind)) throw new Error('a job of this kind is not kept as a ready-made one');
        const audience = text(b.audience) || 'me';
        const said = saveReady(place, {
          ...(old ? { name: old.name } : {}), title: need(b.title, 'the name'), gives: text(b.gives), kind: kind as Kind, task: b.task === undefined ? from?.prompt ?? '' : text(b.task), at: text(b.at) || from?.at.replace(/^once .*/, 'weekly mon 09:00') || 'weekly mon 09:00', budget: amount(b.budget, from?.budgetUsd ?? had?.budget ?? 1),
          ...(from?.mode === 'propose' || from?.mode === 'report' || from?.mode === 'branch' ? { mode: from.mode } : old?.mode ? { mode: old.mode } : {}), ...(from && kind === 'check' ? { check: from.check } : old?.check ? { check: old.check } : {}), questions: had?.questions ?? [], departments: old?.departments ?? [],
          locked: Array.isArray(b.locked) ? b.locked.filter((x): x is string => typeof x === 'string') : [],
        }, audience);
        return { said: audience === 'me' ? said : saved(said) };
      } },
      'job-template-share': { run: (b) => ({ said: saved(approveReady(o.place(), need(b.name, 'the ready-made job'))) }) },
      'job-template-remove': { confirm: true, run: (b) => { const name = need(b.name, 'the ready-made job'), t = ready(o.place(), name), said = removeReady(o.place(), name); return { said: t.from === 'mine' ? said : saved(said) }; } },
      'job-template-hide': { run: (b) => ({ said: saved(hideReady(o.place(), need(b.name, 'the ready-made job'), b.hide !== false)) }) },
    },
  };
}
