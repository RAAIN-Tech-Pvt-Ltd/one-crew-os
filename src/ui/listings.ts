/**
 * What each screen that lists things shows: projects, tasks, jobs, changed files, pull requests, people, decisions and
 * assistants, in the one layout of `listing.ts`. Pure: every action is a typed command, so the screen adds no second way
 * to do anything. A command without `run` waits in the box to be read and sent.
 */
import type { EntryView, StatusView } from '../core/protocol.ts';
import type { Employee } from '../core/company/people.ts';
import type { Department } from '../core/company/departments.ts';
import type { Decision } from '../core/company/decisions.ts';
import type { RoleRow } from '../core/roles/service.ts';
import type { RunLog } from '../core/roles/store.ts';
import type { RoleSpend } from '../core/roles/triggers.ts';
import { CONFIG_KEYS } from '../core/workspace.ts';
import type { JobLine, Overview } from '../core/schedule/overview.ts';
import type { Color } from './ansi.ts';
import { stateText } from './format.ts';
import type { GitData } from './gitview.ts';
import type { Group, Item, KeyAction, Listing } from './listing.ts';
import { cut, type Seg } from './table.ts';
import type { WorkLine } from './workview.ts';

const g = (t: string): Seg => ({ t, c: 'gray' });
const dim = (t: string): Seg => ({ t, c: 'darkgray' });
const gap: Seg = { t: '', c: 'gray' };
const key = (k: string, label: string, command: string, run = false): KeyAction => ({ key: k, label, command, ...(run ? { run: true } : {}) });
const some = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const quoted = (p: string): string => (/\s/.test(p) ? `"${p}"` : p);
/** Titles are other people's text: shown on one line, never acted on. */
const clean = (t: string): string => t.replace(/[\u0000-\u001f\u007f]/g, ' ');

export function projectsListing(s: StatusView, tasks: ReadonlyMap<string, string[] | null>): Listing {
  const items = s.projects.map((p): Item & { group: 'failed' | 'running' | 'stopped' } => {
    const e: EntryView | undefined = s.entries.find((x) => x.name === p.name);
    const running = e?.state === 'running';
    const failed = e?.state === 'lost' || (e?.state === 'exited' && e.exitCode !== 0);
    return {
      id: p.name, title: p.name, side: running ? 'running' : failed ? `failed${e?.exitCode ? `, code ${e.exitCode}` : ''}` : 'stopped', group: failed ? 'failed' : running ? 'running' : 'stopped',
      c: failed ? 'red' : running ? 'green' : 'gray',
      detail: [
        { t: stateText(e), c: failed ? 'red' : running ? 'green' : 'gray' },
        ...(e?.note ? [{ t: e.note, c: 'yellow' as Color }] : []),
        g(`Folder   ${p.dir}`),
        g(`Git      ${p.gitChanged ? some(p.gitChanged, 'changed file') : 'no changes'}`),
        ...(tasks.get(p.name)?.length ? [g(`Tasks    ${tasks.get(p.name)!.join(', ')}`)] : []),
        ...(e?.tail.length ? [gap, dim('Latest output'), ...e.tail.slice(-12).map(dim)] : []),
      ],
      actions: [
        key('o', 'open', `tab ${p.name}`, true),
        ...(running ? [key('s', 'stop', `stop ${p.name}`), key('r', 'restart', `restart ${p.name}`, true)] : [key('s', 'start', `start ${p.name}`, true)]),
        key('b', 'rebuild', `rebuild ${p.name}`), key('l', 'logs', `logs ${p.name}`, true),
      ],
    };
  });
  const group = (is: 'failed' | 'running' | 'stopped', title: string, c: Color): Group => ({ title, c, items: items.filter((i) => i.group === is) });
  const n = (is: string): number => items.filter((i) => i.group === is).length;
  return {
    top: { t: `${n('running')} running  ·  ${n('failed')} failed  ·  ${n('stopped')} stopped`, c: n('failed') ? 'red' : n('running') ? 'green' : 'gray' },
    groups: [group('failed', 'FAILED', 'red'), group('running', 'RUNNING', 'green'), group('stopped', 'STOPPED', 'darkgray')],
    actions: [...(items.length ? [key('a', 'start all', 'start all', true)] : []), key('n', items.length ? 'find more' : 'find projects', 'setup', !items.length)],
    empty: 'Your apps and services: start them, watch their output and fix what fails. None are known here yet; finding them reads the folders and asks before it saves anything.',
  };
}

const ID = /^[\w.-]+$/;
export function tasksListing(items: readonly WorkLine[]): Listing {
  const place = (t: WorkLine): 'now' | 'next' | 'waiting' | 'done' => (t.status === 'in-progress' ? 'now' : t.status === 'blocked' || t.status === 'review' ? 'waiting' : t.status === 'done' || t.status === 'dropped' ? 'done' : 'next');
  const one = (t: WorkLine): Item => ({
    id: t.id, title: `${t.id}  ${clean(t.title)}`, ...(t.priority === undefined ? {} : { side: `P${t.priority}` }), c: t.status === 'blocked' ? 'yellow' : 'gray',
    detail: [g(`State      ${t.status}`), ...(t.priority === undefined ? [] : [g(`Priority   P${t.priority}`)]), gap,
      dim(place(t) === 'now' ? 'A session holds it. Done runs the checks and closes it only when they pass.' : place(t) === 'waiting' ? 'It waits for something. Starting it takes it up again.' : 'Starting it tells every session that this one holds it.')],
    actions: !ID.test(t.id) || place(t) === 'done' ? [] : place(t) === 'now' ? [key('d', 'done', `work done ${t.id}`), key('m', 'note', 'work note ""')]
      : [key('s', 'start', `work start ${t.id}`), key('t', 'move to top', `work move ${t.id} top`, true), key('b', 'block', `work block ${t.id} `)],
  });
  const group = (is: ReturnType<typeof place>, title: string, c: Color): Group => ({ title, c, items: items.filter((t) => place(t) === is).map(one) });
  const groups = [group('now', 'NOW', 'green'), group('next', 'NEXT', 'cyan'), group('waiting', 'WAITING', 'yellow'), group('done', 'DONE', 'darkgray')];
  const first = groups[1]!.items[0];
  return {
    top: { t: `${groups[0]!.items.length} in progress  ·  ${groups[1]!.items.length} next  ·  ${groups[2]!.items.length} waiting`, c: groups[0]!.items.length ? 'green' : 'gray' },
    groups,
    actions: [...(first?.actions.length ? [key('x', 'start the next task', `work start ${first.id}`)] : []), key('n', 'add', 'work add ""'), key('y', 'sync', 'work sync', true)],
    empty: 'The work of this repository in order: what is being done, what is next and what waits. Add an item, or read them from GitHub or a tracker with sync.',
  };
}

const JOB: Record<JobLine['state'], [string, Color]> = { running: ['running', 'green'], waiting: ['waits for a reset', 'yellow'], held: ['held back', 'yellow'], paused: ['paused', 'darkgray'], failed: ['failed', 'red'], ok: ['ok', 'gray'], new: ['not run yet', 'gray'] };
export function jobsListing(o: Overview): Listing {
  const one = (j: JobLine): Item => ({
    id: j.id, title: j.title, side: JOB[j.state][0], c: JOB[j.state][1],
    detail: [{ t: j.status, c: JOB[j.state][1] }, gap, g(`Does       ${j.what}`), g(`Next run   ${j.next}`), g(`Delivers   ${j.delivers}`), g(`Runs on    ${j.where}`), ...(j.title === j.id ? [] : [g(`Id         ${j.id}`)])],
    actions: [
      key('r', 'run now', `schedule run ${j.id}`, true), key('p', j.paused ? 'resume' : 'pause', `schedule ${j.paused ? 'resume' : 'pause'} ${j.id}`, true),
      key('e', 'change', `schedule edit ${j.id} `), ...(j.kind === 'agent' ? [key('d', 'dry run', `schedule dryrun ${j.id}`, true)] : []), key('v', 'save as template', `schedule template save ${j.id}-template --from ${j.id}`), key('c', 'copy', `schedule copy ${j.id} ${j.id}-copy`), key('u', 'undo last change', `schedule undo ${j.id}`), key('x', 'remove', `schedule remove ${j.id}`),
    ],
  });
  const of = (...is: JobLine['state'][]): Item[] => o.jobs.filter((j) => is.includes(j.state)).map(one);
  const failed = of('failed');
  return {
    top: { t: `${some(o.jobs.length, 'job')}  ·  ${of('running', 'waiting').length} working or waiting  ·  ${failed.length} failed  ·  on our platform ${o.platform.used} of ${o.platform.cap}`, c: failed.length ? 'red' : 'gray' },
    groups: [{ title: 'FAILED', c: 'red', items: failed }, { title: 'WORKING', c: 'green', items: of('running', 'waiting') }, { title: 'READY', c: 'darkgray', items: of('ok', 'new', 'held') }, { title: 'PAUSED', c: 'darkgray', items: of('paused') }],
    actions: [key('t', 'from a template', 'schedule template list', true), key('n', 'new', 'schedule add my-job --agent any --prompt "" --budget 2 --at "daily 02:00"'), key('b', 'new report', 'schedule add my-report --briefing --prompt "" --at "weekdays 09:00"')],
    empty: 'A scheduled job is an agent or a check that works by itself: every night, every week, or when something happens. A template has the settings ready: press t, or type schedule template list --for marketing for one department.',
  };
}

const LETTER: Record<string, string> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed', U: 'unmerged' };
/** `diff` gives the lines of a file's change once they were read. */
export function changesListing(d: GitData, diff: (path: string, kind: 'staged' | 'changed' | 'new') => readonly string[] | undefined): Listing {
  const s = d.status;
  const lines = (path: string, kind: 'staged' | 'changed' | 'new'): Seg[] => {
    const read = diff(path, kind);
    if (!read) return [dim('Reading the change…')];
    return read.length ? read.map((t) => ({ t, c: kind === 'new' ? 'gray' : t.startsWith('@@') ? 'cyan' : t.startsWith('+') ? 'green' : t.startsWith('-') ? 'red' : 'gray' })) : [dim('Git shows no change in its text.')];
  };
  const one = (path: string, side: string, c: Color, kind: 'staged' | 'changed' | 'new', actions: KeyAction[], shown = path): Item => ({ id: `${kind}:${path}`, title: shown, side, c, raw: true, detail: lines(path, kind), actions });
  const view = (p: string): KeyAction => key('v', 'whole diff', `git diff ${quoted(p)}`, true);
  const n = s.conflicted.length + s.staged.length + s.unstaged.length + s.untracked.length;
  const sync = s.upstream ? `${s.ahead} to push, ${s.behind} to pull` : 'never pushed';
  return {
    top: { t: `${s.detached ? `detached at ${s.head.slice(0, 8)}` : s.branch}  ·  ${sync}  ·  ${n ? some(n, 'changed file') : 'nothing changed'}${s.operation ? `  ·  a ${s.operation} is in progress: finish or abort it first` : ''}`, c: s.conflicted.length || s.operation ? 'red' : s.ahead || s.behind ? 'yellow' : 'green' },
    groups: [
      { title: 'IN CONFLICT', c: 'red', items: s.conflicted.map((p) => one(p, 'conflict', 'red', 'changed', [key('e', 'resolve', `git conflict ${quoted(p)}`, true), view(p)])) },
      { title: 'READY TO COMMIT', c: 'green', items: s.staged.map((f) => one(f.path, LETTER[f.code] ?? f.code, 'green', 'staged', [key('u', 'unstage', `git unstage ${quoted(f.path)}`, true), view(f.path)], f.from ? `${f.from} -> ${f.path}` : f.path)) },
      { title: 'CHANGED', c: 'yellow', items: s.unstaged.map((f) => one(f.path, LETTER[f.code] ?? f.code, 'gray', 'changed', [key('s', 'stage', `git stage ${quoted(f.path)}`, true), view(f.path)])) },
      { title: 'NEW', c: 'darkgray', items: s.untracked.map((p) => one(p, 'new', 'gray', 'new', [key('s', 'stage', `git stage ${quoted(p)}`, true)])) },
    ],
    actions: [
      ...(n ? [key('a', 'stage all', 'git stage .', true), key('c', 'commit', 'git commit -m ""')] : []),
      key('p', 'push', 'git push'), key('l', 'pull', 'git pull'),
    ],
    empty: s.stashes ? `Nothing has changed since the last commit. ${some(s.stashes, 'stash', 'stashes')} can be brought back with git stash pop.` : 'What you changed since the last commit, file by file, ready to commit and push. Nothing has changed.',
  };
}

const CHECKS: Record<string, [string, Color]> = { pass: ['checks pass', 'green'], fail: ['checks fail', 'red'], pending: ['checks run', 'yellow'], none: ['no checks', 'darkgray'] };
const REVIEW: Record<string, string> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes asked', REVIEW_REQUIRED: 'waits for a review' };
export function pullsListing(d: GitData): Listing {
  const pulls = d.pulls ?? [];
  const news = new Map((d.updates ?? []).map((u) => [u.number, u.text]));
  const one = (p: (typeof pulls)[number]): Item => {
    const [text, c] = CHECKS[p.checks ?? 'none'] ?? CHECKS.none!;
    const n = p.number;
    return {
      id: `#${n}`, title: `#${n}  ${clean(p.title)}`, side: p.isDraft ? 'draft' : text, c: p.checks === 'fail' ? 'red' : 'gray',
      detail: [{ t: text, c }, g(`Review   ${REVIEW[p.review ?? ''] ?? 'none asked'}`), g(`Branch   ${p.headRefName}`), ...(p.isDraft ? [g('It is a draft.')] : []), ...(news.has(n) ? [gap, { t: `New: ${news.get(n)}`, c: 'yellow' as Color }] : [])],
      actions: [key('v', 'view', `pr view ${n}`, true), key('k', p.checks === 'fail' ? 'why it fails' : 'checks', `pr checks ${n}${p.checks === 'fail' ? ' --failed' : ''}`, true), key('t', 'test it', `qa pr ${n}`), key('a', 'approve', `pr review ${n} --approve`), key('m', 'comment', `pr comment ${n} -m ""`)],
    };
  };
  const bad = (p: (typeof pulls)[number]): boolean => p.checks === 'fail' || p.review === 'CHANGES_REQUESTED';
  const issues = (d.issues ?? []).map((i): Item => ({ id: `issue ${i.number}`, title: `#${i.number}  ${clean(i.title)}`, detail: [g('An open issue assigned to you.')], actions: [key('v', 'view', `issue view ${i.number}`, true), key('m', 'comment', `issue comment ${i.number} -m ""`), key('x', 'close', `issue close ${i.number}`)] }));
  return {
    top: { t: `${some(pulls.length, 'open pull request')}  ·  ${pulls.filter(bad).length} to fix  ·  ${some(issues.length, 'issue')} assigned to you`, c: pulls.some(bad) ? 'red' : 'green' },
    groups: [{ title: 'TO FIX', c: 'red', items: pulls.filter(bad).map(one) }, { title: 'OPEN', c: 'green', items: pulls.filter((p) => !bad(p)).map(one) }, { title: 'YOUR ISSUES', c: 'cyan', items: issues }],
    actions: [key('n', 'open one', 'pr create'), ...(d.updates?.length ? [key('s', 'mark seen', 'pr updates', true)] : [])],
    empty: 'Pull requests with their checks and reviews, and the issues assigned to you. None are open; push a branch and open one from it.',
  };
}

export function peopleListing(people: readonly Employee[], units: readonly Department[]): Listing {
  const active = people.filter((e) => e.status !== 'offboarded');
  const name = (id: string | undefined): string => people.find((e) => e.id === id)?.id ?? 'none';
  const one = (e: Employee, unit: Department | undefined): Item => ({
    id: e.id, title: e.id, side: e.position, ...(e.status === 'offboarding' ? { c: 'yellow' as Color } : {}),
    detail: [
      g(`Position     ${e.position || 'not set'}`), g(`Department   ${unit?.name ?? e.department}${unit?.lead === e.id ? ', which they lead' : ''}`), g(`Manager      ${name(e.manager)}`), g(`GitHub       ${e.login}`), g(`Email        ${e.email}`),
      g(`May          ${e.authority.replace(/_/g, ' ')}`), ...(e.status === 'active' ? [] : [{ t: `Status       ${e.status}`, c: 'yellow' as Color }]),
    ],
    actions: [key('v', 'view', `company people show ${e.id}`, true), key('m', 'move', `company people move ${e.id} --department  --as me`), key('l', 'make lead', `company department lead ${unit?.id ?? e.department} ${e.id} --as me`), key('x', 'offboard', `company people offboard ${e.id} --as me`)],
  });
  const groups = units.map((u): Group => ({ title: `${u.name.toUpperCase()}${u.lead ? ` · led by ${u.lead}` : ''}`, c: 'cyan', items: active.filter((e) => u.people.some((p) => p.id === e.id)).map((e) => one(e, u)) }));
  const empty = units.filter((u) => !u.people.length);
  return {
    top: { t: `${some(active.length, 'person', 'people')} in ${some(units.length, 'department')}${empty.length ? `  ·  nobody in ${empty.map((u) => u.name).join(', ')}` : ''}`, c: 'gray' },
    groups,
    actions: [key('n', 'invite', 'company people invite  --org  --department  --position  --as me'), key('d', 'add department', 'company department add "" --as me'), key('y', 'read from GitHub', 'company people sync --org  --department  --position  --as me')],
    empty: 'Who works at the company, in which department, and what each may do. The first person is added by setup, which reads who you are from GitHub.',
  };
}

export function decisionsListing(all: readonly (Decision & { state: string })[]): Listing {
  const one = (d: Decision & { state: string }): Item => ({
    id: d.id, title: `${d.id}  ${clean(d.title)}`, side: d.action, c: d.state === 'stale' ? 'yellow' : 'gray',
    detail: [
      g(`State      ${d.state === 'stale' ? 'stale: the file it approved changed since' : d.state}`), g(`Kind       ${d.action}`), g(`Proposed   by ${d.proposedBy}, ${d.proposedAt.slice(0, 10)}`), ...(d.artifact ? [g(`About      ${d.artifact}`)] : []),
      ...(d.rejection ? [g(`Rejected   by ${d.rejection.by}: ${clean(d.rejection.reason)}`)] : []),
    ],
    actions: [key('v', 'view', `company decision show ${d.id}`, true), ...(d.state === 'proposed' || d.state === 'stale' ? [key('a', 'approve', `company decision approve ${d.id} --reason "" --as me`), key('x', 'reject', `company decision reject ${d.id} --reason "" --as me`)] : [])],
  });
  const of = (...is: string[]): Item[] => all.filter((d) => is.includes(d.state)).map(one).reverse();
  const waits = of('proposed', 'stale');
  return {
    top: { t: `${waits.length} waiting for an answer  ·  ${of('approved').length} approved`, c: waits.length ? 'yellow' : 'gray' },
    groups: [{ title: 'WAITING', c: 'yellow', items: waits }, { title: 'APPROVED', c: 'green', items: of('approved') }, { title: 'CLOSED', c: 'darkgray', items: of('rejected', 'superseded') }],
    actions: [key('n', 'propose', 'company decision propose "" --action other --as me')],
    empty: 'What the company decided, by whom and why: a hire, a budget, a policy. A person approves; the one who proposed it does not.',
  };
}

export function assistantsListing(roles: readonly RoleRow[]): Listing {
  const one = (r: RoleRow): Item => ({
    id: r.name, title: r.title, side: r.state === 'needs' ? 'needs setup' : r.state, c: r.state === 'on' ? 'green' : r.state === 'needs' ? 'yellow' : 'gray',
    detail: [
      g(r.description), gap, g(`Runs       ${r.cadence}${r.events.length ? `, and on ${r.events.join(', ')}` : ''}`), ...(r.needs.length ? [{ t: `Needs      ${r.needs.join(', ')}`, c: 'yellow' as Color }] : []), ...(r.behind ? [{ t: r.behind, c: 'yellow' as Color }] : []),
    ],
    actions: [
      ...(r.state === 'on' ? [key('r', 'run now', `role run ${r.name}`)] : r.state === 'needs' ? [key('s', 'set up', `role on ${r.name} --connect`)] : [key('s', 'turn on', `role on ${r.name}`)]),
      key('v', 'view', `role show ${r.name}`, true), ...(r.state === 'on' ? [key('x', 'turn off', `role off ${r.name}`)] : []),
    ],
  });
  const of = (is: RoleRow['state']): Item[] => roles.filter((r) => r.state === is).map(one);
  return {
    top: { t: `${of('on').length} on  ·  ${of('needs').length} need something  ·  ${of('off').length} off`, c: of('needs').length ? 'yellow' : 'gray' },
    groups: [{ title: 'ON', c: 'green', items: of('on') }, { title: 'NEEDS SETUP', c: 'yellow', items: of('needs') }, { title: 'OFF', c: 'darkgray', items: of('off') }],
    actions: [key('u', 'pick for my company', 'role setup')],
    empty: 'Assistants read what you connect and tell you what they find, in the Inbox. None act on their own.',
  };
}

const ABOUT: Record<(typeof CONFIG_KEYS)[number], string> = {
  defaultProjects: 'The projects start runs when no name is given.',
  autoStart: 'The projects started by up, and when the console opens if the next setting allows it.',
  autoStartOnOpen: 'Whether opening the console starts them.',
  checkCommand: 'The one command check runs in this folder, such as npm test.',
  projectPrefix: 'A beginning every folder name shares, left out of the project names.',
  autoDash: 'Whether the live screen opens after start.',
  graceMs: 'How long a project may take to stop by itself before it is ended, in milliseconds.',
  staleDays: 'After how many days a stopped project\'s output is cleaned up.',
  agent: 'The coding agent a request goes to by default.',
};
export function settingsListing(all: Record<string, unknown>): Listing {
  const shown = (v: unknown): string => (Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const has = (v: unknown): boolean => v !== undefined && v !== null && !(Array.isArray(v) && !v.length);
  const one = (id: string, v: unknown, about: string): Item => ({
    id, title: id, side: has(v) ? cut(shown(v), 18) : 'not set', c: has(v) ? 'green' : 'gray',
    detail: [g(about), gap, g(`Now   ${has(v) ? shown(v) : 'not set'}`)],
    actions: [key('e', 'change', `config set ${id} ${has(v) && typeof v !== 'object' ? shown(v) : ''}`), ...(has(v) ? [key('x', 'clear', `config unset ${id}`)] : [])],
  });
  const keys = CONFIG_KEYS.map((k) => one(k, all[k], ABOUT[k]));
  const per = (['reloadKeys', 'startOptions'] as const).flatMap((f) => Object.entries((all[f] as Record<string, unknown> | undefined) ?? {}).map(([p, v]) => one(`${f}.${p}`, v, f === 'reloadKeys' ? `The keys that reload ${p}.` : `What ${p} is started with.`)));
  const set = keys.filter((i) => i.side !== 'not set').length;
  return {
    top: { t: `${set} of ${keys.length} workspace settings set`, c: 'gray' },
    groups: [{ title: 'WORKSPACE', c: 'cyan', items: keys }, { title: 'PER PROJECT', c: 'cyan', items: per }],
    actions: [],
    empty: 'How this workspace behaves.',
  };
}

const money = (n: number): string => `$${n.toFixed(2)}`;
/** What each assistant spent this month against its budget, with its latest runs. */
export function spendingListing(spend: readonly RoleSpend[], runs: readonly RunLog[], title: (role: string) => string): Listing {
  const one = (s: RoleSpend): Item => {
    const over = s.budget > 0 && s.spent >= s.budget, mine = runs.filter((r) => r.role === s.role).slice(0, 8);
    return {
      id: s.role, title: title(s.role), side: s.budget > 0 ? `${money(s.spent)} of ${money(s.budget)}` : money(s.spent), c: over ? 'red' : s.failed ? 'yellow' : 'gray',
      detail: [
        { t: over ? 'Its budget for the month is used, so it does not run again before the next.' : s.budget > 0 ? `${money(Math.max(0, s.budget - s.spent))} left this month.` : 'No monthly budget is set.', c: over ? 'red' : 'gray' },
        g(`Runs   ${s.runs}: ${s.ok} finished, ${s.failed} failed, ${s.refused} refused`),
        ...(mine.length ? [gap, dim('Latest runs'), ...mine.map((r): Seg => ({ t: `${new Date(r.at).toISOString().slice(5, 16).replace('T', ' ')}  ${r.outcome}  ${money(r.spent || 0)}${r.reason ? `  ${clean(r.reason)}` : `  ${some(r.findings, 'finding')}`}`, c: r.outcome === 'ok' ? 'gray' : 'yellow' }))] : []),
      ],
      actions: [key('v', 'view', `role show ${s.role}`, true), key('r', 'run now', `role run ${s.role}`)],
    };
  };
  const used = spend.filter((s) => s.runs > 0), total = used.reduce((n, s) => n + s.spent, 0);
  return {
    top: { t: `${money(total)} spent this month by ${some(used.length, 'assistant')}`, c: used.some((s) => s.budget > 0 && s.spent >= s.budget) ? 'red' : 'gray' },
    groups: [{ title: 'RAN THIS MONTH', c: 'green', items: used.map(one) }, { title: 'DID NOT RUN', c: 'darkgray', items: spend.filter((s) => s.runs === 0).map(one) }],
    actions: [],
    empty: 'What each assistant spent this month against its budget, and how its runs ended.',
  };
}
