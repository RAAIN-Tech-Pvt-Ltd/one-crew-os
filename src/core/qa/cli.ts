/** `onecrew qa`: test cases in plain words, and the runs that carry them out. */
import { join } from 'node:path';
import type { Ask } from '../agentops/ask.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import { originRepo } from '../hub/report.ts';
import { dataHome } from '../paths.ts';
import type { ServiceControl } from '../repo/commands.ts';
import { discoverProjects, loadConfig } from '../workspace.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { parseFlags } from '../flags.ts';
import { CASE_SCHEMA, caseText, pick, readCases, TARGETS, type Case, type Target } from './cases.ts';
import { acceptDraft, dropDraft, readDrafts, type Draft } from './plan.ts';
import { draftCases, noRoutes } from './draft.ts';
import { openTrace } from './trace.ts';
import { startRun } from './start.ts';
import { taskAgent, type Agent } from './agent.ts';
import { runCases, type RunDeps } from './run.ts';
import { checkedUpTo, fixesSince, postFix } from './findings.ts';
import { QaRuns, summary, type CaseRun } from './runs.ts';
import { installWebTools, missingForWeb, WEB_TOOLS } from './tools.ts';
import { prepare, type PrepareIO } from './prepare.ts';
import { routesIn } from './routes.ts';
import { selected } from '../devices.ts';
import { missingForPhone } from './phone.ts';
import { inEnvironment, qaSettings } from './settings.ts';

export const QA_HELP = `onecrew qa cases [<case>|tag:<tag>|issue:<n>|module:<path>]   the test cases of this repository, in qa/cases; one is shown whole
onecrew qa plan --from <file.md>    draft cases from a requirements or manual test document
onecrew qa plan --issue <n> [--repo <owner/name>]   a case from an issue: its acceptance criteria, and a bug's steps to reproduce
onecrew qa plan --module <path> [--pick 1,3|all]    the pages or screens of a part of the app; a case for the ones you pick
      --target ${TARGETS.join('|')}   what the cases run on, web when not said
onecrew qa plan list | show <D-n> | accept <D-n> [<case> ...] | reject <D-n>   nothing is written to the repository before you accept it
onecrew qa run <case>|tag:<tag>|issue:<n>|module:<path>|all [--on <environment>] [--headed] [--fresh] [--background]   carry the cases out, each in a browser of its own or on the phone chosen with onecrew devices select; --on runs them on an environment such as staging instead of this computer's app (onecrew release env), --headed shows its window, --fresh asks an agent for every step instead of repeating the saved script, --background goes on without you and tells you in the Inbox
onecrew qa verify [--since <commit>] [--post]   run the cases of the issues that new commits refer to; --post says the result on each issue
onecrew qa runs                     the latest runs
onecrew qa show <Q-id> [<case>]     what each step showed, what was checked and where the evidence is
onecrew qa trace <Q-id> <case>      open a web case's trace in Playwright's viewer
onecrew qa pause <Q-id> | go <Q-id> | stop <Q-id>
onecrew qa setup [--yes]            what a run needs on this computer; --yes installs Playwright into onecrew's own folder
onecrew qa ready [<project>]        whether a project's app, services and test accounts are ready, as .onecrew/qa.json describes them
onecrew qa schema                   the JSON schema of a case, for your editor`;

export interface QaIO { out: (t: string) => void; services?: ServiceControl; env?: NodeJS.ProcessEnv; now?: () => number; home?: string; api?: GitHubApi; /** Replaced in tests; the model set for the kind \`test\` otherwise. */ ask?: Ask; agent?: Agent; /** Opens a program for the person, such as the trace viewer. */ open?: (cmd: string, args: string[]) => void }

/** What a run needs to get a project of this workspace ready. */
export function preparing(root: string, io: Pick<QaIO, 'out' | 'services' | 'env'>): PrepareIO {
  return { root, settings: qaSettings(root), env: io.env ?? process.env, log: io.out, ...(io.services ? { services: io.services } : {}), folder: (name) => { try { return discoverProjects(root, loadConfig(root)).find((p) => p.name === name)?.dir; } catch { return undefined; } } };
}

/** Everything a run takes besides its cases. */
export function running(root: string, io: QaIO, on?: string): RunDeps {
  const repo = originRepo(root), env = io.env ?? process.env, ready = preparing(root, io);
  return { ...ready, ...(on ? { on, settings: inEnvironment(ready.settings, on) } : {}), ...(io.home ? { home: io.home } : {}), ...(io.now ? { now: io.now } : {}), ...(repo ? { repo } : {}), ...(env.ONECREW_SCHEDULED || env.ONECREW_QA_BACKGROUND ? { unwatched: true } : {}), ...(env.ONECREW_SCHEDULED ? { trigger: 'schedule' as const } : {}), agent: io.agent ?? taskAgent(root, new AgentOpsStore(join(io.home ?? dataHome(), 'agentops')), io.out) };
}

const caseLine = (c: Case): string => `${c.id}  ${c.name}\n  ${c.target}${c.project ? ` (${c.project})` : ''} ${c.start}  ${c.steps.length} steps, ${c.expect.length + c.checks.length} expected${c.tags.length ? `  ${c.tags.join(', ')}` : ''}${c.source ? `  from ${c.source}` : ''}`;
const mark = (met: boolean | undefined): string => (met === undefined ? '-' : met ? '+' : 'x');
function caseLines(c: CaseRun): string[] {
  return [
    `${c.state.toUpperCase()}  ${c.id}  ${c.name}`, ...(c.reason ? [`  ${c.reason}`] : []),
    ...c.steps.map((s) => `  ${s.state === 'done' ? '+' : s.state === 'failed' ? 'x' : '-'} ${s.n}. ${s.text}${s.saw ? `\n       ${s.saw}` : ''}${s.vision ? '\n       done from pictures of the screen' : ''}`),
    ...c.checks.map((k) => `  ${mark(k.met)} ${k.kind}: ${k.text}${k.saw && !k.met ? ` (${k.saw})` : ''}`),
    ...c.expect.map((e) => `  ${mark(e.met)} ${e.text}${e.saw ? `\n       ${e.saw}` : ''}`),
    ...(c.refused?.length ? [`  Its pages asked for ${c.refused.join(', ')}, which a test may not open.`] : []), ...c.notes.map((n) => `  ${n}`),
    ...(c.evidence.length ? [`  ${c.evidence.filter((e) => e.kind !== 'trace').map((e) => e.file).join(', ')}`] : []),
  ];
}
function draftLines(d: Draft): string[] {
  return [`${d.id}  from ${d.from}`, ...d.cases.flatMap((c) => ['', `# ${c.id}`, caseText(c).trimEnd()]), ...(d.notes.length ? ['', ...d.notes] : []), '', `Nothing is written yet. onecrew qa plan accept ${d.id} saves ${d.cases.length === 1 ? 'it' : 'them'} to qa/cases; name the cases to save only some.`];
}

async function planCommand(root: string, f: ReturnType<typeof parseFlags>, rest: string[], io: QaIO): Promise<number> {
  const { out, home } = io, now = (io.now ?? Date.now)();
  const [what, id = '', ...names] = rest;
  if (what === 'list') { const all = readDrafts(root, home).drafts; out(all.length ? all.map((d) => `${d.id}  ${d.cases.length} from ${d.from}`).join('\n') : 'No drafts wait for you.'); return 0; }
  if (what === 'show') { const d = readDrafts(root, home).drafts.find((x) => x.id === id); if (!d) throw new Error(`there is no draft ${id}`); out(draftLines(d).join('\n')); return 0; }
  if (what === 'accept') { for (const p of acceptDraft(root, id, names, home)) out(`wrote ${p}`); return 0; }
  if (what === 'reject') { dropDraft(root, id, home); out(`${id} is gone; nothing was written.`); return 0; }
  if (what) throw new Error(`'${what}' is not something qa plan does; see onecrew qa`);
  const target = (f.one('target') ?? 'web') as Target;
  if (!TARGETS.includes(target)) throw new Error(`--target is one of ${TARGETS.join(', ')}`);
  const module = f.one('module');
  // With no pages named, the command lists them and drafts nothing.
  if (!f.has('from') && !f.has('issue') && module !== undefined && !f.one('pick')) {
    const routes = routesIn(root, module);
    if (!routes.length) { out(noRoutes(module)); return 1; }
    out([...routes.map((r, i) => `${String(i + 1).padStart(3)}  ${r.path}  ${r.file}`), '', `onecrew qa plan --module ${module} --pick 1,3 drafts a case for the ones you name, --pick all for every one.`].join('\n'));
    return 0;
  }
  const draft = await draftCases(root, {
    ...(f.has('from') ? { from: f.one('from')! } : f.has('issue') ? { issue: Number(f.one('issue')) } : module !== undefined ? { module, pick: f.one('pick')! } : {}),
    ...(f.one('repo') ? { repo: f.one('repo')! } : {}), target,
  }, { now, ...(home ? { home } : {}), ...(io.api ? { api: io.api } : {}), ...(io.ask ? { ask: io.ask } : {}) });
  out(draftLines(draft).join('\n'));
  return 0;
}

export async function qaCommand(args: string[], root: string, io: QaIO): Promise<number> {
  const { out } = io;
  try {
    const f = parseFlags(args, ['json', 'yes', 'headed', 'fresh', 'post', 'background']);
    const [sub = 'help', ...rest] = f.pos;
    if (sub === 'help') { out(QA_HELP); return args.length ? 0 : 2; }
    if (sub === 'schema') { out(JSON.stringify(CASE_SCHEMA, null, 2)); return 0; }
    const runs = new QaRuns(root, io.home);
    if (sub === 'run') {
      const { cases, wrong } = readCases(root);
      for (const w of wrong) out(`! ${w.file}: ${w.errors.join('; ')}`);
      if (!rest.length) throw new Error('name a case, tag:<tag>, issue:<n>, module:<path> or all');
      const what = rest.join(' '), picked = [...new Set(rest.flatMap((w) => pick(cases, w)))];
      const on = f.one('on') === 'local' ? undefined : f.one('on');
      // Refused before anything starts in the background, where nobody would see why.
      if (on) inEnvironment(qaSettings(root), on);
      if (f.has('background')) { out(`${await startRun(root, args.filter((a) => a !== '--background'), io)} runs in the background. onecrew qa show or stop takes its number; the result comes to the Inbox.`); return 0; }
      const run = await runCases({ ...running(root, io, on), ...(f.has('headed') ? { headed: true } : {}), ...(f.has('fresh') ? { fresh: true } : {}), started: (r) => out(`${r.id}: ${picked.length} ${picked.length === 1 ? 'case' : 'cases'}`) }, what, picked);
      if (f.has('json')) out(JSON.stringify(run, null, 2)); else out(`${summary(run)}. onecrew qa show ${run.id} has the evidence.`);
      // As for every onecrew check: 1 is a finding, 2 means that it could not run.
      return run.cases.every((c) => c.state === 'passed') ? 0 : run.cases.some((c) => c.state === 'failed') ? 1 : 2;
    }
    if (sub === 'verify') {
      const { cases } = readCases(root), repo = f.one('repo') ?? originRepo(root), { fixes, head } = fixesSince(root, cases, repo, { ...(io.home ? { home: io.home } : {}), ...(f.has('since') ? { since: f.one('since')! } : {}) });
      if (f.has('post') && !repo) throw new Error('this repository has no GitHub remote; name one with --repo <owner/name>');
      if (!fixes.length) { checkedUpTo(root, head, io.home); out('No new commit refers to an issue that a case checks.'); return 0; }
      for (const x of fixes) out(`#${x.issue}: ${x.sha.slice(0, 9)} ${x.subject} (${x.cases.join(', ')})`);
      const run = await runCases({ ...running(root, io), trigger: 'fix' }, fixes.map((x) => `issue:${x.issue}`).join(' '), cases.filter((c) => fixes.some((x) => x.cases.includes(c.id))));
      if (f.has('post')) for (const x of fixes) { postFix(io.api ?? ghApi, repo!, x, run); out(`said on #${x.issue}`); }
      else out('Nothing was said on GitHub; --post does.');
      if (run.state === 'done') checkedUpTo(root, head, io.home);
      out(`${summary(run)}. onecrew qa show ${run.id} has the evidence.`);
      return run.cases.every((c) => c.state === 'passed') ? 0 : 1;
    }
    if (sub === 'runs') { const all = runs.list(); out(f.has('json') ? JSON.stringify(all, null, 2) : all.length ? all.map((r) => `${r.id}  ${new Date(r.startedAt).toLocaleString()}  ${r.what}  ${r.state === 'running' ? 'running' : summary(r)}`).join('\n') : 'No runs yet. onecrew qa run <case> starts one.'); return 0; }
    if (sub === 'show') {
      const run = runs.get(rest[0] ?? ''), some = rest[1] ? run.cases.filter((c) => c.id === rest[1]) : run.cases;
      if (!some.length) throw new Error(`${run.id} has no case ${rest[1]}`);
      out(f.has('json') ? JSON.stringify(rest[1] ? some[0] : run, null, 2) : [`${run.id}  ${run.what}  ${summary(run)}`, ...some.flatMap((c) => ['', ...caseLines(c)]), '', `Evidence: ${runs.folder(run.id)}`].join('\n'));
      return 0;
    }
    if (sub === 'trace') {
      openTrace(root, rest[0] ?? '', rest[1] ?? '', io);
      out('The trace opens in its own window.');
      return 0;
    }
    if (sub === 'pause' || sub === 'go' || sub === 'stop') { runs.control(rest[0] ?? '', sub); out(sub === 'pause' ? `${rest[0]} waits before its next action. onecrew qa go ${rest[0]} lets it go on.` : sub === 'go' ? `${rest[0]} goes on.` : `${rest[0]} stops before its next action.`); return 0; }
    if (sub === 'setup') {
      const missing = missingForWeb(root, io.home, io.env), needs = missing.filter((m) => m.how === 'onecrew qa setup'), names = Object.entries(WEB_TOOLS).map(([n, v]) => `${n} ${v}`).join(' and ');
      if (needs.length && f.has('yes')) { out(`Installing ${names} into onecrew's own folder.`); await installWebTools(io.home); return await qaCommand(['setup'], root, io); }
      for (const m of missing.filter((x) => !needs.includes(x))) out(`Missing: ${m.what}: ${m.how}`);
      if (needs.length) out(`Missing: Playwright. onecrew qa setup --yes installs ${names} from npm into onecrew's own folder; nothing else on this computer changes.`);
      if (!missing.length) out('Web cases can run here.');
      // Phones matter only to a repository that has an app for them.
      const phones = (['android', 'ios'] as const).filter((p) => Object.values(qaSettings(root).projects).some((x) => x[p])).map((p) => ({ name: p === 'ios' ? 'iOS' : 'Android', missing: missingForPhone(p, io.env ?? process.env, process.platform, p === 'ios' && selected(root, io.home)?.startsWith('ios-device:')) }));
      for (const p of phones) out(p.missing.length ? p.missing.map((m) => `Missing for ${p.name}: ${m.what}: ${m.how}`).join('\n') : `${p.name} cases can run here.`);
      return missing.length || phones.some((p) => p.missing.length) ? 1 : 0;
    }
    if (sub === 'ready') {
      const { name, origins, secrets, close } = await prepare(preparing(root, io), rest[0], [{ id: 'ready', name: 'ready', target: 'web', start: '/', needs: [], steps: [], expect: [], checks: [], tags: [] }]);
      await close();
      out(`${name} is ready. A test may open ${origins.join(', ')}${Object.keys(secrets).length ? `, and sign in with ${Object.keys(secrets).join(', ')}` : ''}.`);
      return 0;
    }
    if (sub === 'plan') return await planCommand(root, f, rest, io);
    if (sub === 'cases') {
      const { cases, wrong } = readCases(root);
      const some = rest[0] ? pick(cases, rest[0]) : cases;
      if (f.has('json')) { out(JSON.stringify({ cases: some, wrong }, null, 2)); return wrong.length ? 1 : 0; }
      for (const w of wrong) out(`! ${w.file}: ${w.errors.join('; ')}`);
      if (some.length === 1 && rest[0]) out(`qa/cases/${some[0]!.id}.yaml\n\n${caseText(some[0]!).trimEnd()}`);
      else out(some.length ? some.map(caseLine).join('\n') : 'No cases yet. onecrew qa plan drafts them from a document, an issue or a part of the app.');
      return wrong.length ? 1 : 0;
    }
    throw new Error(`'${sub}' is not something qa does; see onecrew qa`);
  } catch (e) { out(`qa: ${(e as Error).message}`); return args[0] === 'run' || args[0] === 'verify' ? 2 : 1; }
}
