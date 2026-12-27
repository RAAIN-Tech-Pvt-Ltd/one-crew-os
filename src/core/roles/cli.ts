/**
 * `onecrew role` and `onecrew inbox`: the same service in the terminal, the deck and (later) the web pages. A role is
 * listed, switched on or off, run, and its findings reach the Inbox; nothing is written outside this computer until a
 * person approves an Inbox item with --yes.
 */
import { jsonNamed } from '../named-file.ts';
import { answerOf, askAgent, askApartFrom, gather, type Answer, type AskAgent } from './agent-run.ts';
import { applyProfile, PROFILES, setObjectives, STARTER_MONTHLY_CAP } from './profile.ts';
import { READERS } from './builtin.ts';
import { ghApi, type GitHubApi } from './github.ts';
import { behindNote, readSettings, ROLE_NAME, unconnected, OUTPUTS, SOURCES, type Pack, type RoleSettings } from './pack.ts';
import { buildPrompt, screen } from './prompt.ts';
import { notesFor, routeVia, watchersOf } from './notes.ts';
import { deadlines, escalateOverdue, movedFrom } from './deadlines.ts';
import { check, DEFAULT_LIMITS, exportState, inbox, limitsIn, limitsView, mergeRemote, recordRun, RoleStore, type Finding, type RunOutput } from './store.ts';
import { send } from '../delivery/send.ts';
import { aboutCompany } from '../company/about.ts';
import { readSchedule } from '../schedule/file.ts';
import { ticking } from '../schedule/install.ts';
import { hasRegistry } from '../company/people.ts';
import { deliverHere, resultsHere, roleResult, sendHere } from '../results/here.ts';
import { scopeView } from '../company/scopes.ts';
import { wideFor, wideItems, wideSpend } from '../hub/wide.ts';
import type { Http } from '../hub/signin.ts';
import { capReached, newEvents } from './triggers.ts';
import { describeTier } from './tiers.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import type { ModelEntry } from '../routing/router.ts';
import { readRelay, relayIn, setRelay } from './relay.ts';
import { AGENT_ROLES, agentRegressions, evalAgentRoles, readBaseline, writeBaseline } from './agent-evals.ts';
import { chooseAccount } from '../agentops/accounts.ts';
import { nodeSpawner, runProvider } from '../agentops/providers.ts';
import { repoCopies } from '../host/repos.ts';
import { makeReady, optionFor, setupOf } from './ready.ts';
import { READ_ONLY_ARGS } from '../agentops/review.ts';
import { dataHome } from '../paths.ts';
import { postsHere } from '../social/report.ts';
import { join } from 'node:path';
import { draftOf, promise, settled } from './make.ts';
import { pauseChoices } from './pause.ts';
import { answerItem, connectable, connectRunner, customizeRole, inboxEntries, pauseItem, pausesView, resumePause, roleSpend, packsAt, placeRole, preview, roleRows, scheduleRole, setConnection, setRepositories, storeAt, switchRole, type Where } from './service.ts';

export const ROLE_HELP = `onecrew role [list] [--json]   every role assistant: where it comes from, when it runs, whether it is on, and what it still needs
onecrew role show <name>   what the role reads, may produce and spend, and its instructions
onecrew role on|off <name>   switch a role on or off: on schedules it at its cadence, off removes the job and keeps its findings
onecrew role on <name> --connect [--repository <owner/name>]... [--objective "<text>"]... [--month-budget <amount> [--spent-in <YYYY-MM=amount>]...]   connect what it uses, give it what it asks for, and switch it on, in one step
onecrew role connect|disconnect <source|output>   say what this workspace has connected (${[...SOURCES, ...OUTPUTS].filter((x) => !['repository', 'docs', 'work-map', 'company-records', 'inbox'].includes(x)).join(', ')})
onecrew role schedule <name> ["weekdays 09:00"|"weekly mon 09:00"|"every 6h"|manual|usual]   when an assistant runs; manual is only when somebody asks, usual goes back to its own time
onecrew role customize <name> [--instructions "<words>"|none] [--account <id>|none] [--model <name>|none] [--effort low|medium|high|none]   what the company tells an assistant, and the account, model and thinking it works with; nothing given shows it
onecrew role results <name> [<place>,...|none]   where else what it finds goes: github:<owner/name>, drive:<folder>, slack, teams, telegram, whatsapp, discord; its findings are always in the Inbox
onecrew role run <name> [--trigger <what started it>] [--evidence-only] [--json]   run a role now: the engine reads for itself, or your coding agent does, read-only and within the role's budget; its findings go to the Inbox
onecrew role connect|disconnect <source|output> --runner <name>   say what a runner (onecrew schedule serve --runner <name>) has connected for itself
onecrew role place <name> <runner|here>   run a role on your own server or the platform runner, so it works while this computer is off; refused when the runner lacks its connections
onecrew role export   on a runner: its findings, Inbox items and runs as JSON
onecrew role import <file>   bring a runner's export into this Inbox: a finding already here is updated, never added twice
onecrew role relay [<folder>|off]   read every runner's results from a shared folder by themselves (the runner runs onecrew schedule serve --relay <folder>); no folder shows the one in use
onecrew role pull   read the relay folder now; the daemon also reads it every minute
onecrew role repositories [<owner/name>...|none]   show or replace the GitHub repositories the roles read and file to
onecrew role watch [--runner <name>]   start the roles that listen for a failed CI run, a release or a label on the watched repositories, once per event
onecrew role prompt <name>   the prompt an agent role is given, without what it would fetch, to try it in an agent yourself
onecrew role record <name> <output.json> [--spent <dollars>]   store an agent role's answer and what it cost: checked, screened, then merged into the findings
onecrew role eval --agents [--role <name>] [--account <id>] [--baseline <file>] [--write-baseline]   score the agent roles on planted problems with the configured model: precision and recall per role, and exit 1 when one is below its baseline. It spends tokens
onecrew role setup [<profile>] [--objective "<text>"]...   pick roles for a company like yours: lists the profiles, or switches one on in propose mode with a starter budget
onecrew role objectives ["<objective>"]...   show or replace what the company works toward, without running setup again
onecrew role spend [--json]   this month's spend per role against its budget, with how its runs ended
onecrew role runs   the runs so far: when, what started them, the outcome and the reason
A role assistant is a SKILL.md file: built in, in your own roles folder, or in this repository's .onecrew/roles/<name>/SKILL.md.
A role does not start when one more run could take it past its monthly budget; the Inbox says so.`;

export const INBOX_HELP = `onecrew inbox [--all] [--json]   what the role assistants found: most severe first, then newest
onecrew inbox --role <name> [--all] [--json]   the notes other roles sent that role
onecrew inbox show <id>   the item, its finding, the evidence and what approving does
onecrew inbox approve <id> [--yes] [--to issue|document|drive|chat] [--repo <owner/name>] [--folder <drive folder>] [--app slack|teams|telegram|whatsapp|discord] [--type bug|improvement|gap|feature|task] [--title "<words>"] [--text "<words>"] [--by <id> [--authority <profile>]]   without --yes, shows what is made; with --yes, makes it once: what the assistant proposed, changed as you say, or with --to anything else from any item
onecrew inbox reject <id> [--reason "<why>"] [--by <id> [--authority <profile>]]   not useful: it is removed and comes back only if it gets worse; the assistant learns from the reason
onecrew inbox return <id> --reason "<what to fix>" [--by <id> [--authority <profile>]]   send it back to the assistant that wrote it; the reason (200 characters at most) is in its next run
onecrew inbox done <id> [--by <id> [--authority <profile>]]   mark it as done: nothing is created or sent, and it leaves the open items
onecrew inbox pause <id> [--for 3d|1w|2m|always] [--only same|target|kind|place] [--by <id>]   not now: keep it, and with --only everything like it, out of the Inbox for a week or as long as you say. same is this kind about this thing, target this kind in its repository, kind this kind everywhere, place everything about its repository. It comes through if it gets worse
onecrew inbox paused   what is paused, until when, and how often it was kept out
onecrew inbox resume <pause>   end a pause such as P-1; what it held is back
onecrew inbox send <id> <place>,...   send a report or a finding on: github:<owner/name> opens an issue, drive:<folder> writes a document, and slack, teams, telegram, whatsapp or discord sends it to you
A role that has owners (role-<name> in .onecrew/company/authority.json) takes answers only from someone with one of
those profiles: --by names you, and with an employee registry your profile comes from it, so --authority is ignored.`;

export interface RoleSeams { /** The agent gets only what was fetched, with no tools and no folder: how a company server runs one. */ apart?: boolean; api?: GitHubApi; home?: string; /** The built-in assistants, for tests of a newer built-in. */ builtIn?: readonly string[]; /** How the hub is reached for a wider scope; the network when not given. */ http?: Http; now?: number; tracked?: () => string[]; catalog?: () => ModelEntry[]; ask?: (role: string, prompt: string) => Promise<string>; /** The agent that carries out an agent role's run. */ agent?: AskAgent }

/** Where the agent roles' released scores are kept: next to the rule-based roles' baseline. */
export const AGENT_BASELINE = join('test', 'fixtures', 'role-agent-evals-baseline.json');

/** Asks Claude read-only, as a code review does, with the account the agent accounts would pick. */
function askClaude(root: string, wanted: string): (role: string, prompt: string) => Promise<string> {
  return async (_role, prompt) => {
    const choice = chooseAccount(new AgentOpsStore(), 'claude', wanted, process.env);
    if (!choice.ok) throw new Error(choice.problem);
    const account = choice.account ?? { id: 'claude', provider: 'claude', label: 'claude', auth: 'cli-default', priority: 5, enabled: true };
    const r = await runProvider({ account, prompt, cwd: root, extraArgs: READ_ONLY_ARGS.claude }, nodeSpawner, 10 * 60 * 1000);
    if (r.isError) throw new Error((r.text || r.stderr || 'the model stopped with an error').trim().slice(0, 200));
    return r.text || r.stdout;
  };
}

async function evalCommand(args: string[], root: string, out: (t: string) => void, s: RoleSeams): Promise<number> {
  if (!args.includes('--agents')) { out('onecrew role eval --agents scores the four agent roles; the rule-based roles are scored by the test suite (test/role-evals.test.ts).'); return 2; }
  const only = flag(args, 'role');
  if (only && !AGENT_ROLES.includes(only)) { out(`'${only}' is not an agent role with a fixture: ${AGENT_ROLES.join(', ')}.`); return 2; }
  const file = flag(args, 'baseline') ?? join(root, AGENT_BASELINE);
  const r = await evalAgentRoles(s.ask ?? askClaude(root, flag(args, 'account') ?? 'auto'), only ? [only] : AGENT_ROLES);
  for (const [role, sc] of Object.entries(r.scores)) {
    out(`${role.padEnd(10)} precision ${sc.precision.toFixed(2)}  recall ${sc.recall.toFixed(2)}${r.missed[role] ? `  missed ${r.missed[role]!.join(', ')}` : ''}${r.onLookalikes[role] ? `  reported look-alikes ${r.onLookalikes[role]!.join(', ')}` : ''}`);
    if (r.problems[role]) out(`${role.padEnd(10)} ${r.problems[role]}`);
  }
  if (Object.keys(r.problems).length) { out('Not scored as a release check: the model did not answer every role.'); return 1; }
  if (args.includes('--write-baseline')) {
    writeBaseline(file, r.scores);
    out(`Baseline written to ${file}.`);
    return 0;
  }
  const baseline = readBaseline(file);
  if (!baseline) { out(`No baseline at ${file}: onecrew role eval --agents --write-baseline records this run as one.`); return 0; }
  const worse = agentRegressions(r.scores, Object.fromEntries(Object.entries(baseline).filter(([k]) => k in r.scores)));
  for (const w of worse) out(`below the baseline: ${w}`);
  out(worse.length ? 'The release check fails: an agent role finds less, or reports more wrongly, than the released one.' : 'Every agent role is at or above its baseline.');
  return worse.length ? 1 : 0;
}

const flag = (a: string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
const VALUED = new Set(['--reason', '--trigger', '--spent', '--runner', '--objective', '--role', '--for', '--only', '--account', '--baseline', '--repository', '--month-budget', '--spent-in', '--instructions', '--model', '--effort']);
const valuesOf = (a: string[], n: string): string[] => a.flatMap((x, i) => (x === `--${n}` && a[i + 1] !== undefined ? [a[i + 1]!] : []));
const positional = (a: string[]): string[] => { const out: string[] = []; for (let i = 0; i < a.length; i++) { if (a[i]!.startsWith('--')) { if (VALUED.has(a[i]!)) i++; } else out.push(a[i]!); } return out; };
const TRIGGER = /^[a-z][a-z0-9:/#._-]{0,200}$/i;

const where = (root: string, s: RoleSeams): Where => ({ root, ...(s.home ? { home: s.home } : {}), ...(s.builtIn ? { builtIn: s.builtIn } : {}) });
const packs = (root: string, s: RoleSeams): ReturnType<typeof packsAt> => packsAt(where(root, s));
const store = (root: string, s: RoleSeams): RoleStore => storeAt(where(root, s));
/** What the pack's tier means on each provider, from the person's model catalog; a catalog that cannot be read is said, not hidden. */
const tierLine = (pack: Pack, s: RoleSeams): string => {
  try { return describeTier(pack.model, (s.catalog ?? (() => new AgentOpsStore().catalog()))()); } catch (e) { return `model ${pack.model} (the model catalog cannot be read: ${(e as Error).message})`; }
};

/** The limits in force for every role here, with the ones the company changed marked; the same list the web role page shows. */
export function limitsLine(settings: RoleSettings): string {
  const v = limitsView(settings);
  if ('error' in v) return v.error;
  const parts = (Object.keys(DEFAULT_LIMITS) as (keyof typeof DEFAULT_LIMITS)[]).map((k) => `${k} ${v.limits[k]}${v.changed.includes(k) ? ` (changed from ${DEFAULT_LIMITS[k]})` : ''}`);
  return `limits: ${parts.join(', ')}`;
}

/** Runs a role the engine reads for itself, unless its monthly budget is used up. */
function runRole(root: string, pack: Pack, s: RoleSeams, trigger: string, settings: RoleSettings, out: (t: string) => void, json = false): { code: number; ran: boolean } {
  const now = s.now ?? Date.now();
  const held = capReached(store(root, s), pack, trigger, now, settings.budgets?.[pack.name]);
  if (held) { out(json ? JSON.stringify({ held }) : `${pack.name} did not run: ${held}`); return { code: 1, ran: false }; }
  const kind = pack.runner.slice('builtin:'.length), reader = READERS[kind];
  if (!reader) { out(`${pack.name} has no reader in this version`); return { code: 1, ran: false }; }
  const read = (at: string, set: RoleSettings): RunOutput => reader({ root: at, settings: set, api: s.api ?? ghApi, now, store: store(root, s), packs: packs(root, s).packs, posts: () => postsHere(root, s.home), ...(s.tracked ? { tracked: s.tracked } : {}) });
  const output = read(root, settings);
  // A company server's folder holds the company's records; the products are in the copies it keeps, so these read them too.
  if (['security', 'designer', 'marketing'].includes(kind)) for (const c of repoCopies(s.home ?? dataHome())) {
    const more = read(c.root, { ...settings, repositories: [c.repo!] });
    output.findings.push(...more.findings.map((f) => (f.subject === c.repo ? f : { ...f, subject: `${c.repo}:${f.subject}`, title: `${c.repo}: ${f.title}`, evidence: f.evidence.map((e) => ({ ...e, ref: `${c.repo}:${e.ref}` })) })));
    if (more.brief?.length) output.brief = [...(output.brief ?? []), ...more.brief.map((l) => `${c.repo}: ${l}`)];
  }
  return { code: store_(root, pack, s, output, trigger, 0, out, json), ran: true };
}

/**
 * Runs a role through an agent, unless its monthly budget is used up. A run whose cost the agent does not say counts at
 * its whole per-run budget, so the month's limit still holds.
 */
async function runAgentRole(root: string, pack: Pack, s: RoleSeams, trigger: string, settings: RoleSettings, out: (t: string) => void, json = false): Promise<{ code: number; ran: boolean }> {
  const now = s.now ?? Date.now();
  const st = store(root, s);
  const held = capReached(st, pack, trigger, now, settings.budgets?.[pack.name]);
  if (held) { out(json ? JSON.stringify({ held }) : `${pack.name} did not run: ${held}`); return { code: 1, ran: false }; }
  const failed = (reason: string, spent = 0): { code: number; ran: boolean } => { st.log({ at: now, role: pack.name, trigger, outcome: 'failed', reason: reason.slice(0, 300), findings: 0, spent }); out(json ? JSON.stringify({ failed: reason }) : `${pack.name}: the run failed: ${reason}`); return { code: 1, ran: true }; };
  const apart = s.apart === true, got = gather(pack, settings, s.api ?? ghApi, now, apart);
  if (got.missing.length && !got.evidence.length) return failed(`nothing it reads could be fetched: ${got.missing.join('; ')}`);
  const prompt = [
    buildPrompt(pack, got.evidence, notesFor(st, pack.name), movedFrom(st, pack.name), limitsIn(settings), toldBy(root, pack, settings)),
    ...(got.missing.length ? [`Not fetched for this run, so say nothing about it: ${got.missing.join('; ')}`] : []),
    ...(!apart && pack.sources.some((x) => x === 'repository' || x === 'docs') ? ['The repository is the folder you are in: read its files as you need them, and name each as evidence with source "repository" and its path as ref. Change nothing.'] : []),
  ].join('\n\n');
  let answer: Answer;
  try { answer = await (s.agent ?? (apart ? askApartFrom : askAgent)(root, join(s.home ?? dataHome(), 'agentops')))(pack, prompt); } catch (e) { return failed((e as Error).message); }
  const spent = answer.costUsd ?? pack.budget.run;
  let raw: unknown;
  try { raw = answerOf(answer.text); } catch (e) { return failed((e as Error).message, spent); }
  return { code: store_(root, pack, s, raw, trigger, spent, out, json), ran: true };
}
/** Who the company is and what it asks of this role, for its prompt. */
const toldBy = (root: string, pack: Pack, s: RoleSettings): { about: string[]; instructions?: string } => ({ about: hasRegistry(root) ? aboutCompany(root) : [], ...(s.instructions?.[pack.name] ? { instructions: s.instructions[pack.name]! } : {}) });

const runAny = async (root: string, pack: Pack, s: RoleSeams, trigger: string, settings: RoleSettings, out: (t: string) => void, json = false): Promise<{ code: number; ran: boolean }> =>
  (pack.runner.startsWith('builtin:') ? runRole(root, pack, s, trigger, settings, out, json) : runAgentRole(root, pack, s, trigger, settings, out, json));

/** Hands what this run added to the Inbox to the delivery router; the Inbox item stays the record. */
function tell(root: string, s: RoleSeams, role: string, changed: Finding[], now: number): void {
  const items = store(root, s).items();
  const o = s.home ? { home: s.home, now } : { now };
  for (const f of changed) {
    // A note between roles is not news for a person; it reaches one once it is significant.
    if (f.level === 'roles') continue;
    const it = items.find((i) => i.findingId === f.id && !i.to && i.status === 'open');
    if (!it && items.some((i) => i.findingId === f.id && !i.to && i.status === 'paused')) continue;
    send(root, { key: f.fingerprint, version: String(f.history.length), source: role, kind: 'finding', severity: f.severity, title: f.title, ...(it ? { item: it.id } : {}) }, o);
  }
  for (const it of items.filter((i) => i.role === role && !i.findingId && !i.to && i.status === 'open' && i.updatedAt === now)) {
    send(root, { key: `${role}:${it.kind}:${it.title}`, version: String(now), source: role, kind: it.kind === 'question' ? 'question' : 'briefing', severity: it.severity, title: it.title, item: it.id }, o);
  }
}

/** Checks, screens and stores one run's output. */
function store_(root: string, pack: Pack, s: RoleSeams, raw: unknown, trigger: string, spent: number, out: (t: string) => void, json: boolean): number {
  let output = raw;
  let dropped = 0;
  // Only .onecrew/roles.json sets the limits; a wrong setting refuses the run before anything is checked against it.
  const limits = limitsIn(readSettings(root));
  if (check(output, pack, undefined, limits).length === 0) { const r = screen(output as RunOutput); dropped = r.dropped.length; output = r.kept; }
  const now = s.now ?? Date.now();
  const all = packs(root, s).packs;
  // A role in the middle of the chart opens its briefing with the matters its reports raised; the two tops
  // already write theirs (the daily report and the weekly review).
  const { log, changed } = recordRun(store(root, s), pack, output, { trigger, spent, now, roles: all.map((p) => p.name), route: routeVia(all, readSettings(root).enabled), watchers: watchersOf(all, readSettings(root).enabled), limits, rollup: pack.reportsTo.length > 0 && all.some((p) => p.reportsTo.includes(pack.name)) });
  if (log.outcome === 'ok') tell(root, s, pack.name, changed, now);
  if (json) { out(JSON.stringify({ log, changed, dropped })); return log.outcome === 'ok' ? 0 : 1; }
  if (log.outcome !== 'ok') { out(`${pack.name}: the run was ${log.outcome}: ${log.reason}`); return 1; }
  const brief = (output as RunOutput).brief;
  if (brief) for (const l of brief) out(l);
  out(`${pack.name}: ${log.findings} findings, ${changed.length} new or changed${dropped ? `, ${dropped} dropped because they rested only on instructions found in what the role read` : ''}. onecrew inbox lists them.`);
  return 0;
}

export async function roleCommand(args: string[], root: string, out: (t: string) => void, s: RoleSeams = {}): Promise<number> {
  const [sub = 'list', name, file] = positional(args);
  const json = args.includes('--json');
  const loaded = packs(root, s);
  const settings = readSettings(root);
  const find = (): Pack | undefined => loaded.packs.find((p) => p.name === name);
  try {
    if (sub === 'list') {
      const { roles, refused } = roleRows(where(root, s));
      if (json) { out(JSON.stringify(roles)); return 0; }
      for (const r of roles) out(`${r.name.padEnd(20)} ${r.origin.padEnd(10)} ${r.runner.padEnd(7)} ${r.cadence.padEnd(18)} ${r.state === 'needs' ? `needs: ${r.needs.join('; ')}` : r.state}${r.behind ? `  (${r.behind})` : ''}`);
      for (const r of refused) out(`refused ${r.path}: ${r.errors.join('; ')}`);
      return refused.length ? 1 : 0;
    }
    if ((sub === 'runs' || sub === 'spend') && !json) {
      const wide = await wideFor(root, s.home, s.http);
      if (wide) {
        out(wide.note);
        if (sub === 'runs') for (const r of wide.workspaces.flatMap((x) => x.runs.map((r) => ({ ...r, workspace: x.workspace }))).sort((a, b) => b.at - a.at).slice(0, 30)) out(`${new Date(r.at).toISOString().slice(0, 16)}  ${`${r.workspace}/${r.role}`.padEnd(32)} ${r.trigger.padEnd(8)} ${r.outcome.padEnd(8)} ${r.findings} findings`);
        if (sub === 'spend') {
          const { rows, byRole } = wideSpend(wide);
          for (const r of rows.filter((x) => x.runs)) out(`${`${r.workspace}/${r.role}`.padEnd(32)} $${r.spent.toFixed(2).padStart(7)} of $${String(r.budget).padEnd(6)} ${r.runs} runs: ${r.ok} ok, ${r.failed} failed, ${r.refused} held by the budget`);
          const used = byRole.filter((x) => x.runs);
          if (used.length) out(`Across ${wide.workspaces.length} workspace(s), by role: ${used.map((x) => `${x.role} $${x.spent.toFixed(2)} (${x.runs} runs)`).join(', ')}`);
        }
        if (!wide.here) return 0;
        out('This workspace:');
      }
    }
    if (sub === 'runs') { const all = store(root, s).runs(); if (json) { out(JSON.stringify(all.slice(-30))); return 0; } for (const r of all.slice(-30)) out(`${new Date(r.at).toISOString().slice(0, 16)}  ${r.role.padEnd(20)} ${r.trigger.padEnd(8)} ${r.outcome.padEnd(8)} ${r.findings} findings${r.reason ? `  ${r.reason}` : ''}`); if (!all.length) out('no role has run yet: onecrew role run <name>'); return 0; }
    if (sub === 'connect' || sub === 'disconnect') {
      if (!name || !connectable(name)) { out(ROLE_HELP); return 2; }
      const runner = flag(args, 'runner');
      out(runner ? connectRunner(root, runner, name, sub === 'connect') : setConnection(root, name, sub === 'connect'));
      return 0;
    }
    if (sub === 'spend') {
      const rows = roleSpend(where(root, s), s.now);
      if (json) { out(JSON.stringify(rows)); return 0; }
      for (const r of rows) out(`${r.role.padEnd(20)} $${r.spent.toFixed(2).padStart(7)} of $${String(r.budget).padEnd(6)} ${r.runs} runs: ${r.ok} ok, ${r.failed} failed, ${r.refused} held by the budget`);
      return 0;
    }
    if (sub === 'export') { out(JSON.stringify(exportState(store(root, s), flag(args, 'runner') ?? 'runner'))); return 0; }
    if (sub === 'relay') {
      if (name === 'off') { setRelay(store(root, s), undefined); out('Stopped reading runners\' results from a folder. role import still takes a file.'); return 0; }
      if (!name) { const f = readRelay(store(root, s)).folder; out(f ? `Reading runners' results from ${f}.` : 'No relay folder. onecrew role relay <folder> names one.'); return 0; }
      setRelay(store(root, s), name);
      out(`Reading runners' results from ${readRelay(store(root, s)).folder}: the daemon reads it every minute, and onecrew role pull reads it now. On the runner: onecrew schedule serve --relay <the same folder>.`);
      return 0;
    }
    if (sub === 'pull') {
      const f = readRelay(store(root, s)).folder;
      if (!f) { out('No relay folder. onecrew role relay <folder> names one.'); return 2; }
      const r = relayIn(store(root, s), s.now ?? Date.now());
      out(`${r.files} runner file${r.files === 1 ? '' : 's'} read: ${r.findings} new or changed findings, ${r.items} Inbox items and ${r.runs} runs.`);
      for (const e of r.errors) out(`not read: ${e}`);
      return r.errors.length ? 1 : 0;
    }
    if (sub === 'import') {
      if (!name) { out(ROLE_HELP); return 2; }
      const c = mergeRemote(store(root, s), jsonNamed(name) as never, s.now);
      out(`imported ${c.findings} new or changed findings, ${c.items} Inbox items and ${c.runs} runs; onecrew inbox lists them.`);
      return 0;
    }
    if (sub === 'eval') return await evalCommand(args, root, out, s);
    if (sub === 'setup') {
      const objectives = valuesOf(args, 'objective');
      if (!name) {
        out(Object.entries(PROFILES).map(([k, p]) => `${k.padEnd(16)} ${p.label}: ${p.roles.join(', ')}`).join('\n'));
        out('onecrew role setup <profile> [--objective "<text>"]... switches on the profile\'s roles in propose mode with a starter budget.');
        return 0;
      }
      const r = applyProfile(where(root, s), name, objectives.length ? { objectives } : {});
      out(`${r.profile}: ${r.on.length ? `switched on ${r.on.join(', ')}, each proposing only, at most $${STARTER_MONTHLY_CAP} a month, telling you only when it finds something` : 'no role switched on'}.`);
      if (r.workflows.length) out(`They take their steps in these workflows, and you decide at each gate: ${r.workflows.map((w) => `${w.id} (${w.roles.join(', ')})`).join('; ')}. Start one: onecrew workflow start <id> "<goal>".`);
      for (const n of r.needs) out(`${n.role} is not on: it ${n.missing.join('; ')}.`);
      return 0;
    }
    if (sub === 'objectives') {
      const list = positional(args).slice(1);
      if (!list.length) { const cur = settings.objectives ?? []; out(cur.length ? cur.map((x) => `- ${x}`).join('\n') : 'No objectives yet: onecrew role objectives "<objective>" ["<objective>"]...'); return 0; }
      out(`Objectives: ${setObjectives(root, list).join('; ')}. The CPO and CEO read them on their next run.`);
      return 0;
    }
    if (sub === 'place') { if (!name || !file) { out(ROLE_HELP); return 2; } out(placeRole(where(root, s), name, file)); return 0; }
    if (sub === 'repositories') {
      const list = positional(args).slice(1);
      if (!list.length) out(settings.repositories?.length ? settings.repositories.join('\n') : 'No repositories yet: onecrew role repositories <owner/name>...');
      else out(setRepositories(root, list[0] === 'none' ? [] : list));
      return 0;
    }
    if (sub === 'watch') {
      // A named runner starts only the roles placed on it that the engine reads for; without one, the company server's are left to it.
      const runner = flag(args, 'runner');
      const enabled = settings.enabled.filter((n) => (runner ? settings.placement?.[n] === runner && loaded.packs.find((p) => p.name === n)?.runner.startsWith('builtin:') : settings.placement?.[n] !== 'company-server'));
      const st = store(root, s);
      const now = s.now ?? Date.now();
      let started = 0;
      const called = new Set<string>();
      // Unanswered notes past their deadline move up first, so a role started below reads its notes as they now stand.
      const moved = escalateOverdue(st, loaded.packs, enabled, deadlines(settings), now);
      for (const m of moved) {
        out(`${m.note} moved from ${m.from} to ${m.to ?? 'your Inbox'} after ${m.age} without an answer: ${m.why}`);
        // Issue 279: the delivery rules hear of each move, by ids, roles, age and why; never the note's detail or evidence.
        send(root, { key: `escalated:${m.note}`, source: m.from, kind: 'escalated', severity: m.severity, title: `${m.note} moved from ${m.from} to ${m.to ?? 'a person'} after ${m.age} (${m.why}): ${m.title}`, ...(m.item ? { item: m.item } : {}) }, s.home ? { home: s.home, now } : { now });
      }
      for (const { event, roles } of newEvents(st, s.api ?? ghApi, loaded.packs, { ...settings, enabled })) {
        for (const role of roles) {
          const p = loaded.packs.find((x) => x.name === role)!;
          if (unconnected(p, settings).length) continue;
          const what = `${event.kind} in ${event.repo}, ${event.title}`;
          // An agent role reads everything that is new, so several events at once start it once.
          if (!p.runner.startsWith('builtin:') && called.has(role)) { out(`${what}: ${role} already ran for the events before it`); continue; }
          called.add(role);
          const said: string[] = [];
          const r = await runAny(root, p, s, event.key, settings, (t) => said.push(t));
          if (r.ran) started++;
          out(r.ran && r.code === 0 ? `${what}: ran ${role}` : `${what}: ${said.join(' ')}`);
        }
      }
      if (!started && !moved.length) out('nothing new for the roles that are on');
      return 0;
    }
    if (!name) { out(ROLE_HELP); return 2; }
    const pack = find();
    if (!pack) { out(`no role '${name}'; onecrew role list shows them`); return 1; }
    if (sub === 'show') {
      out(`${pack.title} (${pack.name}, ${pack.origin}${pack.path ? ` at ${pack.path}` : ''}): ${pack.description}`);
      const behind = behindNote(pack);
      if (behind) out(`${behind}: compare it with the built-in and take what you want; nothing in your copy was changed`);
      out(`reads: ${pack.sources.join(', ')}`);
      out(`may produce: ${pack.outputs.map((o) => `${o} (${pack.autonomy[o] ?? 'report'})`).join(', ')}`);
      out(`runs: ${pack.cadence ?? 'on demand'}${pack.events.length ? `, and on ${pack.events.join(', ')}` : ''}; budget $${pack.budget.run} a run, $${pack.budget.month} a month`);
      if (pack.reportsTo.length) out(`reports to: ${pack.reportsTo.join(', ')}`);
      if (pack.watches.length) out(`watches: ${pack.watches.join(', ')} (it hears about these whoever finds them)`);
      const raised = [...new Set(store(root, s).findings().filter((f) => f.role === pack.name).map((f) => f.kind))];
      const heard = loaded.packs.filter((p) => p.name !== pack.name).flatMap((p) => p.watches.filter((k) => raised.includes(k)).map((k) => `${p.name} (${k})`));
      if (heard.length) out(`its findings also go to the roles that watch their kind: ${heard.join(', ')}`);
      out(tierLine(pack, s));
      out(limitsLine(settings));
      const missing = unconnected(pack, settings);
      if (missing.length) out(`cannot run here yet: it ${missing.join('; ')}`);
      out('');
      for (const l of pack.instructions.split('\n')) out(l);
      return 0;
    }
    if (sub === 'on') {
      const budget = flag(args, 'month-budget'), given = { repositories: valuesOf(args, 'repository'), objectives: valuesOf(args, 'objective'), spending: valuesOf(args, 'spent-in').map((x) => x.replace('=', ',')).join('\n'), ...(budget !== undefined ? { monthBudget: Number(budget) } : {}) };
      if (args.includes('--connect') || given.repositories.length || given.objectives.length || given.spending || budget !== undefined) for (const l of makeReady(root, pack, given)) out(l);
      const lacks = setupOf(pack, readSettings(root));
      out(switchRole(where(root, s), name, true));
      if (readSchedule(root).jobs.some((j) => j.role === name && !j.runner) && !(await ticking(root, s.home))) out('This computer does not run scheduled jobs yet, so it will not start by itself. Turn that on once: onecrew schedule install');
      if (lacks.ask.length) out(`It has nothing to work from yet: onecrew role on ${name} ${lacks.ask.map((x) => optionFor[x]).join(' ')}`);
      return 0;
    }
    if (sub === 'off') { out(switchRole(where(root, s), name, false)); return 0; }
    if (sub === 'customize') {
      const c = Object.fromEntries((['instructions', 'account', 'model', 'effort'] as const).flatMap((k) => { const v = flag(args, k); return v === undefined ? [] : [[k, v === 'none' ? '' : v]]; }));
      if (Object.keys(c).length) { out(customizeRole(where(root, s), name, c, new AgentOpsStore(join(s.home ?? dataHome(), 'agentops')).accounts())); return 0; }
      if (pack.runner !== 'agent') { out(`${pack.title} is worked out by OneCrew OS itself, with no agent to instruct.`); return 0; }
      const uses = settings.agents?.[name];
      out(settings.instructions?.[name] ? `The company tells ${pack.title}: ${settings.instructions[name]}` : `${pack.title} works by its own instructions only.`);
      out(`It works with ${[uses?.account ?? 'whichever account has room', uses?.model ?? `a ${pack.model} model`, ...(uses?.effort ? [`${uses.effort} thinking`] : [])].join(', ')}.`);
      return 0;
    }
    if (sub === 'schedule') {
      const at = args.slice(args.indexOf(name) + 1).filter((x) => !x.startsWith('--')).join(' ');
      out(at ? scheduleRole(where(root, s), name, at) : `${pack.title} runs ${pack.cadence ?? 'only when somebody asks it to'}${pack.usual ? `; its usual time is ${pack.usual}` : ''}.`);
      return 0;
    }
    if (sub === 'results') { out(resultsHere(s.home ?? dataHome(), `role:${name}`, file)); return 0; }
    const missing = unconnected(pack, settings);
    if (sub === 'prompt') { const st = store(root, s); out(buildPrompt(pack, [], notesFor(st, pack.name), movedFrom(st, pack.name), limitsIn(settings), toldBy(root, pack, settings))); return 0; }
    if (sub === 'run' || sub === 'record') {
      if (missing.length) { out(`${name} cannot run here: it ${missing.join('; ')}`); return 1; }
      const trigger = flag(args, 'trigger') ?? 'manual';
      if (!TRIGGER.test(trigger)) { out('--trigger is a short name such as schedule or ci-failed:owner/name:123'); return 2; }
      if (sub === 'run') {
        const since = (s.now ?? Date.now()) - 1, r = await runAny(root, pack, args.includes('--evidence-only') ? { ...s, apart: true } : s, trigger, settings, out, json);
        // On a server each person has their own places, so the server hands results over itself.
        const left = r.ran && !args.includes('--evidence-only') ? roleResult(pack.name, pack.title, store(root, s).items(), since) : undefined;
        if (left) for (const l of await deliverHere(root, left, { ...(s.home ? { home: s.home } : {}), ...(s.api ? { api: s.api } : {}) })) if (!json) out(l);
        return r.code;
      }
      if (!file) { out(ROLE_HELP); return 2; }
      const spentText = flag(args, 'spent');
      const spent = spentText === undefined ? 0 : Number(spentText);
      if (!(spent >= 0)) { out('--spent is the dollars the run cost, 0 or more'); return 2; }
      return store_(root, pack, s, jsonNamed(file) as never, trigger, spent, out, json);
    }
  } catch (e) { out((e as Error).message); return 1; }
  out(ROLE_HELP);
  return 2;
}

const when = (t: number): string => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

export async function inboxCommand(args: string[], root: string, out: (t: string) => void, s: RoleSeams = {}): Promise<number> {
  const [sub = 'list', id] = positional(args);
  const st = store(root, s);
  const settings = readSettings(root);
  const finding = (fid?: string): Finding | undefined => st.findings().find((f) => f.id === fid);
  try {
    if (sub === 'list') {
      const role = flag(args, 'role');
      if (role !== undefined && !ROLE_NAME.test(role)) { out('--role is a role name, such as team-lead'); return 2; }
      if (args.includes('--json')) {
        // JSON stays this workspace's own items, which the inbox commands can answer.
        if (!scopeView(root, s.home).here) { out('[]'); return 0; }
        out(JSON.stringify(inbox(st, args.includes('--all'), role)));
        return 0;
      }
      const wide = await wideFor(root, s.home, s.http);
      if (wide) {
        out(wide.note);
        // Notes sent to one role are this workspace's own; the hub's summaries do not say who a note went to.
        const others = role === undefined ? wideItems(wide, args.includes('--all')) : [];
        for (const i of others) out(`${i.workspace}/${i.id}  ${i.severity.padEnd(8)} ${i.kind.padEnd(8)} ${i.role.padEnd(18)} ${i.title}${i.status !== 'open' ? `  (${i.status})` : ''}`);
        if (!wide.here) { if (!others.length) out(`Nothing waits for you in ${wide.scope}.`); return 0; }
        if (others.length) out('This workspace:');
      }
      const items = inbox(st, args.includes('--all'), role);
      for (const i of items) out(`${i.id}  ${i.severity.padEnd(8)} ${i.kind.padEnd(8)} ${i.role.padEnd(18)} ${i.title}${i.status !== 'open' ? `  (${i.status}${i.result ? `: ${i.result}` : ''})` : ''}`);
      if (!items.length) out(role ? `No notes wait for ${role}.` : 'The Inbox is empty: nothing waits for you. onecrew role list shows the roles.');
      return 0;
    }
    if (sub === 'paused') {
      const all = pausesView(where(root, s));
      for (const p of all) out(`${p.id}  ${p.words}  ${p.until === undefined ? 'until you resume it' : `until ${new Date(p.until).toISOString().slice(0, 10)}`}, kept out ${p.held} time${p.held === 1 ? '' : 's'}${p.by ? `, by ${p.by}` : ''}  (onecrew inbox resume ${p.id})`);
      if (!all.length) out('Nothing is paused. onecrew inbox pause <id> keeps an item, or everything like it, out of the Inbox for a while.');
      return 0;
    }
    if (sub === 'resume') { if (!id) { out('say which: onecrew inbox paused lists them'); return 2; } out(resumePause(where(root, s), id)); return 0; }
    const it = st.items().find((i) => i.id === id);
    if (!it) { out(id ? `no Inbox item ${id}` : INBOX_HELP); return id ? 1 : 2; }
    const f = finding(it.findingId);
    const reviewLines = (): string[] => (it.post || it.message ? inboxEntries(where(root, s), true).find((e) => e.id === it.id)?.wouldWrite ?? [] : []);
    const asId = flag(args, 'by');
    const stated = flag(args, 'authority');
    const as = asId ? { as: { id: asId, ...(stated ? { authority: stated } : {}) } } : {};
    if (sub === 'show') {
      out(`${it.id} ${it.kind} from ${it.role}, ${it.severity}, ${it.status}, updated ${when(it.updatedAt)}: ${it.title}`);
      for (const l of it.text ?? []) out(`  ${l}`);
      if (f) {
        out(`finding ${f.id} (${f.status}, seen ${f.seen} times, confidence ${f.confidence})${f.detail ? `: ${f.detail}` : ''}`);
        for (const e of f.evidence) out(`  evidence ${e.source}: ${e.ref}`);
        for (const h of f.history) out(`  ${when(h.at)} ${h.change}`);
        for (const l of preview(settings, f)) out(l);
      }
      for (const l of reviewLines()) out(l);
      if (it.status === 'open' && !it.to) for (const c of pauseChoices(it, f)) out(`not now: onecrew inbox pause ${it.id}${c.scope === 'same' ? '' : ` --only ${c.scope}`}   ${c.words}`);
      if (it.reason) out(`rejected: ${it.reason}`);
      if (it.by) out(`answered by ${it.by}${it.authority ? ` as ${it.authority}` : ''}`);
      return 0;
    }
    if (sub === 'send') {
      const places = positional(args)[2];
      if (!places) { out('say where: onecrew inbox send <id> github:<owner/name>, drive:<folder>, slack, teams, telegram, whatsapp or discord'); return 2; }
      for (const l of await sendHere(root, { of: `role:${it.role}`, title: it.title, lines: [...(f ? f.detail.split('\n') : []), ...(it.text ?? [])], at: it.updatedAt, found: true }, places, { ...(s.home ? { home: s.home } : {}), ...(s.api ? { api: s.api } : {}) })) out(l);
      return 0;
    }
    if (sub === 'approve') {
      const change = Object.fromEntries((['to', 'repo', 'folder', 'app', 'type', 'title', 'text'] as const).flatMap((k) => (flag(args, k) ? [[k, flag(args, k)!]] : [])));
      if (!args.includes('--yes')) {
        if (it.post || it.message || (!Object.keys(change).length && it.kind === 'review')) for (const l of it.post || it.message ? reviewLines() : preview(settings, f)) out(l);
        else { const d = settled(draftOf(it, f, settings), change); for (const l of [promise(d, f), '', d.text]) out(l); }
        out(`Nothing was written. To write it: onecrew inbox approve ${it.id} ${Object.entries(change).map(([k, v]) => `--${k} ${JSON.stringify(v)} `).join('')}--yes`);
        return 0;
      }
      const done = await answerItem(where(root, s), it.id, 'approve', { ...as, ...(Object.keys(change).length ? { change } : {}), ...(s.api ? { api: s.api } : {}), ...(s.now !== undefined ? { now: s.now } : {}) });
      out(`${done.id}: ${done.result}${done.url ? ` ${done.url}` : ''}`);
      return 0;
    }
    if (sub === 'reject') { const r = await answerItem(where(root, s), it.id, 'reject', { ...as, reason: flag(args, 'reason') ?? '', ...(s.now !== undefined ? { now: s.now } : {}) }); out(`${r.id} rejected; ${f ? `${f.id} is dismissed and comes back only if it gets worse.` : 'it will not be shown again.'}`); return 0; }
    if (sub === 'pause') { out(pauseItem(where(root, s), it.id, { ...as, ...(flag(args, 'for') ? { length: flag(args, 'for')! } : {}), ...(flag(args, 'only') ? { scope: flag(args, 'only')! } : {}), ...(s.api ? { api: s.api } : {}), ...(s.now !== undefined ? { now: s.now } : {}) })); return 0; }
    if (sub === 'return') { const r = await answerItem(where(root, s), it.id, 'return', { ...as, reason: flag(args, 'reason') ?? '', ...(s.now !== undefined ? { now: s.now } : {}) }); out(`${r.id} sent back to ${r.role} with your reason; it comes back to you when ${r.role} next finds it.`); return 0; }
    if (sub === 'done') { const r = await answerItem(where(root, s), it.id, 'done', { ...as, ...(s.now !== undefined ? { now: s.now } : {}) }); out(`${r.id} is done; nothing was created or sent.`); return 0; }
  } catch (e) { out((e as Error).message); return 1; }
  out(INBOX_HELP);
  return 2;
}
