/** `onecrew schedule`: list, add, run and install the repository's scheduled jobs. */
import { placesChosen, resultsHere } from '../results/here.ts';
import { spawnSync } from 'node:child_process';
import { NPM_PACKAGE } from '../npm-package.ts';
import { hostname } from 'node:os';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { repoRoot } from '../repo/api.ts';
import { loadOptions } from '../standards/options.ts';
import { storeFor } from '../work/brief.ts';
import { WORKFLOW_FILE, workflow } from './export.ts';
import { applyInstall, applyUninstall, installed, planHere } from './install.ts';
import type { InstallPlan } from './install.ts';
import { TRUSTED_LICENSE_KEYS } from '../modules/keys.ts';
import { deviceId } from '../modules/device.ts';
import { LicenseManager } from '../modules/license-store.ts';
import { dataHome } from '../paths.ts';
import { assertWithinCap, onPlatform, platformCap, PLATFORM_RUNNER } from './caps.ts';
import { PaneStore } from '../agentpane/sessions.ts';
import { answerAsk, askFile } from '../agentpane/permit.ts';
import { describeSources, list } from './sources.ts';
import { STAGES } from '../routing/kinds.ts';
import { parseRoutes, showRoutes } from '../routing/route.ts';
import { sameDepartment, standardOf } from '../company/department-list.ts';
import { argsOf, freeId, whoHere } from './book.ts';
import { changes, noteChanges, seenOf, undo } from './change.ts';
import { approveReady, hideReady, library, ready, saveReady, startFrom } from './shared.ts';
import { BUILT_IN, findTemplate, listTemplates, removeTemplate, saveTemplate, templateOf } from './templates.ts';
import { serve } from './serve.ts';
import { relayOut } from '../roles/relay.ts';
import { RoleStore } from '../roles/store.ts';
import { NOTIFY, markRead, readNotices } from './notify.ts';
import { acceptRecommended, decide, dryRun, open, readDryRun } from './dryrun.ts';
import { realSeams } from './agent-job.ts';
import { finish, POWER, requestCancel, type Power } from './finish.ts';
import { history, lastRuns, readSchedule, runJob, SCHEDULE_FILE, stateDir, tick, writeSchedule } from './run.ts';
import type { RunRecord } from './run.ts';
import { jobAudit, jobUsage, renderJobAudit, renderJobUsage } from './usage.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import { LedgerStore } from '../ledger/store.ts';
import type { UsageRecord } from '../ledger/record.ts';
import { CHECKS, nextSlot, parseCadence, resting, scheduleWarnings, sharedServerProblems, validate } from './schedule.ts';
import { runnerName, sharedDir } from '../shared-host.ts';
import type { Job } from './schedule.ts';
import type { PlatformCall } from './platform.ts';

export const USAGE = `onecrew schedule                         the jobs, when each last ran and runs next, and whether this computer runs them
onecrew schedule add <id> --check <name> --at "<when>"      a check: ${Object.keys(CHECKS).join(', ')}
onecrew schedule add <id> --cases tag:smoke [--on staging] --at "daily 02:00"   QA cases (onecrew qa), on an environment with --on; --fixes instead of --cases runs those of the issues that new commits refer to, and says the result on each issue; --pulls tests every open pull request at its newest commit
onecrew schedule add <id> --run "<command>" --at "<when>"   your own command (a non-zero exit is a finding)
onecrew schedule add <id> --agent <name> <source>... --budget <usd> --at "<when>" [--mode report|propose|branch|push] [--target <branch>] [--unchecked] [--max-files 10]
                     [--task <your task for a template>] [--repo <owner/name|url|path>] [--also <repo>,<repo>] [--after <job>,<job>] [--notify always|findings|failure|never] [--desktop] [--quiet "weekdays 09:00-17:00"] [--session <id>] [--context <text|file>] [--fix-attempts 0-5] [--touches <path>,<path>] [--template <name>] [--save-as <name> [--scope repo|user]]
                     [--account <id>] [--model <name>] [--verify "<command>"]
                     [--plan-with <routes>] [--implement-with <routes>] [--review-with <routes>] [--fallback <routes>]
                     [--autonomy ask|guarded|autonomous] [--auto-approve] [--approval-wait <minutes>]
  an agent in a separate worktree; report keeps nothing, propose opens a draft pull request, branch pushes a branch, push goes straight to --target (any branch, never forced)
  every kept change has a change record in .changes/; the checks run first unless --unchecked, which skips the checks and the git hooks and says so in the record, the commit and the summary (secrets, protected paths and the file limit are never skipped)
  <route> is provider:model@account, every part optional. A model is a name (opus, gpt-5) or a tier that any provider answers to: light, standard, heavy. heavy   codex:standard   claude:opus@main   @work   gemini
  --repo: work on a fresh clone of a GitHub repository (owner/name or URL) or on a local clone, not this repository   --also: other repositories the job may change; each is delivered as its own branch or draft pull request
  --after: run only once those jobs' last runs ended well   --touches: paths this job works on; a job whose paths overlap waits while the other runs or waits for a reset
  jobs of one repository share a board: each job reads what the others did and decided, and a direct push over files another job changed lately goes to a branch instead
  <routes> is one or more routes in the order to try, separated by |: opus@one|opus@two|gemini:pro@g1
                     at a usage limit the next route takes over (another account, or another provider); when all are at their limit the run waits for the first reset and continues by itself
                     a plan or review stage only reads; with no route a stage picks the best account with room, and moves to the next one at a limit
  <source> (one or more, mixed): --from-check <name> (find and fix)  --issue 12,15 (GitHub issues)  --item W-3,W-4 (work items)
                     --file TODO.md,docs/plan.md (documents in the repository)  --prompt "<your instruction>"
  <when>: hourly | every 30m | every 6h | daily 02:00 | weekdays 09:00 | weekly mon 08:00 | monthly 1 03:00 (local time)
  --no-item: record findings without filing a work item    --timeout <minutes> [30]    --runner <name>: only that runner runs it
onecrew schedule default-runner <name|off>   the one runner that runs jobs naming no runner; without it, every runner that serves the schedule runs them
onecrew schedule check                    is the schedule file valid, and would a job run on more than one runner
onecrew schedule remove|pause|resume <id>...   one job or several; pause --until 2027-01-05 starts it again by itself that day
onecrew schedule add <id> --briefing --prompt "<what the report is about>" --at "<when>"   a report from what you may read; it changes nothing
onecrew schedule copy <id> <new id>       the same job again, paused until you resume it
onecrew schedule undo <id>                put a job back as it was before its last change; schedule changes [<id>] lists the changes
  every job: --title "<name>"   --missed once|skip (a run whose time passed while the computer was off: run it once when it is back, or wait for the next time)   edit: none takes a setting away, as in --model none
onecrew schedule run [<id> ...]           run now, whether due or not (no id: every job)
onecrew schedule tick                     run what is due; what the system scheduler calls every 15 minutes
onecrew schedule serve [--runner <name>] [--every <seconds>]   keep running what is due, on a computer or server you control: no limit on jobs. --runner names this machine; give a job --runner <name> so only that machine runs it, or set a default runner for the jobs that name none. --relay <folder> writes this runner's role results to a folder your own computer also reaches, after each round that ran a job; onecrew role relay <folder> there reads them
onecrew schedule template use <name> [--answer <question>=<answer>]... [--at "<when>"] [--repo <owner/name>] [--id <id>]   start a ready-made job; template list --for marketing shows those of one department
onecrew schedule template share <name> [--with everyone|<department>]   share one of your own, or approve one that waits; template hide|unhide <name> for a built-in one
onecrew schedule template list|show <name>|save <name> --from <job> [--scope repo|user]|delete <name> [--scope repo|user]   job settings kept for reuse; add --template <name>
onecrew schedule finish [<job>...] [--then shutdown|sleep|hibernate] [--countdown 60] [--deadline 24]   run those jobs (or all) until every one is done, waiting through usage limits, then optionally power down
onecrew schedule cancel-power             stop a power-down that is counting down
onecrew schedule edit <id> [anything add takes]   change a job: only what you name changes
onecrew schedule dryrun <job>             the agent reads the work, changes nothing, and lists what it would need a person for, with options
onecrew schedule decisions [<job>]       the open decisions; schedule decide <job> <decision> <number|words> answers one, --recommended takes the agent's picks
onecrew schedule notices [--clear]   what jobs told you: finished, failed or parked; --clear marks them read
onecrew schedule audit [--days N]    every job run: what it changed, where the change went (branch or draft pull request), its checks and change record
onecrew schedule results <id> [<place>,...|none]   where the result of each run goes: inbox, github:<owner/name>, drive:<folder>, slack, teams, telegram, whatsapp, discord; always sends it also when it found nothing
onecrew schedule usage [--days N]    per job: runs by outcome, where they ran, which accounts and what they cost (reported and estimated apart)
onecrew schedule approvals                steps of unattended agent jobs waiting for a yes or no
onecrew schedule approve <session> yes|no   answer one of them (a step nobody answers in time is refused)
onecrew schedule history [n]              the last runs and what they found
onecrew schedule history --show <n>       one run in full: what started it, what it did, what it cost, what is left for you (1 is the latest)
onecrew schedule install [--print]        run due jobs every 15 minutes without a terminal (Task Scheduler, launchd, systemd or cron)
onecrew schedule uninstall [--print]
onecrew schedule platform [--yes]         show what our platform would hold for this repository (the jobs with --runner platform), and send it with --yes; what they did, on any of your computers: onecrew runs platform
onecrew schedule export github [--print]  the same jobs as a GitHub Actions workflow, for when this computer is often off
A finding files one work item per job (or adds to the open one): onecrew next shows it.`;

export interface ScheduleIO {
  out: (text: string) => void;
  /** The onecrew command line: [node, bin/onecrew.js]. */
  onecrew: string[];
  json?: boolean;
  now?: () => number;
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** The account's part of our platform; this computer's sign-in when absent. */
  platform?: PlatformCall;
  /** The usage records `schedule usage` reads; the machine's ledger when absent. A test supplies its own. */
  usage?: () => Promise<UsageRecord[]>;
}

class Usage extends Error {}

const originOf = (root: string): string => spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8', windowsHide: true }).stdout?.trim() ?? '';

/** What the license on this machine says; a license can raise the number of platform automations. */
function licenseCheck(io: { home?: string }): ReturnType<LicenseManager['check']> | undefined {
  try { const home = io.home ?? dataHome(); return new LicenseManager({ keyring: TRUSTED_LICENSE_KEYS, deviceId: deviceId(home), home }).check(); } catch { return undefined; }
}

/** Problems that only a shared server has: jobs that, with every person serving the schedule, would run for nobody. */
const sharedProblems = (schedule: Parameters<typeof sharedServerProblems>[0], runner: string): string[] =>
  sharedDir() ? sharedServerProblems(schedule, runner, runnerName(hostname(), null, false)) : [];

const when = (t: number | undefined) => (t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) throw new Usage(`${name} needs a value`);
  return v;
}

const plan = (root: string, io: ScheduleIO): InstallPlan => planHere(root, { ...(io.home ? { home: io.home } : {}), node: io.onecrew[0] ?? process.execPath, entry: io.onecrew[1] ?? '' });

/** Appends timestamped lines to a log, keeping it under about a megabyte. */
function logTo(file: string, now: () => number): (text: string) => void {
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file) && statSync(file).size > 1_000_000) writeFileSync(file, readFileSync(file, 'utf8').slice(-500_000));
  return (text) => appendFileSync(file, `${new Date(now()).toISOString()} ${text}\n`);
}

function showPlan(p: InstallPlan, removing: boolean): string[] {
  const out = [`${p.system}: ${p.name}`];
  for (const f of removing ? p.removeFiles.map((path) => ({ path, text: '' })) : p.files) out.push(`  ${removing ? 'remove' : 'write'} ${f.path}`);
  for (const c of removing ? p.removeCommands : p.commands) out.push(`  run   ${c.join(' ')}`);
  if (p.cronLine) out.push(`  crontab ${removing ? 'remove' : 'add'}: ${p.cronLine}`);
  return out;
}

function summary(records: RunRecord[]): string[] {
  return records.map((r) => `  ${r.outcome === 'passed' ? 'pass ' : r.outcome === 'found' ? 'FOUND' : r.outcome === 'waiting' ? 'WAIT ' : 'FAIL '} ${r.job.padEnd(18)} ${Math.round(r.ms / 1000)}s${r.item ? `   work item ${r.item}` : ''}`);
}

const CHANGES = new Set(['add', 'edit', 'copy', 'undo', 'remove', 'pause', 'resume', 'template']);
const AWAY = [['--account', 'account'], ['--model', 'model'], ['--runner', 'runner'], ['--quiet', 'quiet'], ['--timeout', 'timeoutMinutes'], ['--repo', 'repo'], ['--task', 'task']] as const;
/** The options as given, without those that take a setting away. */
const kept = (args: readonly string[]): string[] => args.filter((x, i) => !(args[i + 1] === 'none' && AWAY.some(([n]) => n === x)) && !(x === 'none' && AWAY.some(([n]) => n === args[i - 1])));
/** What every kind of job can be given: what people call it, how a missed run counts, and where it came from. `none` takes one away. */
function shared(args: string[], job: Job): Job {
  const title = flag(args, '--title'), missed = flag(args, '--missed'), made = flag(args, '--made-from'), next = { ...job };
  if (title === 'none') delete next.title; else if (title) next.title = title;
  if (missed) next.missed = missed as 'once';
  if (next.missed === 'once') delete next.missed;
  if (made === 'none') delete next.made;
  else if (made) try { next.made = JSON.parse(made) as NonNullable<Job['made']>; } catch { throw new Usage('--made-from is written by onecrew itself'); }
  for (const [name, key] of AWAY) if (flag(args, name) === 'none') delete next[key];
  return next;
}

export async function scheduleCommand(args: string[], from: string, io: ScheduleIO): Promise<number> {
  try {
    const root = CHANGES.has(args[0] ?? '') ? repoRoot(from) : undefined, before = root && readSchedule(root).jobs;
    const code = await command(args, from, io);
    if (root && before && code === 0) noteChanges(root, io.home, before, readSchedule(root).jobs, (io.now ?? Date.now)());
    return code;
  } catch (e) {
    io.out((e as Error).message);
    return e instanceof Usage ? 2 : 1;
  }
}

async function command(args: string[], from: string, io: ScheduleIO): Promise<number> {
  const root = repoRoot(from);
  const [sub = 'list', ...rest] = args;
  const now = io.now ?? Date.now;
  const store = () => storeFor(root, loadOptions(root));

  if (sub === 'help' || sub === '--help' || sub === '-h') { io.out(USAGE); return 0; }

  if (sub === 'list' || sub === 'status') {
    const schedule = readSchedule(root);
    const last = lastRuns(root, io.home);
    const p = plan(root, io);
    const on = installed(p);
    if (io.json) { io.out(JSON.stringify({ jobs: schedule.jobs, lastRun: last, installed: on, system: p.system }, null, 2)); return 0; }
    if (!schedule.jobs.length) {
      io.out(`No scheduled jobs. Add one, for example:\n  onecrew schedule add nightly-audit --check audit --at "daily 02:00"\nor from a template: onecrew schedule template list. Everything a job can do: onecrew schedule --help`);
      return 0;
    }
    for (const j of schedule.jobs) {
      const next = resting(j, new Date(now())) ? (j.until ? `paused until ${j.until}` : 'paused') : `next ${when(nextSlot(parseCadence(j.at), new Date(now())).getTime())}`;
      const what = j.check === 'command' ? `run: ${j.run}` : j.check === 'agent' ? `agent ${j.agent} (${j.mode ?? 'report'})` : j.check === 'role' ? `role ${j.role}` : j.check;
      io.out(`${(j.title && j.title !== j.id ? `${j.id} (${j.title})` : j.id).padEnd(18)} ${j.at.padEnd(18)} ${what.padEnd(22)} last ${when(last[j.id]).padEnd(22)} ${next}`);
    }
    for (const w of [...scheduleWarnings(schedule), ...sharedProblems(schedule, runnerName())]) io.out(`Warning: ${w}`);
    if (schedule.defaultRunner) io.out(`Jobs that name no runner run on ${schedule.defaultRunner}.`);
    const cap = platformCap(licenseCheck(io));
    if (onPlatform(schedule.jobs).length) io.out(`Automations on our platform: ${onPlatform(schedule.jobs).length} of ${cap}. On this computer or your own server: no limit (use --runner <name>; the name ${PLATFORM_RUNNER} is ours).`);
    io.out('');
    io.out(on ? `This computer runs them every 15 minutes (${p.system}).` : 'This computer does not run them yet: onecrew schedule install (or onecrew schedule export github).');
    return 0;
  }

  if (sub === 'platform') {
    const { sendJobs } = await import('./platform.ts');
    const call = io.platform ? { call: io.platform } : {};
    return sendJobs(readSchedule(root).jobs, originOf(root), rest.includes('--yes'), { out: io.out, ...(io.home ? { home: io.home } : {}), ...call });
  }

  if (sub === 'template') {
    const [action, name] = rest, at = { root, home: io.home ?? dataHome(), ...whoHere(root) };
    if (action === 'use') {
      const t = ready(at, name ?? ''), answers: Record<string, string> = {}, budget = flag(rest, '--budget'), title = flag(rest, '--title'), time = flag(rest, '--at'), mode = flag(rest, '--mode'), repo = flag(rest, '--repo'), agent = flag(rest, '--agent');
      rest.forEach((x, i) => { if (x === '--answer') { const [k = '', ...v] = (rest[i + 1] ?? '').split('='); answers[k] = v.join('='); } });
      const s = startFrom(t, answers, { ...(title ? { title } : {}), ...(time ? { at: time } : {}), ...(budget ? { budget: Number(budget.replace('$', '')) } : {}), ...(mode ? { mode } : {}) });
      return command(['add', flag(rest, '--id') ?? freeId(readSchedule(root).jobs.map((j) => j.id), t.name), ...argsOf({ ...s, ...(repo ? { repo } : {}), ...(agent ? { agent } : {}) })], from, io);
    }
    if (action === 'share') {
      const t = library(at).find((x) => x.name === name && x.from === 'mine');
      io.out(t ? saveReady(at, t, flag(rest, '--with') ?? 'everyone') : approveReady(at, name ?? ''));
      return 0;
    }
    if (action === 'hide' || action === 'unhide') { io.out(hideReady(at, name ?? '', action === 'hide')); return 0; }
    const scope = flag(rest, '--scope') === 'user' ? 'user' : 'repo';
    if (action === 'list' || action === undefined) {
      const all = listTemplates(root, io.home);
      if (io.json) { io.out(JSON.stringify(all, null, 2)); return 0; }
      for (const t of all) io.out(`${t.name.padEnd(22)} ${t.scope.padEnd(9)} ${t.template.description ?? ''}`);
      const dept = flag(rest, '--for');
      io.out('');
      for (const t of library(at).filter((x) => !x.hidden && (x.from !== 'built-in' || !(x.name in BUILT_IN)) && (!dept || !x.departments.length || x.departments.some((d) => sameDepartment(d, dept))))) io.out(`${t.name.padEnd(22)} ${(t.departments.map((d) => standardOf(d)?.name ?? d).join(', ') || 'Everyone').slice(0, 34).padEnd(35)} ${t.title}: ${t.gives}`);
      io.out('Start one of these: onecrew schedule template use <name> [--answer <question>=<answer>]. Its questions: onecrew schedule template show <name>');
      io.out('Use one of the first list: onecrew schedule add <id> --template <name> --at "<when>" [anything to change]');
      return 0;
    }
    if (action === 'show') {
      const t = name ? findTemplate(root, name, io.home) : undefined;
      const r = library(at).find((x) => x.name === name);
      if (r && (!t || t.scope === 'built-in')) {
        if (io.json) { io.out(JSON.stringify(r, null, 2)); return 0; }
        io.out([
          `${r.title}: ${r.gives}`, ...r.sample.map((l) => `  ${l}`), `Runs ${r.at}${r.budget ? `, at most $${r.budget} a run` : ''}${r.needs.length ? `, needs ${r.needs.join(' and ')}` : ''}.`,
          ...r.questions.map((q) => `  --answer ${q.name}=...  ${q.label}${q.optional ? ' (optional)' : ''}${q.value ?? q.example ? `, such as ${q.value ?? q.example}` : ''}${q.options ? `: ${q.options.join(', ')}` : ''}`), ...(r.task ? ['', r.task] : []),
        ].join('\n'));
        return 0;
      }
      if (!t) throw new Usage(`no template named ${name ?? '(none given)'}`);
      io.out(JSON.stringify(t.template, null, 2));
      return 0;
    }
    if (action === 'save') {
      const from = flag(rest, '--from');
      const job = from ? readSchedule(root).jobs.find((j) => j.id === from) : undefined;
      if (!name || !job) throw new Usage('usage: onecrew schedule template save <name> --from <job> [--scope repo|user] [--description "<text>"]');
      const file = saveTemplate(root, name, templateOf(job, flag(rest, '--description')), scope, io.home);
      io.out(`Saved template ${name} (${scope}): ${file}`);
      return 0;
    }
    if (action === 'delete') {
      if (!name || !removeTemplate(root, name, scope, io.home)) throw new Usage(`no ${scope} template named ${name ?? '(none given)'}; built-in templates cannot be deleted`);
      io.out(`Deleted template ${name} (${scope}).`);
      return 0;
    }
    throw new Usage('usage: onecrew schedule template list|show <name>|use <name>|share <name>|hide <name>|save <name> --from <job>|delete <name>');
  }

  if (sub === 'add' || sub === 'edit') {
    const given = rest.slice();
    rest.splice(0, rest.length, ...kept(rest));
    const editing = sub === 'edit';
    const id = rest[0];
    if (!id || id.startsWith('--')) throw new Usage(`usage: onecrew schedule ${editing ? 'edit <id> [anything add takes]' : 'add <id> ...'}`);
    const existingJob = readSchedule(root).jobs.find((j) => j.id === id);
    if (editing && !existingJob) throw new Usage(`no job named ${id}. Jobs: ${readSchedule(root).jobs.map((j) => j.id).join(', ') || 'none'}`);
    const seen = flag(rest, '--seen');
    if (editing && seen && seen !== seenOf(existingJob!)) throw new Error(`${existingJob!.title ?? id} was changed since you opened it. Look at it again, then make your change.`);
    if (editing && existingJob!.check !== 'agent') {
      const was = existingJob!, amount = flag(rest, '--budget'), limit = flag(rest, '--timeout'), named = flag(rest, '--check'), line = flag(rest, '--run'), cases = flag(rest, '--cases'), prompt = flag(rest, '--prompt');
      if ((line && was.check !== 'command') || (cases && !was.cases) || (prompt && was.check !== 'briefing') || (named && !(was.check in CHECKS)) || flag(rest, '--agent')) throw new Usage(`${id} is another kind of job. Add a new one for that, and remove this one`);
      const next = shared(given, { ...was, ...(flag(rest, '--at') ? { at: flag(rest, '--at')! } : {}), ...(flag(rest, '--runner') ? { runner: flag(rest, '--runner')! } : {}), ...(named ? { check: named as Job['check'] } : {}), ...(line ? { run: line } : {}), ...(cases ? { cases } : {}), ...(prompt ? { prompt } : {}), ...(amount ? { budgetUsd: Number(amount.replace('$', '')) } : {}), ...(limit ? { timeoutMinutes: Number(limit) } : {}) });
      const jobs = readSchedule(root).jobs.map((j) => (j.id === id ? next : j)), changed = validate({ version: 1, jobs });
      if (!changed.ok) throw new Usage(changed.problems.join('; '));
      writeSchedule(root, { ...readSchedule(root), jobs });
      io.out(`Updated ${id}.`);
      return 0;
    }
    const check = flag(rest, '--check');
    const run = flag(rest, '--run');
    const at = flag(rest, '--at') ?? (editing ? existingJob?.at : undefined);
    if (!at) throw new Usage('--at is required, e.g. --at "daily 02:00"');
    const templateName = flag(rest, '--template');
    const tmpl = templateName ? findTemplate(root, templateName, io.home) : undefined;
    if (templateName && !tmpl) throw new Usage(`no template named ${templateName}. Templates: ${listTemplates(root, io.home).map((t) => t.name).join(', ')}`);
    const baseT = editing ? templateOf(existingJob!) : tmpl?.template;
    const agent = flag(rest, '--agent') ?? (baseT?.check === 'agent' ? baseT.agent : undefined);
    if (agent) {
      const fromCheck = flag(rest, '--from-check');
      const item = flag(rest, '--item');
      const issueA = flag(rest, '--issue');
      const filesA = flag(rest, '--file');
      const promptA = flag(rest, '--prompt');
      const budget = flag(rest, '--budget');
      const mode = flag(rest, '--mode');
      const targetA = flag(rest, '--target');
      const maxFiles = flag(rest, '--max-files');
      const timeoutA = flag(rest, '--timeout');
      const agentRunner = flag(rest, '--runner');
      const autonomy = flag(rest, '--autonomy');
      const accountA = flag(rest, '--account');
      const modelA = flag(rest, '--model');
      const verifyA = flag(rest, '--verify');
      const afterA = flag(rest, '--after');
      const notifyA = flag(rest, '--notify');
      if (notifyA !== undefined && !(NOTIFY as readonly string[]).includes(notifyA)) throw new Usage(`--notify is ${NOTIFY.join(', ')}`);
      const quietA = flag(rest, '--quiet');
      const sessionA = flag(rest, '--session');
      const contextA = flag(rest, '--context');
      const fixA = flag(rest, '--fix-attempts');
      const touchesA = flag(rest, '--touches');
      const repoA = flag(rest, '--repo');
      const taskA = flag(rest, '--task');
      const alsoA = flag(rest, '--also');
      const routes: NonNullable<Job['routes']> = {};
      let fallbackA: NonNullable<Job['fallback']> | undefined;
      try {
        for (const stage of STAGES) { const spec = flag(rest, `--${stage}-with`); if (spec) { const list2 = parseRoutes(spec); routes[stage] = list2.length === 1 ? list2[0]! : list2; } }
        const fb = flag(rest, '--fallback');
        if (fb) fallbackA = parseRoutes(fb);
      } catch (e) { throw new Usage((e as Error).message); }
      const waitA = flag(rest, '--approval-wait');
      const schedule = readSchedule(root);
      if (!editing && schedule.jobs.some((j) => j.id === id)) throw new Usage(`a job named ${id} exists; remove it first or choose another id`);
      const fromFlags = { ...(fromCheck ? { fromCheck } : {}), ...(item ? { item } : {}), ...(issueA ? { issues: list(issueA).map((n) => Number(n.replace(/^#/, ''))) } : {}), ...(filesA ? { files: list(filesA) } : {}), ...(repoA ? { repo: repoA } : {}), ...(taskA ? { task: taskA } : {}), ...(alsoA ? { repos: list(alsoA) } : {}), ...(promptA ? { prompt: promptA } : {}), at, ...(budget ? { budgetUsd: Number(budget.replace(/usd$/i, '')) } : {}), ...(mode ? { mode } : {}), ...(targetA ? { target: targetA } : {}), ...(rest.includes('--unchecked') ? { unchecked: true } : {}), ...(maxFiles ? { maxFiles: Number(maxFiles) } : {}), ...(timeoutA ? { timeoutMinutes: Number(timeoutA) } : {}), ...(agentRunner ? { runner: agentRunner } : {}), ...(accountA ? { account: accountA } : {}), ...(modelA ? { model: modelA } : {}), ...(verifyA ? { verify: verifyA } : {}), ...(afterA ? { after: list(afterA) } : {}), ...(notifyA ? { notify: notifyA as Job['notify'] } : {}), ...(rest.includes('--desktop') ? { desktop: true } : {}), ...(quietA ? (quietA === 'off' ? {} : { quiet: quietA }) : {}), ...(sessionA ? { session: sessionA } : {}), ...(contextA ? { context: [contextA] } : {}), ...(fixA !== undefined ? { fixAttempts: Number(fixA) } : {}), ...(touchesA ? { touches: list(touchesA) } : {}), ...(Object.keys(routes).length ? { routes } : {}), ...(fallbackA ? { fallback: fallbackA } : {}), ...(autonomy ? { autonomy } : {}), ...(rest.includes('--auto-approve') ? { autoApprove: true } : {}), ...(waitA ? { approvalWaitMinutes: Number(waitA) } : {}) };
      const { description: _description, ...base } = baseT ?? {};
      const job = shared(given, { ...base, ...fromFlags, id, check: 'agent', agent, at } as Job);
      if (quietA === 'off') delete job.quiet;
      const bad = validate({ version: 1, jobs: [job] });
      if (!bad.ok) throw new Usage(bad.problems.join('; '));
      const saveAs = flag(rest, '--save-as');
      if (saveAs) saveTemplate(root, saveAs, templateOf(job, flag(rest, '--description')), flag(rest, '--scope') === 'user' ? 'user' : 'repo', io.home);
      const jobsNow = editing ? schedule.jobs.map((j) => (j.id === id ? { ...job, ...(j.paused ? { paused: true } : {}), ...(j.until ? { until: j.until } : {}) } : j)) : [...schedule.jobs, job];
      assertWithinCap({ ...schedule, jobs: jobsNow }, licenseCheck(io));
      writeSchedule(root, { ...schedule, jobs: jobsNow });
      io.out(`${editing ? 'Updated' : 'Added'} ${id}: agent ${agent}, ${job.mode ?? 'report'}, ${at}. It works from ${describeSources(job)}${job.fromCheck && !job.item && !job.issues?.length && !job.files?.length && !job.prompt ? '; it starts only when the check finds something' : ''}${STAGES.some((st) => routes[st] || accountA || modelA) ? '. ' : ''}${STAGES.filter((st) => routes[st] || accountA || modelA).map((st) => `${st}: ${showRoutes([routes[st] ?? {}].flat().map((x) => ({ ...(accountA ? { account: accountA } : {}), ...(modelA ? { model: modelA } : {}), ...x })))}`).join(', ')}${fallbackA ? `; then ${showRoutes(fallbackA)}` : ''}${verifyA ? `; done only when \`${verifyA}\` passes` : ''}. Next run ${when(nextSlot(parseCadence(at), new Date(now())).getTime())}.`);
      return 0;
    }
    if (rest.includes('--briefing')) {
      const schedule = readSchedule(root), amount = flag(rest, '--budget');
      if (schedule.jobs.some((j) => j.id === id)) throw new Usage(`a job named ${id} exists; remove it first or choose another id`);
      const job = shared(given, { id, check: 'briefing', prompt: flag(rest, '--prompt') ?? '', budgetUsd: Number(amount?.replace('$', '') ?? 0.5), at, workItem: false, ...(flag(rest, '--runner') ? { runner: flag(rest, '--runner')! } : {}) }), jobs = [...schedule.jobs, job], ok = validate({ version: 1, jobs });
      if (!ok.ok) throw new Usage(ok.problems.join('; '));
      writeSchedule(root, { ...schedule, jobs });
      if (!placesChosen(io.home ?? dataHome(), `job:${id}`)) resultsHere(io.home ?? dataHome(), `job:${id}`, 'inbox');
      io.out(`Added ${id}: a report from what you may read, ${at}. It changes nothing. Next run ${when(nextSlot(parseCadence(at), new Date(now())).getTime())}.`);
      if (!installed(plan(root, io))) io.out('This computer does not run scheduled jobs yet: onecrew schedule install');
      return 0;
    }
    const cases = flag(rest, '--cases'), fixes = rest.includes('--fixes'), pulls = rest.includes('--pulls');
    if (cases || fixes || pulls) {
      const schedule = readSchedule(root), runnerQa = flag(rest, '--runner'), timeoutQa = flag(rest, '--timeout'), job: Job = shared(given, { id, check: 'qa', ...(pulls ? { pulls: true } : {}), ...(cases ? { cases } : {}), ...(cases && flag(rest, '--on') ? { on: flag(rest, '--on')! } : {}), ...(fixes ? { fixes: true } : {}), at, ...(runnerQa ? { runner: runnerQa } : {}), ...(timeoutQa ? { timeoutMinutes: Number(timeoutQa) } : {}) });
      if (schedule.jobs.some((j) => j.id === id)) throw new Usage(`a job named ${id} exists; remove it first or choose another id`);
      const jobs = [...schedule.jobs, job], ok = validate({ version: 1, jobs });
      if (!ok.ok) throw new Usage(ok.problems.join('; '));
      assertWithinCap({ ...schedule, jobs }, licenseCheck(io));
      writeSchedule(root, { ...schedule, jobs });
      io.out(`Added ${id}: ${pulls ? 'every open pull request at its newest commit, with the result on the pull request' : fixes ? 'the QA cases of issues that new commits refer to, with the result said on each issue' : `the QA cases ${cases}`}, ${at}. Next run ${when(nextSlot(parseCadence(at), new Date(now())).getTime())}.`);
      if (!installed(plan(root, io))) io.out('This computer does not run scheduled jobs yet: onecrew schedule install');
      return 0;
    }
    if (Boolean(check) === Boolean(run)) throw new Usage('give one of --briefing, --check <name>, --run "<command>", --cases <cases>, --pulls or --agent <name>');
    const timeout = flag(rest, '--timeout');
    const schedule = readSchedule(root);
    if (schedule.jobs.some((j) => j.id === id)) throw new Usage(`a job named ${id} exists; remove it first or choose another id`);
    const runnerName = flag(rest, '--runner');
    const job: Job = shared(given, { id, check: (check ?? 'command') as Job['check'], ...(run ? { run } : {}), at, ...(runnerName ? { runner: runnerName } : {}), ...(rest.includes('--no-item') ? { workItem: false } : {}), ...(timeout ? { timeoutMinutes: Number(timeout) } : {}) });
    assertWithinCap({ ...schedule, jobs: [...schedule.jobs, job] }, licenseCheck(io));
    writeSchedule(root, { ...schedule, jobs: [...schedule.jobs, job] });
    io.out(`Added ${id}: ${check ?? `run: ${run}`}, ${at}. Next run ${when(nextSlot(parseCadence(at), new Date(now())).getTime())}.`);
    if (!installed(plan(root, io))) io.out('This computer does not run scheduled jobs yet: onecrew schedule install');
    return 0;
  }

  if (sub === 'remove' || sub === 'pause' || sub === 'resume') {
    const until = flag(rest, '--until'), ids = rest.filter((x, i) => !x.startsWith('--') && rest[i - 1] !== '--until'), schedule = readSchedule(root), unknown = ids.filter((id) => !schedule.jobs.some((j) => j.id === id));
    if (!ids.length || unknown.length) throw new Usage(`no job named ${unknown.join(', ') || '(none given)'}. Jobs: ${schedule.jobs.map((j) => j.id).join(', ') || 'none'}`);
    if (until && (sub !== 'pause' || !/^\d{4}-\d{2}-\d{2}$/.test(until) || !resting({ paused: true, until }, new Date(now())))) throw new Usage('--until is for a pause, with a day to come, such as 2027-01-05');
    const jobs = sub === 'remove' ? schedule.jobs.filter((j) => !ids.includes(j.id)) : schedule.jobs.map((j) => {
      if (!ids.includes(j.id)) return j;
      const { paused: _paused, until: _until, ...on } = j;
      return sub === 'pause' ? { ...on, paused: true, ...(until ? { until } : {}) } : on;
    });
    writeSchedule(root, { ...schedule, jobs });
    io.out(`${sub === 'remove' ? 'Removed' : sub === 'pause' ? 'Paused' : 'Resumed'} ${ids.join(', ')}${until ? ` until ${until}` : ''}.`);
    return 0;
  }

  if (sub === 'copy') {
    const [id = '', to = ''] = rest, schedule = readSchedule(root), job = schedule.jobs.find((j) => j.id === id);
    if (!job) throw new Usage(`no job named ${id || '(none given)'}`);
    if (schedule.jobs.some((j) => j.id === to)) throw new Usage(`a job named ${to} exists; choose another id`);
    const { until: _until, ...was } = job;
    writeSchedule(root, { ...schedule, jobs: [...schedule.jobs, shared(rest, { ...was, id: to, title: `${job.title ?? id} (copy)`.slice(0, 80), paused: true })] });
    io.out(`${to} is a copy of ${id}. It is paused until you resume it, so the work is not done twice.`);
    return 0;
  }

  if (sub === 'undo') { io.out(undo(root, io.home, rest[0] ?? '')); return 0; }

  if (sub === 'changes') {
    const all = changes(root, io.home).filter((c) => !rest[0] || rest[0].startsWith('--') || c.job === rest[0]).slice(-30).reverse();
    if (io.json) { io.out(JSON.stringify(all, null, 2)); return 0; }
    io.out(all.map((c) => `${when(c.at)}  ${c.job}: ${c.what}`).join('\n') || 'No job was changed on this computer yet.');
    return 0;
  }

  if (sub === 'brief') {
    const job = readSchedule(root).jobs.find((j) => j.id === rest[0] && j.check === 'briefing');
    if (!job) throw new Usage(`no briefing named ${rest[0] ?? '(none given)'}`);
    const { briefHere } = await import('./brief.ts');
    const r = await briefHere(root, job.prompt!, io.home), over = job.budgetUsd && r.costUsd !== undefined && r.costUsd > job.budgetUsd;
    io.out(r.text);
    if (over) {
      const schedule = readSchedule(root);
      writeSchedule(root, { ...schedule, jobs: schedule.jobs.map((j) => (j.id === job.id ? { ...j, paused: true } : j)) });
      io.out(`\nThis report cost $${r.costUsd!.toFixed(2)}, more than its limit of $${job.budgetUsd}, so it is paused: onecrew schedule resume ${job.id}`);
    }
    // A report is something to read, so it counts as a finding and is sent where the person chose.
    return 1;
  }

  if (sub === 'default-runner') {
    const name = rest[0];
    if (!name) throw new Usage('usage: onecrew schedule default-runner <name|off>');
    const schedule = readSchedule(root);
    const { defaultRunner: _old, ...without } = schedule;
    writeSchedule(root, name === 'off' ? without : { ...schedule, defaultRunner: name });
    io.out(name === 'off'
      ? 'No default runner: every runner that serves the schedule runs the jobs that name none.'
      : `Jobs that name no runner now run only on ${name}.`);
    for (const w of scheduleWarnings(readSchedule(root))) io.out(`Warning: ${w}`);
    return 0;
  }

  if (sub === 'check') {
    const schedule = readSchedule(root);
    const warnings = [...scheduleWarnings(schedule), ...sharedProblems(schedule, flag(rest, '--runner') ?? runnerName())];
    if (io.json) { io.out(JSON.stringify({ ok: true, jobs: schedule.jobs.length, defaultRunner: schedule.defaultRunner ?? null, warnings }, null, 2)); return 0; }
    io.out(`${SCHEDULE_FILE} is valid: ${schedule.jobs.length} job${schedule.jobs.length === 1 ? '' : 's'}${schedule.defaultRunner ? `, default runner ${schedule.defaultRunner}` : ''}.`);
    for (const w of warnings) io.out(`Warning: ${w}`);
    return 0;
  }

  if (sub === 'serve') {
    const runner = flag(rest, '--runner') ?? runnerName();
    const every = Number(flag(rest, '--every') ?? 60);
    if (!(every >= 10 && every <= 3600)) throw new Usage('--every is 10 to 3600 seconds');
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const relay = flag(rest, '--relay');
    let fallback: string | undefined;
    let warnings: string[] = [];
    try { const s = readSchedule(root); fallback = s.defaultRunner; warnings = [...scheduleWarnings(s), ...sharedProblems(s, runner)]; } catch { /* a broken file is reported by the first round */ }
    const here = fallback === undefined ? (sharedDir() ? `Jobs named '${runner}' run here.` : `Jobs with no runner and jobs named '${runner}' run here.`) : fallback === runner ? `Jobs named '${runner}' and jobs with no runner (this is the default runner) run here.` : `Jobs named '${runner}' run here; jobs with no runner run on '${fallback}'.`;
    io.out(`Serving the schedule as runner '${runner}' every ${every}s. ${here}${relay ? ` Role results go to ${resolve(relay)} after each round that ran a job.` : ''} Ctrl+C stops it.`);
    for (const w of warnings) io.out(`Warning: ${w}`);
    const afterRun = relay ? (): void => {
      try { relayOut(new RoleStore(root, io.home), runner, resolve(relay)); } catch (e) { io.out(`role results not sent: ${(e as Error).message}`); }
    } : undefined;
    await serve({ root, onecrew: io.onecrew, store: store(), now, home: io.home, out: io.out, runner, shared: sharedDir() !== null }, every * 1000, controller.signal, undefined, afterRun);
    io.out('Stopped.');
    return 0;
  }

  if (sub === 'tick') {
    // --log: the system scheduler starts the tick with no shell to redirect its output, so it writes the log itself.
    const logFile = flag(rest, '--log');
    const say = logFile ? logTo(logFile, now) : io.out;
    try {
      const r = await tick({ root, onecrew: io.onecrew, store: store(), now, home: io.home, out: say, runner: flag(rest, '--runner') ?? runnerName(), shared: sharedDir() !== null });
      if (r.skipped === 'locked') say('Another run is in progress; nothing started.');
      else if (!r.ran.length) say('Nothing is due.');
      return 0;
    } catch (e) {
      say(`ERROR: ${(e as Error).message}`);
      return 1;
    }
  }

  if (sub === 'dryrun' || sub === 'decisions' || sub === 'decide') {
    const id = rest[0];
    const jobs = readSchedule(root).jobs;
    if (!id && sub === 'decisions') {
      const lines = jobs.filter((j) => j.check === 'agent').flatMap((j) => { const o = open(readDryRun({ root, home: io.home }, j.id)); return o.length ? [`${j.id}: ${o.length} decision${o.length === 1 ? '' : 's'} waiting for you`] : []; });
      io.out(lines.length ? `${lines.join('\n')}\nSee one: onecrew schedule decisions <job>` : 'No job is waiting for a decision. Find them ahead of time with: onecrew schedule dryrun <job>');
      return 0;
    }
    const job = jobs.find((j) => j.id === id);
    if (!id || !job) throw new Usage(`${id ? `no job named ${id}. ` : ''}usage: onecrew schedule ${sub} <job>${sub === 'decide' ? ' <decision> <option number or your own words> | --recommended' : ''}`);
    if (job.check !== 'agent') throw new Usage(`${id} is not an agent job; only an agent has decisions to make`);
    const here = { root, home: io.home };
    try {
      if (sub === 'dryrun') {
        io.out(`Dry run of ${id}: the agent reads the work and changes nothing...`);
        await dryRun(job, { root, onecrew: io.onecrew, store: store(), now, home: io.home }, realSeams);
      }
      if (sub === 'decide') {
        if (rest.includes('--recommended')) { io.out(`Took the recommendation for ${acceptRecommended(here, id)} decision(s).`); }
        else {
          const [, qid, ...words] = rest;
          if (!qid || !words.length) throw new Usage(`usage: onecrew schedule decide ${id} <decision> <option number or your own words> | --recommended`);
          io.out(`${qid}: ${decide(here, id, qid, words.join(' '))}`);
        }
      }
    } catch (e) { if (e instanceof Usage) throw e; io.out((e as Error).message); return 1; }
    const run = readDryRun(here, id);
    if (!run) { io.out(`No dry run for ${id} yet: onecrew schedule dryrun ${id}`); return 0; }
    io.out(`${id}${run.summary ? `: ${run.summary}` : ''}`);
    if (run.steps?.length) {
      io.out('\nChecklist, in order:');
      const mark = { technical: '[ ]', check: '[ ] check:', delivery: '[ ] deliver:', human: '[?] you:' } as const;
      run.steps.forEach((s, i) => {
        const q = s.decision ? run.decisions.find((x) => x.id === s.decision) : undefined;
        const state = q ? (run.answers[q.id] === undefined ? ' (open)' : ' (answered)') : '';
        io.out(`  ${String(i + 1).padStart(2)}. ${mark[s.kind]} ${s.title}${state}${s.detail ? `: ${s.detail}` : ''}`);
      });
    }
    if (!run.decisions.length) io.out('Nothing needs a person: the job can run end to end as it is.');
    for (const q of run.decisions) {
      const answered = run.answers[q.id];
      io.out(`\n${answered === undefined ? '?' : '+'} ${q.id}  ${q.question}`);
      q.options.forEach((o, i) => io.out(`    ${i + 1}. ${o.label}${i === q.recommended ? '  (recommended)' : ''}${o.detail ? `: ${o.detail}` : ''}`));
      io.out(answered === undefined ? `    answer: onecrew schedule decide ${id} ${q.id} <number or your own words>` : `    your answer: ${answered}`);
    }
    for (const r of run.risks) io.out(`risk: ${r}`);
    const left = open(run).length;
    if (run.decisions.length) io.out(left ? `\n${left} still open. Answer them, or let the agent take its recommendations: onecrew schedule decide ${id} --recommended` : `\nAll answered. The next run of ${id} is told these and does not stop for them.`);
    return 0;
  }

  if (sub === 'usage') {
    const at = rest.indexOf('--days');
    const days = at >= 0 ? Number(rest[at + 1]) : 30;
    if (!Number.isFinite(days) || days <= 0) throw new Usage('--days takes a positive number');
    const records = io.usage ? await io.usage() : (await new LedgerStore(new AgentOpsStore(join(dataHome(), 'agentops')).ledgerRoot(), 'schedule-usage').readAll()).records;
    const rows = jobUsage(history(root, 10_000, io.home), records, (io.now ?? Date.now)(), days);
    io.out(io.json ? JSON.stringify({ days, jobs: rows }, null, 2) : renderJobUsage(rows, days));
    return 0;
  }

  if (sub === 'audit') {
    const at = rest.indexOf('--days');
    const days = at >= 0 ? Number(rest[at + 1]) : 30;
    if (!Number.isFinite(days) || days <= 0) throw new Usage('--days takes a positive number');
    const rows = jobAudit(history(root, 10_000, io.home), (io.now ?? Date.now)(), days);
    io.out(io.json ? JSON.stringify({ days, runs: rows }, null, 2) : renderJobAudit(rows, days));
    return 0;
  }

  if (sub === 'results') {
    const [id, places] = rest;
    if (!id || !readSchedule(root).jobs.some((j) => j.id === id)) throw new Usage(id ? `there is no job ${id}` : 'say which job: onecrew schedule results <id> [<place>,...|none]');
    io.out(resultsHere(io.home ?? dataHome(), `job:${id}`, places));
    return 0;
  }
  if (sub === 'notices') {
    const dir = stateDir(root, io.home);
    const all = readNotices(dir);
    if (!all.length) io.out('No notices: a job leaves one when it finishes with something, fails or is parked (notify and desktop are job settings).');
    for (const n of all.slice(-20)) io.out(`${n.read ? '  ' : '* '}${new Date(n.at).toISOString().slice(0, 16).replace('T', ' ')} UTC  ${n.text}`);
    if (rest.includes('--clear')) io.out(`Marked ${markRead(dir)} notice(s) as read.`);
    return 0;
  }

  if (sub === 'cancel-power') {
    requestCancel({ root, onecrew: io.onecrew, store: null, home: io.home });
    io.out('Asked the running finish command to leave the computer on.');
    return 0;
  }

  if (sub === 'finish') {
    const thenA = flag(rest, '--then');
    if (thenA !== undefined && !(POWER as readonly string[]).includes(thenA)) throw new Usage(`--then is ${POWER.join(', ')}`);
    const ids = rest.filter((a, i) => !a.startsWith('--') && !['--then', '--countdown', '--deadline'].includes(rest[i - 1] ?? ''));
    const schedule = readSchedule(root);
    const unknown = ids.filter((id) => !schedule.jobs.some((j) => j.id === id));
    if (unknown.length) throw new Usage(`no job named ${unknown.join(', ')}. Jobs: ${schedule.jobs.map((j) => j.id).join(', ') || 'none'}`);
    const out = await finish({ root, onecrew: io.onecrew, store: store(), now, home: io.home, out: io.out }, { ids, ...(thenA ? { then: thenA as Power } : {}), ...(flag(rest, '--countdown') ? { countdownS: Number(flag(rest, '--countdown')) } : {}), ...(flag(rest, '--deadline') ? { deadlineHours: Number(flag(rest, '--deadline')) } : {}) });
    return out.waiting.length || out.ran.some((r) => r.outcome === 'failed' || r.outcome === 'timeout') ? 1 : 0;
  }

  if (sub === 'run') {
    const ci = rest.includes('--ci');
    const ids = rest.filter((a) => !a.startsWith('--'));
    const schedule = readSchedule(root);
    const unknown = ids.filter((id) => !schedule.jobs.some((j) => j.id === id));
    if (unknown.length) throw new Usage(`no job named ${unknown.join(', ')}. Jobs: ${schedule.jobs.map((j) => j.id).join(', ') || 'none'}`);
    if (!schedule.jobs.length) throw new Usage('there are no jobs to run; add one with onecrew schedule add');
    let records: RunRecord[];
    if (ci) {
      // In CI the work map is not written (there is nobody to commit it): the run fails instead, and says why.
      records = [];
      for (const job of schedule.jobs.filter((j) => (ids.length ? ids.includes(j.id) : !resting(j, new Date(now()))))) {
        io.out(`running ${job.id}...`);
        const r = await runJob(job, { root, onecrew: io.onecrew, store: null, now });
        records.push(r);
        io.out(r.tail.join('\n'));
      }
      const file = (io.env ?? process.env).GITHUB_STEP_SUMMARY;
      if (file) appendFileSync(file, ['## onecrew schedule', '', '| Job | Result | Time |', '| --- | --- | --- |', ...records.map((r) => `| ${r.job} | ${r.outcome} | ${Math.round(r.ms / 1000)}s |`), ''].join('\n'));
    } else {
      const r = await tick({ root, onecrew: io.onecrew, store: store(), now, home: io.home, out: io.out }, ids.length ? ids : schedule.jobs.map((j) => j.id));
      if (r.skipped === 'locked') { io.out('Another run is in progress; try again when it ends.'); return 1; }
      records = r.ran;
    }
    io.out(summary(records).join('\n'));
    return records.every((r) => r.outcome === 'passed') ? 0 : 1;
  }

  if (sub === 'approvals' || sub === 'approve') {
    const store = new PaneStore(root, io.home);
    const waiting = existsSync(store.dir) ? readdirSync(store.dir).filter((f) => /^job-.*\.ask$/.test(f)).map((f) => f.replace(/\.ask$/, '')) : [];
    if (sub === 'approve') {
      const [session, answer] = rest;
      if (!session || (answer !== 'yes' && answer !== 'no')) throw new Usage('usage: onecrew schedule approve <session> yes|no');
      if (!waiting.includes(session)) throw new Usage(`nothing is waiting in ${session}. Waiting: ${waiting.join(', ') || 'none'}`);
      answerAsk(store, session, answer);
      io.out(`${session}: ${answer}`);
      return 0;
    }
    const rows = waiting.map((s) => ({ session: s, ...(JSON.parse(readFileSync(askFile(store, s), 'utf8')) as { tool: string; detail: string; tier: string }) }));
    if (io.json) { io.out(JSON.stringify(rows, null, 2)); return 0; }
    if (!rows.length) { io.out('No step is waiting for you.'); return 0; }
    for (const r of rows) io.out(`${r.session}  ${r.tier} risk  ${r.tool} ${r.detail}   answer: onecrew schedule approve ${r.session} yes|no`);
    return 0;
  }

  if (sub === 'history') {
    const show = flag(rest, '--show');
    if (show !== undefined) {
      const n = Number(show);
      const all = history(root, 500, io.home);
      const r = Number.isInteger(n) && n >= 1 ? all[all.length - n] : undefined;
      if (!r) throw new Usage(`--show needs a number from 1 (the latest) to ${all.length || 1}`);
      io.out(io.json ? JSON.stringify(r, null, 2) : [`${when(r.startedAt)}  ${r.job}  ${r.outcome}  ${Math.round(r.ms / 1000)}s${r.item ? `  work item ${r.item}` : ''}`, ...(r.summary?.length ? r.summary : ['No summary was written for this run.', ...r.tail])].join('\n'));
      return 0;
    }
    const n = Number(rest[0] ?? 20);
    const h = history(root, Number.isInteger(n) && n > 0 ? n : 20, io.home);
    if (io.json) { io.out(JSON.stringify(h, null, 2)); return 0; }
    if (!h.length) { io.out('No runs yet.'); return 0; }
    for (const r of h) io.out(`${when(r.startedAt).padEnd(22)} ${r.job.padEnd(18)} ${r.outcome.padEnd(8)} ${Math.round(r.ms / 1000)}s${r.item ? `   work item ${r.item}` : ''}`);
    return 0;
  }

  if (sub === 'install' || sub === 'uninstall') {
    const p = plan(root, io);
    const removing = sub === 'uninstall';
    if (rest.includes('--print')) { io.out(showPlan(p, removing).join('\n')); return 0; }
    if (removing) applyUninstall(p); else applyInstall(p);
    io.out(showPlan(p, removing).join('\n'));
    io.out(removing ? 'This computer no longer runs the scheduled jobs.' : `This computer now runs due jobs every 15 minutes. Its log: ${join(stateDir(root, io.home), 'tick.log')}`);
    return 0;
  }

  if (sub === 'export') {
    if (rest[0] !== 'github') throw new Usage('usage: onecrew schedule export github [--print]');
    const o = loadOptions(root);
    const own = o?.onecrewCommand && o.onecrewCommand !== 'onecrew' ? o.onecrewCommand : null;
    const text = workflow(readSchedule(root), {
      offsetMinutes: -new Date(now()).getTimezoneOffset(),
      install: own ? { kind: 'repository', command: own } : { kind: 'package', name: NPM_PACKAGE },
    });
    if (rest.includes('--print')) { io.out(text); return 0; }
    const path = join(root, WORKFLOW_FILE);
    mkdirSync(dirname(path), { recursive: true });
    const existed = existsSync(path);
    writeFileSync(path, text);
    io.out(`${existed ? 'Updated' : 'Wrote'} ${WORKFLOW_FILE}. Commit and push it; GitHub runs the jobs from then on.`);
    if (!own) io.out(`It installs onecrew from npm (${NPM_PACKAGE}), which is not published yet: until it is, the workflow cannot run.`);
    return 0;
  }

  throw new Usage(USAGE);
}

export { SCHEDULE_FILE };
