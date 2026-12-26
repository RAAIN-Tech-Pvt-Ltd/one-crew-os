/** `onecrew release` (beyond draft and create) and `onecrew flag`. */
import { shellGate } from '../agentops/runner.ts';
import { nodeSpawner } from '../agentops/providers.ts';
import { onecrewEntry } from '../entry.ts';
import { parseFlags } from '../flags.ts';
import { findWorkspaceRoot } from '../workspace.ts';
import { places, removePlace, savePlace, type Place } from './environments.ts';
import { keepStep, verdict } from './verdict.ts';
import { AUTOMATED, automate, follow, recordText } from './follow.ts';
import { DEPLOY_WORKFLOW, deployWorkflow, runOnGitHub, setSecret, setUpCi } from './ci.ts';
import { ghIn, type Gh } from '../git/github.ts';
import { originRepo } from '../hub/report.ts';
import { spawnSync } from 'node:child_process';
import * as f from './flow.ts';
import { isBehind, recommendScheme, VERSION_GUIDE, versionNotes } from './versioning.ts';
import { addFlag, checkFlags, readFlags, removeFlag, setFlag } from './flags.ts';
import { ReleaseError } from './flow.ts';
import type { Environment, Release } from './flow.ts';

const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

export const RELEASE_USAGE = `onecrew release                        change notes since the last tag (release draft)
onecrew release status | next          where the release is, and the one thing to do now
onecrew release guide                  what 0.1.0, 1.0.0 and date versions mean, and which suits this project
onecrew release plan [patch|minor|major|1.2.3]   start one; without a part it is worked out from your commits
onecrew release cut                    freeze it on release/<version> (when release.branch is true)
onecrew release candidate              version files, CHANGELOG, commit, and the commit to be tested
onecrew release test ["<notes>"]       run the check and the QA cases on the candidate and record it
onecrew release verdict                go or no-go: what is known about the candidate, and what stands against it
onecrew release approve "<why>" [--anyway]   your go (a person only); --anyway when something stands against it
onecrew release no-go "<why>"          your no: fix it and make a new candidate      release abandon "<why>"
onecrew release publish [--push]       tag exactly the approved commit
onecrew release deploy|smoke <env>     run your command for that environment, and with smoke its QA cases     rollback <env> "<why>"
onecrew release env                    the environments a version goes through, how each is deployed and tested
onecrew release env set <name> [--url <address>] [--project <name>] [--deploy "<command>"] [--smoke "<command>"] [--rollback "<command>"] [--tests tag:smoke] [--only <tag>] [--approval yes|no] [--runs here|github]   add or change one; an empty value clears it
onecrew release env remove <name>
onecrew release ci [--yes]             the GitHub Actions workflow for environments that run on github; --yes writes it and makes the environments there
onecrew release secret <env> <NAME>    store a secret on GitHub for an environment; gh asks for it, and it is kept nowhere else
onecrew release automate [board|github on|off]   move the issues of a release on the project board, and make the release on GitHub
onecrew release record                 what went in, what was tested, who decided and where it went, as one document
onecrew release hotfix [tag]           a patch from a released tag
onecrew release finish                 close it
onecrew release metrics [--days 90]    delivery measures from what was recorded
onecrew release run                    do the steps that need no decision, until one does
Settings: "release" in .onecrew/standards.json (base, branch, versionFiles, check, tests, environments with deploy, smoke, rollback, tests)`;

export const FLAG_USAGE = `onecrew flag                           flags and where they are open
onecrew flag add <name> "<what it opens>" [--remove-by 2027-03-01]
onecrew flag on|off <name> <env>       open or close it (production needs a person)
onecrew flag remove <name>             onecrew flag check   (past their date, or no code mentions them)`;

export interface ReleaseIO {
  out: (t: string) => void;
  /** Asks the person; null when nobody can answer. */
  ask: ((q: string) => Promise<string>) | null;
  env?: NodeJS.ProcessEnv;
  /** Runs a shell command (replaced in tests). */
  run?: (command: string, cwd: string) => Promise<{ code: number; output: string }>;
  /** Runs `onecrew qa` with these words (replaced in tests). */
  qa?: (args: string[], cwd: string) => Promise<{ code: number; output: string }>;
  /** GitHub, for this repository (replaced in tests). */
  gh?: Gh;
}
const github = (io: ReleaseIO, root: string): Gh => io.gh ?? ghIn(root, originRepo(root));

const workspaceOf = (root: string): string => findWorkspaceRoot(root) ?? root;
const QA_MS = 3 * 60 * 60_000;
/** In a process of its own, which finds the workspace's services and agent as any `onecrew qa run` does. */
async function runQa(args: string[], cwd: string): Promise<{ code: number; output: string }> {
  const r = await nodeSpawner(process.execPath, [onecrewEntry(), 'qa', ...args], { cwd, env: process.env as Record<string, string>, input: '', timeoutMs: QA_MS });
  return { code: r.code, output: `${r.stdout}\n${r.stderr}`.trim() };
}

const agentSession = (env: NodeJS.ProcessEnv): boolean => !!(env.CLAUDECODE || env.ONECREW_AGENT);

async function sure(io: ReleaseIO, yes: boolean, question: string): Promise<void> {
  if (yes) return;
  if (!io.ask) throw new ReleaseError(`${question} Nobody can answer here: add --yes if you mean it.`);
  if (!/^y(es)?$/i.test((await io.ask(`${question} [y/N] `)).trim())) throw new ReleaseError('not done');
}

async function runShell(io: ReleaseIO, root: string, command: string): Promise<{ ok: boolean; output: string }> {
  io.out(`running: ${command}`);
  const result = await (io.run ?? shellGate)(command, root);
  if (result.output) io.out(result.output.split('\n').slice(-15).join('\n'));
  return { ok: result.code === 0, output: result.output };
}

async function onGitHub(io: ReleaseIO, root: string, r: Release, env: Environment, action: 'deploy' | 'rollback'): Promise<{ ok: boolean; output: string }> {
  io.out(`running on GitHub: ${action} ${env.name}`);
  const x = await runOnGitHub(root, r, env, action, github(io, root), io.out);
  io.out(x.output.split('\n').slice(-15).join('\n'));
  return { ok: x.code === 0, output: x.output };
}

/** The project's own command and then its QA cases, on this computer or on an environment. What failed is kept as a finding. */
async function proves(io: ReleaseIO, root: string, r: Release, o: { step: string; command?: string; github?: Environment; tests?: string; on?: string }): Promise<{ ok: boolean; note: string }> {
  const notes: string[] = [];
  if (o.command) {
    const x = o.github ? await onGitHub(io, root, r, o.github, 'deploy') : await runShell(io, root, o.command), commit = f.standing(r).candidate;
    keepStep(workspaceOf(root), r, { step: o.step, ok: x.ok, command: o.command, output: x.output, now: Date.now(), ...(commit ? { commit } : {}) });
    notes.push(`${o.command} ${x.ok ? 'passed' : 'failed'}`);
    if (!x.ok) { io.out('It is in the Inbox, with an issue ready to file: onecrew inbox'); return { ok: false, note: notes.join('; ') }; }
  }
  if (o.tests) {
    const args = ['run', ...o.tests.split(' '), ...(o.on ? ['--on', o.on] : [])];
    io.out(`running: onecrew qa ${args.join(' ')}`);
    const x = await (io.qa ?? runQa)(args, root), said = x.output.trim().split('\n');
    io.out(said.slice(-15).join('\n'));
    notes.push(`QA ${o.tests}: ${/(\d+ passed, .*?)\. onecrew qa show (Q-[\w-]+)/.exec(x.output)?.slice(1).join(', ') ?? said.at(-1) ?? 'it said nothing'}`);
    if (x.code !== 0) { io.out(x.code === 1 ? 'Each failed case is in the Inbox, with an issue ready to file: onecrew inbox' : 'Some cases could not run, so this proves nothing yet.'); return { ok: false, note: notes.join('; ') }; }
  }
  return { ok: true, note: notes.join('; ') };
}

function showVerdict(io: ReleaseIO, root: string, r: Release): boolean {
  const v = verdict(root, r, workspaceOf(root));
  for (const x of v.reasons) io.out(`  ${x.ok ? 'yes' : 'NO '}  ${x.what}: ${x.detail}`);
  io.out(v.go ? `Nothing stands against ${r.version}. The go is yours: onecrew release approve "<why>"` : `${r.version} is not ready. Fix it, or say no-go: onecrew release no-go "<why>"`);
  return v.go;
}

function envLines(e: Place): string {
  return [`${e.name}${e.approval ? '  (needs your go)' : ''}`, ...Object.entries(e.urls).map(([p, u]) => `  ${p}: ${u}`), ...(['deploy', 'smoke', 'rollback', 'tests'] as const).flatMap((k) => (e[k] ? [`  ${k}: ${e[k]}`] : [])), ...(e.runs === 'github' ? [`  runs on GitHub${e.secrets?.length ? `, with the secrets ${e.secrets.join(', ')}` : ''}`] : []), ...(e.only ? [`  only cases tagged ${e.only} may run there`] : [])].join('\n');
}
function envCommand(args: string[], root: string, io: ReleaseIO, json: boolean): number {
  const p = parseFlags(args, [], ['runs', 'url', 'deploy', 'smoke', 'rollback', 'tests', 'only']), [sub = 'list', name = ''] = p.pos, at = workspaceOf(root);
  if (sub === 'list') { const all = places(root, at); io.out(json ? JSON.stringify(all, null, 2) : all.map(envLines).join('\n')); return 0; }
  if (sub === 'remove') { removePlace(root, name, at); io.out(`${name} is no longer an environment here. Nothing that runs there was touched.`); return 0; }
  if (sub !== 'set') throw new ReleaseError(RELEASE_USAGE);
  const approval = p.one('approval');
  if (approval !== undefined && approval !== 'yes' && approval !== 'no') throw new ReleaseError('--approval is yes or no');
  const given = Object.fromEntries((['url', 'project', 'deploy', 'smoke', 'rollback', 'tests', 'only', 'runs'] as const).flatMap((k) => (p.one(k) !== undefined ? [[k, p.one(k)!]] : [])));
  io.out(`${envLines(savePlace(root, { name, ...given, ...(approval ? { approval: approval === 'yes' } : {}) }, at))}\nSaved. Commit .onecrew/standards.json and .onecrew/qa.json to share it.`);
  return 0;
}

function show(io: ReleaseIO, root: string, r: Release): void {
  const s = f.standing(r);
  io.out(`${r.kind} ${r.version}${r.from ? ` (after ${r.from})` : ''}${r.branch ? `  branch ${r.branch}` : ''}`);
  for (const e of r.events.slice(-8)) io.out(`  ${e.at.slice(0, 16).replace('T', ' ')}  ${e.what}${e.env ? ` ${e.env}` : ''}${e.commit ? `  ${e.commit.slice(0, 9)}` : ''}${e.note ? `  ${e.note.split('\n')[0]!.slice(0, 80)}` : ''}`);
  io.out(`  tested: ${s.tested ? 'yes' : 'no'}   approved: ${s.approved ? 'yes' : 'no'}   published: ${s.published ? 'yes' : 'no'}`);
  if (f.notMergedBack(root, r)) io.out(`  not yet in ${f.config(root).base}: merge ${r.branch} back, or the fix is lost in the next release`);
  const next = f.nextStep(root, r);
  io.out(`next: ${next.command}   (${next.why})`);
}

function environment(root: string, name: string | undefined): Environment {
  const all = f.config(root).environments;
  const found = all.find((e) => e.name === name);
  if (!found) throw new ReleaseError(`name an environment: ${all.map((e) => e.name).join(', ')}`);
  return found;
}

function start(root: string, io: ReleaseIO, kind: Release['kind'], version: string, from: string | null, branch: string | null): Release {
  if (f.releases(root).some((r) => r.version === version)) throw new ReleaseError(`release ${version} already has a record`);
  const open = f.releases(root).filter((r) => !f.closed(r) && r.kind === kind);
  if (open.length) throw new ReleaseError(`${open[0]!.version} is still open: finish or abandon it first`);
  const release: Release = { version, kind, from, branch, events: [] };
  f.record(root, release, { what: 'planned', commit: f.head(root) });
  show(io, root, release);
  return release;
}

/** One step. Returns false when it did not succeed. */
async function step(root: string, sub: string, words: string[], flags: Set<string>, io: ReleaseIO): Promise<boolean> {
  const env = io.env ?? process.env;
  const yes = flags.has('--yes');
  const c = f.config(root);
  if (sub === 'guide') {
    const suits = recommendScheme(root);
    io.out(VERSION_GUIDE);
    io.out(`\nHere: ${c.scheme === suits.scheme ? `${c.scheme}, and it suits this repository: ${suits.why}` : `${c.scheme} is in use. ${suits.scheme} would suit this repository better: ${suits.why}`}.`);
    return true;
  }
  if (sub === 'plan') {
    const s = f.suggest(root);
    const asked = words[0];
    const version = !asked ? s.version : asked === 'major' || asked === 'minor' || asked === 'patch' ? f.bump(s.since ? s.since.slice(c.tagPrefix.length) : s.version, asked) : asked.replace(/^v/, '');
    f.bump(version, 'patch'); // refuses anything that is not a version
    const before = s.since ? s.since.slice(c.tagPrefix.length) : null;
    if (before && isBehind(version, before)) throw new ReleaseError(`${version} is not after ${before}, the last release; a published number is never reused or lowered`);
    io.out(`${count(s.commits.length, 'commit')} since ${s.since ?? 'the start'}; suggested ${s.version} because ${s.why}.`);
    for (const note of versionNotes(version, before, c.scheme)) io.out(`Note: ${note}`);
    const suits = recommendScheme(root);
    if (!before && suits.scheme !== c.scheme) io.out(`Note: ${suits.scheme} may suit this project better, because ${suits.why}. See: release guide`);
    const dirty = f.dirty(root);
    if (dirty.length) io.out(`Note: ${count(dirty.length, 'uncommitted file')} ${dirty.length === 1 ? 'is' : 'are'} not part of any release until committed.`);
    const flagged = checkFlags(root);
    if (flagged.stale.length) io.out(`Note: flag(s) past their removal date: ${flagged.stale.join(', ')}`);
    if (!c.environments.some((e) => e.deploy)) io.out('Note: no deploy command is set, so deployments are recorded by you (release deploy <env>).');
    start(root, io, 'release', version, s.since, c.branch ? `release/${version}` : null);
    return true;
  }
  if (sub === 'hotfix') {
    const tag = words[0] ?? f.lastTag(root, c.tagPrefix);
    if (!tag) throw new ReleaseError('there is no released tag to fix');
    f.git(root, 'rev-parse', '--verify', '--quiet', `refs/tags/${tag}`);
    if (f.dirty(root).length) throw new ReleaseError('commit or stash your changes first: the hotfix starts from the released tag');
    const version = f.bump(tag.slice(c.tagPrefix.length), 'patch');
    const branch = `hotfix/${version}`;
    for (const r of f.releases(root).filter((x) => !f.closed(x) && x.kind === 'release' && x.events.some((e) => e.what === 'published'))) io.out(`Note: ${r.version} is still open.`);
    const records = f.releases(root);
    f.git(root, 'switch', '-c', branch, tag);
    // The records written on other branches come along, so the history stays whole.
    for (const r of records) if (!f.releases(root).some((x) => x.version === r.version)) f.save(root, r);
    start(root, io, 'hotfix', version, tag, branch);
    io.out(`You are on ${branch}. Commit the smallest fix with a test, then: onecrew release candidate`);
    return true;
  }
  const r = f.openRelease(root);
  const s = f.standing(r);
  switch (sub) {
    case 'cut': {
      if (!r.branch) throw new ReleaseError('release.branch is false: this repository releases from its base branch, with nothing to cut');
      if (f.dirty(root).length) throw new ReleaseError('commit or stash your changes first');
      f.git(root, 'switch', '-c', r.branch);
      f.record(root, r, { what: 'cut', commit: f.head(root) });
      io.out(`Cut ${r.branch}. From here only fixes go into ${r.version}.`);
      return true;
    }
    case 'candidate': {
      const on = f.git(root, 'branch', '--show-current');
      const wanted = r.branch ?? c.base;
      if (on !== wanted && !(r.branch === null && flags.has('--here'))) throw new ReleaseError(`switch to ${wanted} first (you are on ${on || 'a detached commit'})`);
      if (f.dirty(root).length) throw new ReleaseError('commit or stash your changes first: a candidate is a commit');
      const changed = c.versionFiles.filter((file) => f.writeVersion(root, file, r.version));
      f.changelog(root, r, new Date().toISOString().slice(0, 10));
      const files = [...changed, 'CHANGELOG.md'];
      f.git(root, 'add', '--', ...files);
      if (f.git(root, 'diff', '--cached', '--name-only')) {
        await sure(io, yes, `Commit ${files.join(', ')} as "chore(release): ${r.version}"?`);
        f.git(root, 'commit', '-q', '-m', `chore(release): ${r.version}`);
      }
      f.record(root, r, { what: 'candidate', commit: f.head(root) });
      io.out(`Candidate ${r.version} is ${f.head(root).slice(0, 9)}. Test this commit: onecrew release test`);
      return true;
    }
    case 'test': {
      if (!s.candidate) throw new ReleaseError('there is no candidate yet: onecrew release candidate');
      if (f.head(root) !== s.candidate || f.dirty(root).length) throw new ReleaseError('the files here are not the candidate. If you changed something, make a new candidate.');
      const proof = await proves(io, root, r, { step: 'test', command: c.check, ...(c.tests ? { tests: c.tests } : {}) });
      if (!proof.ok) {
        f.record(root, r, { what: 'test-failed', commit: s.candidate, note: proof.note });
        return false;
      }
      if (!proof.note && !words.length) throw new ReleaseError('no check command is set: say what you tested, onecrew release test "<notes>"');
      f.record(root, r, { what: 'tested', commit: s.candidate, note: [proof.note, words.join(' ')].filter(Boolean).join('; ') });
      io.out('Recorded as tested.');
      return true;
    }
    case 'approve': {
      if (agentSession(env)) throw new ReleaseError('a go decision is a person\'s. Run this in your own terminal.');
      if (!s.tested) throw new ReleaseError('the candidate has not passed its test; there is nothing to approve');
      if (!words.length) throw new ReleaseError('say why it is ready: onecrew release approve "<why>"');
      if (f.refused(r)) throw new ReleaseError('this candidate had a no-go; make a new one: onecrew release candidate');
      const known = verdict(root, r, workspaceOf(root)).reasons;
      if (!flags.has('--anyway')) {
        const against = known.filter((x) => x.blocks);
        if (against.length) throw new ReleaseError(`something stands against ${r.version}:\n${against.map((x) => `- ${x.what}: ${x.detail}`).join('\n')}\nFix it, or approve with --anyway and say why`);
      }
      f.record(root, r, { what: 'approved', commit: s.candidate, by: 'person', note: `${flags.has('--anyway') ? 'anyway: ' : ''}${words.join(' ')}`, reasons: known.map(({ what, ok, detail }) => ({ what, ok, detail })) });
      io.out(`Go for ${r.version}.`);
      return true;
    }
    case 'record': io.out(recordText(root, r)); return true;
    case 'verdict': return showVerdict(io, root, r);
    case 'no-go': {
      if (agentSession(env)) throw new ReleaseError('a go decision is a person\'s. Run this in your own terminal.');
      if (!s.candidate) throw new ReleaseError('there is no candidate to say no to');
      if (s.published) throw new ReleaseError(`${r.version} is already published; roll it back instead`);
      if (!words.length) throw new ReleaseError('say why: onecrew release no-go "<why>"');
      f.record(root, r, { what: 'no-go', commit: s.candidate, by: 'person', note: words.join(' '), reasons: verdict(root, r, workspaceOf(root)).reasons.map(({ what, ok, detail }) => ({ what, ok, detail })) });
      io.out(`No-go for this candidate of ${r.version}. Fix it, commit, then: onecrew release candidate`);
      return true;
    }
    case 'publish': {
      if (!s.approved) throw new ReleaseError('not approved: only a tested and approved commit is published');
      const tag = `${c.tagPrefix}${r.version}`;
      if (!s.published) {
        f.git(root, 'tag', '-a', tag, s.candidate!, '-m', `${r.kind} ${r.version}`);
        f.record(root, r, { what: 'published', commit: s.candidate });
        io.out(`Tagged ${tag} at ${s.candidate!.slice(0, 9)}.`);
      }
      if (flags.has('--push')) {
        await sure(io, yes, `Push the tag ${tag}${r.branch ? ` and ${r.branch}` : ''} to origin?`);
        f.git(root, 'push', 'origin', `refs/tags/${tag}`, ...(r.branch ? [r.branch] : []));
        io.out('Pushed.');
      } else io.out(`Not pushed. When ready: git push origin ${tag}`);
      return true;
    }
    case 'deploy': {
      const target = environment(root, words[0]);
      if (!s.tested) throw new ReleaseError('only a tested candidate is deployed');
      if (f.needsApproval(target)) {
        if (!s.approved || !s.published) throw new ReleaseError(`${target.name} takes a published release: approve and publish first`);
        if (agentSession(env)) throw new ReleaseError(`deploying to ${target.name} is a person's. Run this in your own terminal.`);
      }
      if (f.head(root) !== s.candidate) io.out(`Note: you are not on the candidate commit ${s.candidate!.slice(0, 9)}; make sure your command deploys that tag, not these files.`);
      await sure(io, yes, `Deploy ${r.version} to ${target.name}${target.deploy ? ` with: ${target.deploy}` : ' (you run it yourself; this records it)'}?`);
      const deployed = target.deploy ? await proves(io, root, r, { step: `deploy ${target.name}`, command: target.deploy, ...(target.runs === 'github' ? { github: target } : {}) }) : { ok: true, note: '' };
      if (!deployed.ok) {
        f.record(root, r, { what: 'deploy-failed', env: target.name, commit: s.candidate, note: deployed.note });
        return false;
      }
      f.record(root, r, { what: 'deployed', env: target.name, commit: s.candidate });
      io.out(`Deployed to ${target.name}. Check it: onecrew release smoke ${target.name}`);
      return true;
    }
    case 'smoke': {
      const target = environment(root, words[0]);
      if (!r.events.some((e) => e.what === 'deployed' && e.env === target.name)) throw new ReleaseError(`nothing is recorded as deployed to ${target.name}`);
      if (!target.smoke && !target.tests && !words[1]) throw new ReleaseError(`no smoke command for ${target.name}: say what you checked, onecrew release smoke ${target.name} "<notes>"`);
      const proof = target.smoke || target.tests ? await proves(io, root, r, { step: `smoke ${target.name}`, on: target.name, ...(target.smoke ? { command: target.smoke } : {}), ...(target.tests ? { tests: target.tests } : {}) }) : { ok: !flags.has('--failed'), note: '' }, ok = proof.ok;
      f.record(root, r, { what: ok ? 'smoked' : 'smoke-failed', env: target.name, commit: s.candidate, note: [proof.note, words.slice(1).join(' ')].filter(Boolean).join('; ') });
      if (!ok) io.out(`Smoke test failed. Roll back: onecrew release rollback ${target.name} "<what failed>"`);
      else io.out(`${target.name} passed its smoke test.`);
      return ok;
    }
    case 'rollback': {
      const target = environment(root, words[0]);
      const why = words.slice(1).join(' ');
      if (!why) throw new ReleaseError('say why you are rolling back');
      await sure(io, yes, `Roll back ${target.name}${target.rollback ? ` with: ${target.rollback}` : ' (you run it yourself; this records it)'}?`);
      if (target.rollback && !(target.runs === 'github' ? await onGitHub(io, root, r, target, 'rollback') : await runShell(io, root, target.rollback)).ok) throw new ReleaseError('the rollback command failed: act by hand now, then record it');
      f.record(root, r, { what: 'rolled-back', env: target.name, note: why });
      io.out('Rolled back. Fix it with: onecrew release hotfix');
      return true;
    }
    case 'finish': {
      const next = f.nextStep(root, r);
      if (next.command !== 'onecrew release finish' && !flags.has('--yes')) throw new ReleaseError(`not finished: ${next.command} (${next.why}). Close it anyway with --yes.`);
      f.record(root, r, { what: 'finished' });
      io.out(`Closed ${r.version}.`);
      if (f.notMergedBack(root, r)) io.out(`Remember: merge ${r.branch} into ${c.base}.`);
      return true;
    }
    case 'abandon': {
      if (!words.length) throw new ReleaseError('say why');
      f.record(root, r, { what: 'abandoned', note: words.join(' ') });
      io.out(`Abandoned ${r.version}. Its branch and commits are kept.`);
      return true;
    }
    default:
      throw new ReleaseError(RELEASE_USAGE);
  }
}

/** A step, and then what follows from it: the record, the board and GitHub. */
async function stepAndFollow(root: string, sub: string, words: string[], flags: Set<string>, io: ReleaseIO): Promise<boolean> {
  const ok = await step(root, sub, words, flags, io), r = f.releases(root).findLast((x) => x.kind === 'hotfix' || x.kind === 'release');
  // The newest record is the one the step was about, also when the step closed it.
  if (r) for (const line of follow(root, r, sub, github(io, root))) io.out(line);
  return ok;
}

/** What is set once for the repository: what follows a step, and deploying from GitHub. */
function arrange(args: string[], root: string, io: ReleaseIO): number {
  const [what, a, b] = args.filter((x) => !x.startsWith('--')), yes = args.includes('--yes');
  if (what === 'automate') {
    const on = f.config(root).automate;
    if (!a) { io.out(Object.entries(AUTOMATED).map(([k, v]) => `${k.padEnd(7)} ${on[k as 'board'] ? 'on ' : 'off'}  ${v}`).join('\n')); return 0; }
    if (b !== 'on' && b !== 'off') throw new ReleaseError('say on or off: onecrew release automate board on');
    io.out(automate(root, a, b === 'on'));
    return 0;
  }
  if (what === 'ci') {
    if (!yes) { io.out(`${deployWorkflow(root)}\nNothing is written. --yes writes ${DEPLOY_WORKFLOW} and makes the environments on GitHub.`); return 0; }
    io.out(setUpCi(root, github(io, root)).join('\n'));
    return 0;
  }
  if (!a || !b) throw new ReleaseError('usage: onecrew release secret <env> <NAME>');
  if (!io.ask || !process.stdin.isTTY) throw new ReleaseError('a secret is typed into gh, which hides it: run this in your own terminal, or use the Releases page');
  io.out(setSecret(root, a, b, (words) => {
    const repo = originRepo(root), x = spawnSync('gh', words, { cwd: root, stdio: 'inherit', env: { ...process.env, ...(repo ? { GH_REPO: repo } : {}) } });
    if (x.status !== 0) throw new ReleaseError('gh did not store it');
  }));
  return 0;
}

export async function releaseCommand(args: string[], root: string, io: ReleaseIO, json = false): Promise<number> {
  if (args[0] === 'env') { try { return envCommand(args.slice(1), root, io, json); } catch (e) { io.out((e as Error).message); return 1; } }
  if (['automate', 'ci', 'secret'].includes(args[0] ?? '')) { try { return arrange(args, root, io); } catch (e) { io.out((e as Error).message); return 1; } }
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  const all = args.filter((a) => !a.startsWith('--'));
  const days = args.includes('--days') ? Number(args[args.indexOf('--days') + 1]) : 90;
  const [sub = 'status', ...words] = all;
  const unknown = [...flags].filter((x) => !['--yes', '--push', '--here', '--failed', '--anyway', '--days', '--help'].includes(x));
  try {
    if (flags.has('--help') || sub === 'help') { io.out(RELEASE_USAGE); return 0; }
    if (unknown.length) throw new ReleaseError(`unknown option ${unknown[0]}`);
    if (sub === 'status' || sub === 'next') {
      const everything = f.releases(root);
      if (json) { io.out(JSON.stringify({ releases: everything, suggestion: f.suggest(root) }, null, 2)); return 0; }
      const open = everything.filter((r) => !f.closed(r));
      if (!open.length) {
        const s = f.suggest(root);
        io.out(s.since && !s.commits.length ? `Nothing new since ${s.since}.` : `No release is open. ${count(s.commits.length, 'commit')} since ${s.since ?? 'the start'}; next would be ${s.version} because ${s.why}.\nStart it: onecrew release plan`);
        return 0;
      }
      for (const r of open) show(io, root, r);
      return 0;
    }
    if (sub === 'metrics') {
      if (!Number.isFinite(days) || days <= 0) throw new ReleaseError('--days takes a positive number');
      const m = f.metrics(root, Date.now(), days);
      if (json) { io.out(JSON.stringify(m, null, 2)); return 0; }
      io.out(`Delivery, last ${m.days} days (DORA's measures, from the releases recorded here)`);
      for (const x of m.metrics) io.out(`  ${x.name.padEnd(33)} ${x.value.padEnd(14)} ${x.basis}`);
      if (m.deployments < 5) io.out('  Too few deployments to read a trend from.');
      return 0;
    }
    if (sub === 'run') {
      // Only steps that need no decision and touch nothing shared: candidate, test, and non-production environments.
      for (let i = 0; i < 8; i++) {
        const r = f.openRelease(root);
        const next = f.nextStep(root, r);
        const words = next.command.split(' ').slice(2);
        const name = words[0]!;
        const target = f.config(root).environments.find((e) => e.name === words[1]);
        const automatic = ['cut', 'candidate', 'test'].includes(name) || ((name === 'deploy' || name === 'smoke') && !!target && !f.needsApproval(target) && !!(name === 'deploy' ? target.deploy : target.smoke || target.tests));
        if (!automatic) { io.out(`\nA person is needed: ${next.command}   (${next.why})`); return 0; }
        io.out(`\n${next.command}`);
        if (!(await stepAndFollow(root, name, words.slice(1), new Set(['--yes']), io))) return 1;
      }
      return 0;
    }
    return (await stepAndFollow(root, sub, words, flags, io)) ? 0 : 1;
  } catch (e) {
    if (!(e instanceof ReleaseError)) throw e;
    io.out(e.message);
    return 1;
  }
}

export async function flagCommand(args: string[], root: string, io: ReleaseIO, json = false): Promise<number> {
  const env = io.env ?? process.env;
  const yes = args.includes('--yes');
  const at = args.indexOf('--remove-by');
  const removeBy = at >= 0 ? args[at + 1] : undefined;
  const [sub = 'list', name = '', ...words] = args.filter((a, i) => !a.startsWith('--') && !(at >= 0 && i === at + 1));
  try {
    switch (sub) {
      case 'list': {
        const flags = readFlags(root);
        if (json) { io.out(JSON.stringify(flags, null, 2)); return 0; }
        if (!Object.keys(flags).length) { io.out('No flags. Add one: onecrew flag add <name> "<what it opens>"'); return 0; }
        for (const [n, flag] of Object.entries(flags)) io.out(`${n.padEnd(24)} open in: ${Object.entries(flag.on).filter(([, v]) => v).map(([e]) => e).join(', ') || 'nowhere'}   remove by ${flag.removeBy ?? '?'}   ${flag.description}`);
        return 0;
      }
      case 'add': addFlag(root, name, words.join(' '), removeBy); io.out(`Added ${name}, closed everywhere. Your code reads .onecrew/flags.json.`); return 0;
      case 'on':
      case 'off': {
        const target = words[0];
        if (!target) throw new ReleaseError(`name the environment: onecrew flag ${sub} ${name} <env>`);
        if (/^prod(uction)?$/i.test(target)) {
          if (agentSession(env)) throw new ReleaseError('changing what production users see is a person\'s. Run this in your own terminal.');
          await sure(io, yes, `${sub === 'on' ? 'Open' : 'Close'} ${name} in ${target}?`);
        }
        setFlag(root, name, target, sub === 'on');
        io.out(`${name} is ${sub === 'on' ? 'open' : 'closed'} in ${target}. Commit .onecrew/flags.json and deploy it for this to take effect.`);
        return 0;
      }
      case 'remove': removeFlag(root, name); io.out(`Removed ${name}. Delete the code paths that read it.`); return 0;
      case 'check': {
        const r = checkFlags(root);
        if (json) { io.out(JSON.stringify(r, null, 2)); return r.stale.length ? 1 : 0; }
        if (!r.stale.length && !r.unused.length) { io.out('No flag is overdue or unused.'); return 0; }
        if (r.stale.length) io.out(`Past their removal date: ${r.stale.join(', ')}`);
        if (r.unused.length) io.out(`No source file mentions: ${r.unused.join(', ')}`);
        return r.stale.length ? 1 : 0;
      }
      default: io.out(FLAG_USAGE); return sub === 'help' ? 0 : 2;
    }
  } catch (e) {
    if (!(e instanceof ReleaseError)) throw e;
    io.out(e.message);
    return 1;
  }
}
