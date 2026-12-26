/** `onecrew qa`: test cases in plain words, and the runs that carry them out. */
import { secretLine } from '../storage/secret-line.ts';
import type { SecretStore } from '../storage/types.ts';
import { accountStates, removeAccount, setAccount } from './accounts.ts';
import { join } from 'node:path';
import { linkedIssues } from '../board/reconcile.ts';
import { addNote, RoleStore } from '../roles/store.ts';
import { QA_ROLE } from './propose.ts';
import { askModel, type Ask } from '../agentops/ask.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import { originRepo } from '../hub/report.ts';
import { dataHome } from '../paths.ts';
import type { ServiceControl } from '../repo/commands.ts';
import { discoverProjects, loadConfig } from '../workspace.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { parseFlags } from '../flags.ts';
import { saveApp } from './app.ts';
import { CASE_SCHEMA, caseText, pick, readCases, TARGETS, type Case, type Target } from './cases.ts';
import { acceptDraft, dropDraft, readDrafts, type Draft } from './plan.ts';
import { draftCases, noRoutes } from './draft.ts';
import { openTrace } from './trace.ts';
import { startPull, startRun } from './start.ts';
import { taskAgent, type Agent } from './agent.ts';
import { runCases, type RunDeps } from './run.ts';
import { checkedUpTo, fixesSince, postFix } from './findings.ts';
import { QaRuns, summary, type CaseRun } from './runs.ts';
import { needsTest, openPulls, pullRecords, readPull, testPull, type Pull } from './pull.ts';
import { writeWorkflow } from './ci.ts';
import { autopilot, setAutopilot } from './auto.ts';
import { afterPull, rework, type ReworkRunner } from './rework.ts';
import { follow, MOMENTS, setFlow, type Moment } from './flow.ts';
import { ghIn, type Gh } from '../git/github.ts';
import { VERSION } from '../daemon/supervisor.ts';
import { installWebTools, missingForWeb, WEB_TOOLS } from './tools.ts';
import { prepare, type PrepareIO } from './prepare.ts';
import { routesIn } from './routes.ts';
import { selected } from '../devices.ts';
import { casesOn, deployedOn, environmentNamed, placeContext, sayOn } from './place.ts';
import { missingForPhone } from './phone.ts';
import { flowOf, inEnvironment, qaSettings } from './settings.ts';

export const QA_HELP = `onecrew qa cases [<case>|tag:<tag>|issue:<n>|module:<path>]   the test cases of this repository, in qa/cases; one is shown whole
onecrew qa plan --from <file.md>    draft cases from a requirements or manual test document
onecrew qa plan --prompt "<what to test>" [--run]    cases from your own words; --run carries them out at once
onecrew qa plan --issue <n> [--repo <owner/name>]   a case from an issue: its acceptance criteria, and a bug's steps to reproduce
onecrew qa plan --module <path> [--pick 1,3|all]    the pages or screens of a part of the app; a case for the ones you pick
      --target ${TARGETS.join('|')}   what the cases run on, web when not said
onecrew qa plan list | show <D-n> | accept <D-n> [<case> ...] | reject <D-n>   nothing is written to the repository before you accept it
onecrew qa run <case>|tag:<tag>|issue:<n>|module:<path>|all [--on <environment>] [--headed] [--fresh] [--background]   carry the cases out, each in a browser of its own or on the phone chosen with onecrew devices select; --on runs them on an environment such as staging instead of this computer's app (onecrew release env), --headed shows its window, --fresh asks an agent for every step instead of repeating the saved script, --background goes on without you and tells you in the Inbox
onecrew qa env <environment> [--cases "<case> tag:<tag> all"] [--post] [--deployed <commit>]   test the app where it runs, such as dev, staging or production, with the cases set for that environment; --post says it on the commit deployed there
onecrew qa run draft:<D-n>          carry out drafted cases without saving them to the repository
onecrew qa pr <n> [--on <environment>] [--post] [--fork] [--background]   test a pull request by itself: the cases of its issues, of the parts it touches and tagged smoke, and new ones from its acceptance criteria or test plan; --post says the result on the pull request, on its issues and as a check on the commit
onecrew qa pr --open [--post]       test every open pull request with a commit that is not tested yet; a schedule does this for you
onecrew qa pr list                  each pull request tested here and how it ended
onecrew qa rework <n> [--post]      let an agent fix what failed on the branch of a pull request, and test it again
onecrew qa flow                     what follows a test: board column, labels, review and who does the rework
onecrew qa flow started|passed|failed [--status <column>] [--add-label <a,b>] [--remove-label <a,b>] [--review] | --clear   change it; --review asks for changes after a failure and approves after a pass
onecrew qa flow rework --by agent|person [--no-ask] [--rounds 2]   an agent reworks a failed pull request; it asks in the Inbox first unless --no-ask is given
onecrew qa auto on|off [--every 15m]   test every pull request by itself on this computer
onecrew qa ci [--force]             write the GitHub Actions workflow that does the same without a computer of yours
onecrew qa verify [--since <commit>] [--post]   run the cases of the issues that new commits refer to; --post says the result on each issue
onecrew qa runs                     the latest runs
onecrew qa show <Q-id> [<case>]     what each step showed, what was checked and where the evidence is
onecrew qa trace <Q-id> <case>      open a web case's trace in Playwright's viewer
onecrew qa pause <Q-id> | go <Q-id> | stop <Q-id>
onecrew qa setup [--yes]            what a run needs on this computer; --yes installs Playwright into onecrew's own folder
onecrew qa app [<project>] --url <address> [--start "<command>"] [--install "<command>"] [--preview <address>]   where the app answers, and how a pull request's own copy of it is started or where its preview is
onecrew qa account [list]           the test accounts of each project and environment, and which values are set; no value is ever shown
onecrew qa account set <account>.<field> [--project <project>] [--on <environment>]   keep one value, such as user.password, in this computer's secret store; it is read from the terminal or a pipe. The field authenticator takes the setup key of an authenticator app, and a test gets its codes
onecrew qa account remove <account> [--project <project>] [--on <environment>]   forget it
onecrew qa ready [<project>]        whether a project's app, services and test accounts are ready, as .onecrew/qa.json describes them
onecrew qa schema                   the JSON schema of a case, for your editor`;

export interface QaIO { /** Replaced in tests: where the test accounts are kept, and what a person types unseen. */ secrets?: SecretStore; secretLine?: () => Promise<string>; out: (t: string) => void; services?: ServiceControl; env?: NodeJS.ProcessEnv; now?: () => number; home?: string; api?: GitHubApi; /** Replaced in tests; the model set for the kind \`test\` otherwise. */ ask?: Ask; agent?: Agent; /** Replaced in tests. */ rework?: ReworkRunner; gh?: Gh; /** Opens a program for the person, such as the trace viewer. */ open?: (cmd: string, args: string[]) => void }

/** What a run needs to get a project of this workspace ready. */
export function preparing(root: string, io: Pick<QaIO, 'out' | 'services' | 'env' | 'home' | 'secrets'>): PrepareIO {
  return { root, ...(io.home ? { home: io.home } : {}), ...(io.secrets ? { secrets: io.secrets } : {}), settings: qaSettings(root), env: io.env ?? process.env, log: io.out, ...(io.services ? { services: io.services } : {}), folder: (name) => { try { return discoverProjects(root, loadConfig(root)).find((p) => p.name === name)?.dir; } catch { return undefined; } } };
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
  if (!f.has('from') && !f.has('issue') && !f.has('prompt') && module !== undefined && !f.one('pick')) {
    const routes = routesIn(root, module);
    if (!routes.length) { out(noRoutes(module)); return 1; }
    out([...routes.map((r, i) => `${String(i + 1).padStart(3)}  ${r.path}  ${r.file}`), '', `onecrew qa plan --module ${module} --pick 1,3 drafts a case for the ones you name, --pick all for every one.`].join('\n'));
    return 0;
  }
  const draft = await draftCases(root, {
    ...(f.has('prompt') ? { prompt: f.one('prompt')! } : f.has('from') ? { from: f.one('from')! } : f.has('issue') ? { issue: Number(f.one('issue')) } : module !== undefined ? { module, pick: f.one('pick')! } : {}),
    ...(f.one('repo') ? { repo: f.one('repo')! } : {}), target,
  }, { now, ...(home ? { home } : {}), ...(io.api ? { api: io.api } : {}), ...(io.ask ? { ask: io.ask } : {}) });
  if (f.has('run')) { out(`${draft.id}: ${draft.cases.length} ${draft.cases.length === 1 ? 'case' : 'cases'} written`); return qaCommand(['run', `draft:${draft.id}`, ...(f.one('on') ? ['--on', f.one('on')!] : []), ...(f.has('background') ? ['--background'] : [])], root, io); }
  out(draftLines(draft).join('\n'));
  return 0;
}

/** Tests one pull request, or every open one that still needs it. */
async function pullCommand(root: string, f: ReturnType<typeof parseFlags>, rest: string[], io: QaIO): Promise<number> {
  const { out, home } = io, api = io.api ?? ghApi, repo = f.one('repo') ?? originRepo(root), now = io.now ?? Date.now;
  if (rest[0] === 'list') {
    const all = pullRecords(root, home);
    out(f.has('json') ? JSON.stringify(all, null, 2) : all.length ? all.map((r) => `#${r.number}  ${r.outcome}  ${r.sha.slice(0, 9)}  ${r.title}${r.said ? `\n  ${r.said}` : ''}${r.run ? `  (onecrew qa show ${r.run})` : ''}`).join('\n') : 'No pull request was tested here yet.');
    return 0;
  }
  if (!repo) throw new Error('this repository has no GitHub remote; name one with --repo <owner/name>');
  const again = rest[0] === 'rework', n = Number(rest[again ? 1 : 0]?.replace(/^#/, ''));
  if ((again || !f.has('open')) && !(Number.isInteger(n) && n > 0)) throw new Error('name a pull request by its number, or --open for every open one');
  const on = f.one('on') === 'local' ? undefined : f.one('on');
  if (on) inEnvironment(qaSettings(root), on);
  if (f.has('background') && !f.has('open')) { await startPull(root, n, [...(on ? ['--on', on] : []), ...(f.has('post') ? ['--post'] : []), ...(f.has('fork') ? ['--fork'] : []), ...(f.one('repo') ? ['--repo', repo] : [])], io); out(`#${n} is tested in the background; the result comes to the Inbox${f.has('post') ? ' and on the pull request' : ''}.`); return 0; }
  let pulls: Pull[];
  if (f.has('open') && !again) {
    const known = pullRecords(root, home);
    pulls = openPulls(api, repo).filter((p) => !p.draft && !p.fork && needsTest(api, repo, p, known.find((x) => x.number === p.number), now()));
    if (!pulls.length) { out('Every open pull request is tested at its newest commit.'); return 0; }
  } else pulls = [readPull(api, repo, n)];
  const ask = io.ask ?? askModel(root, new AgentOpsStore(join(home ?? dataHome(), 'agentops')), { kind: 'test', itemId: 'qa:pull', title: 'Write test cases for a pull request' });
  let worst = 0;
  const flow = flowOf(qaSettings(root)), post = f.has('post'), gh = io.gh ?? ghIn(root, repo);
  // One after the other: each brings up its own copy of the app at the same address.
  for (let i = 0; i < pulls.length; i++) {
    let p = pulls[i]!;
    if (rest[0] === 'rework') {
      out(`#${p.number}: an agent works on ${p.branch}`);
      const w = await rework(root, p, { ...(home ? { home } : {}), now: now(), ...(io.rework ? { run: io.rework } : {}) });
      out(w.pushed ? `#${p.number}: ${w.said}` : `#${p.number}: nothing was pushed: ${w.said}`);
      if (!w.pushed) { addNote(new RoleStore(root, home), QA_ROLE.name, `Pull request #${p.number} needs a person`, [`The agent could not finish the rework: ${w.said}`.slice(0, 480), p.url], now()); return 2; }
      p = readPull(api, repo, p.number);
    }
    if (post) for (const l of follow({ gh, api, root, repo }, flow, 'started', p, linkedIssues(`${p.title}\n${p.body}`), 'onecrew QA started')) out(`  ${l}`);
    const r = await testPull(root, p, { repo, api, ask, deps: { ...running(root, io), repo, ...(io.env?.ONECREW_SCHEDULED || process.env.ONECREW_SCHEDULED ? { unwatched: true } : {}) }, ...(on ? { on } : {}), ...(TARGETS.includes(f.one('target') as Target) ? { target: f.one('target') as Target } : {}), ...(post ? { post: true } : {}), ...(f.has('fork') ? { fork: true } : {}) });
    if (f.has('json')) out(JSON.stringify({ number: p.number, sha: p.sha, outcome: r.outcome, said: r.said, run: r.run?.id, notes: r.notes }));
    else out(`#${p.number} ${r.outcome === 'nothing' ? 'has nothing to test' : r.outcome === 'blocked' ? 'could not be tested' : r.outcome}: ${r.said}${r.run ? `. onecrew qa show ${r.run.id} has the evidence.` : ''}${r.draft ? ` onecrew qa plan accept ${r.draft} keeps the ${r.made.length} new ${r.made.length === 1 ? 'case' : 'cases'}.` : ''}`);
    const then = afterPull(root, r, flow, { api, repo, now: now(), gh, ...(home ? { home } : {}), ...(post ? { post: true } : {}) });
    if (!f.has('json')) for (const l of then.said) out(`  ${l}`);
    // The next round starts at once, on the commit that was just tested.
    if (then.next === 'rework') { const code = await pullCommand(root, f, ['rework', String(p.number)], io); worst = Math.max(worst, code); continue; }
    worst = Math.max(worst, r.outcome === 'failed' ? 1 : r.outcome === 'blocked' ? 2 : 0);
  }
  return worst;
}

export async function qaCommand(args: string[], root: string, io: QaIO): Promise<number> {
  const { out } = io;
  try {
    const f = parseFlags(args, ['json', 'yes', 'headed', 'fresh', 'post', 'background', 'open', 'fork', 'run', 'force', 'review', 'clear', 'no-ask']);
    const [sub = 'help', ...rest] = f.pos;
    if (sub === 'help') { out(QA_HELP); return args.length ? 0 : 2; }
    if (sub === 'schema') { out(JSON.stringify(CASE_SCHEMA, null, 2)); return 0; }
    const runs = new QaRuns(root, io.home);
    if (sub === 'pr') return await pullCommand(root, f, rest, io);
    if (sub === 'rework') return await pullCommand(root, f, ['rework', ...rest], io);
    if (sub === 'flow') {
      const list = (n: string): string[] => (f.one(n) ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      const [part] = rest;
      if (part === 'rework') setFlow(root, 'rework', f.has('clear') ? null : { by: f.one('by') ?? 'agent', ask: !f.has('no-ask'), rounds: Number(f.one('rounds') ?? 2) });
      else if (part) {
        if (!(MOMENTS as readonly string[]).includes(part)) throw new Error(`name one of ${MOMENTS.join(', ')} or rework`);
        const add = list('add-label'), remove = list('remove-label');
        setFlow(root, part as Moment, f.has('clear') ? null : { ...(f.one('status') ? { status: f.one('status') } : {}), ...(add.length ? { addLabels: add } : {}), ...(remove.length ? { removeLabels: remove } : {}), ...(f.has('review') ? { review: part === 'passed' ? 'approve' : 'request-changes' } : {}) });
      }
      const now = flowOf(qaSettings(root));
      if (f.has('json')) { out(JSON.stringify(now, null, 2)); return 0; }
      for (const m of MOMENTS) { const v = now[m]; out(`${m}: ${v ? [v.status ? `column ${v.status}` : '', v.addLabels?.length ? `add ${v.addLabels.join(', ')}` : '', v.removeLabels?.length ? `remove ${v.removeLabels.join(', ')}` : '', v.review === 'approve' ? 'approve the pull request' : v.review ? 'ask for changes' : ''].filter(Boolean).join('; ') : 'the board and the labels stay as they are'}`); }
      out(`rework: ${now.rework.by === 'person' ? 'by a person' : `by an agent, up to ${now.rework.rounds} times${now.rework.ask ? ', after you say yes in the Inbox' : ', without asking'}`}`);
      return 0;
    }
    if (sub === 'auto') {
      if (rest[0] === 'on' || rest[0] === 'off') { out(setAutopilot(root, rest[0] === 'on', f.one('every') ?? '15m')); return 0; }
      const a = autopilot(root);
      out(a ? `On: every open pull request is tested ${a.at}${a.paused ? ', and it is paused' : ''}. onecrew qa auto off ends it.` : 'Off. onecrew qa auto on tests every open pull request by itself.');
      return 0;
    }
    if (sub === 'ci') {
      const w = writeWorkflow(root, qaSettings(root), VERSION, f.has('force'));
      out(w.written ? `Wrote ${w.file}. Add these repository secrets on GitHub, then commit it: ${w.secrets.join(', ')}.` : `${w.file} is there and was changed by hand, so it is left as it is; --force writes it again.`);
      return w.written ? 0 : 1;
    }
    if (sub === 'run') {
      const { cases, wrong } = readCases(root);
      // Drafted cases can be tried before anybody saves them.
      for (const w of rest) if (w.startsWith('draft:')) { const d = readDrafts(root, io.home).drafts.find((x) => x.id === w.slice(6)); if (!d) throw new Error(`there is no draft ${w.slice(6)}`); cases.push(...d.cases.map((c) => ({ ...c, source: w }))); }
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
    if (sub === 'env') {
      const s = qaSettings(root), wanted = rest[0] ?? '', on = environmentNamed(s, wanted), sha = f.one('deployed');
      // Hosts report previews and places nobody arranged tests for; that is no failure of theirs.
      if (!on && sha) { out(`No tests are arranged for ${wanted}, so nothing ran. onecrew release env set <name> --url <address> adds one.`); return 0; }
      if (!on) { inEnvironment(s, wanted); return 2; }
      const { cases, wrong } = readCases(root), named = f.one('cases')?.trim(), words = named ? named.split(/\s+/) : casesOn(root, on);
      for (const w of wrong) out(`! ${w.file}: ${w.errors.join('; ')}`);
      const picked = [...new Set(words.flatMap((w) => pick(cases, w)))], repo = f.one('repo') ?? originRepo(root), api = io.api ?? ghApi;
      if (f.has('post') && !repo) throw new Error('this repository has no GitHub remote; name one with --repo <owner/name>');
      const run = await runCases({ ...running(root, io, on), started: (r) => out(`${r.id}: ${picked.length} ${picked.length === 1 ? 'case' : 'cases'} on ${on}`) }, words.join(' '), picked);
      out(`${on}: ${summary(run)}. onecrew qa show ${run.id} has the evidence.`);
      for (const c of run.cases) if (c.state !== 'passed') out(`  ${c.id}: ${c.state}${c.reason ? `, ${c.reason}` : ''}`);
      if (f.has('post')) {
        const at = sha || deployedOn(api, repo!, on);
        if (at) { sayOn(api, repo!, at, on, run, summary(run)); out(`said on ${at.slice(0, 9)} as ${placeContext(on)}`); } else out(`GitHub knows no deployment to ${on}, so the result is said here only.`);
      }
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
    if (sub === 'app') {
      const given = Object.fromEntries((['url', 'start', 'install', 'preview'] as const).flatMap((k) => { const v = f.one(k); return v ? [[k, v]] : []; }));
      if (Object.keys(given).length) { out(saveApp(root, { ...(rest[0] ? { project: rest[0] } : {}), ...given })); return 0; }
      const all = Object.entries(qaSettings(root).projects);
      for (const [name, p] of all) out(`${name}  ${p.url ?? 'no web address'}${p.pulls?.start ? `   a pull request's copy: ${p.pulls.start}` : p.pulls?.preview ? `   previews: ${p.pulls.preview}` : ''}`);
      if (!all.length) out('No project says where its app answers. Say it: onecrew qa app --url http://localhost:3000');
      return 0;
    }
    if (sub === 'account' || sub === 'accounts') {
      const [what = 'list', name = ''] = rest, desk = { root, env: io.env ?? process.env, ...(io.home ? { home: io.home } : {}), ...(io.secrets ? { secrets: io.secrets } : {}) };
      const where = { ...(f.one('project') ? { project: f.one('project')! } : {}), ...(f.one('on') ? { on: f.one('on')! } : {}) };
      if (what === 'list') {
        const all = accountStates(desk);
        if (f.has('json')) { out(JSON.stringify(all, null, 2)); return 0; }
        for (const a of all) out(`${a.project}${a.on ? ` on ${a.on}` : ''}  ${a.who}: ${a.fields.map((x) => `${x.field} ${x.from === 'here' ? 'kept here' : x.from ? `from ${x.variable}` : 'missing'}`).join(', ')}`);
        if (!all.length) out('No test account yet. Add one: onecrew qa account set user.email, then onecrew qa account set user.password');
        return 0;
      }
      if (what === 'set') {
        const [who = '', field = '', more] = name.split('.');
        if (!who || !field || more !== undefined) throw new Error('name the account and the field, such as user.password');
        out(`${setAccount(desk, { ...where, who }, { [field]: await (io.secretLine ?? secretLine)() })}.`);
        return 0;
      }
      if (what === 'remove') { out(`${removeAccount(desk, { ...where, who: name })}.`); return 0; }
      throw new Error('onecrew qa account list, set <account>.<field> or remove <account>');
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
