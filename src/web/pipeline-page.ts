/**
 * Test and release: one version on its way from this computer through each environment to people, with what was tested
 * where, what stands against it and the next step. Every action is `onecrew release` or `onecrew qa` with the same words
 * a person would type; what is arranged once (environments, automation, the workflow on GitHub) is changed here too.
 */
import { basename } from 'node:path';
import { readBoardConfig } from '../core/board/config.ts';
import { ghIn, type Gh } from '../core/git/github.ts';
import { originRepo } from '../core/hub/report.ts';
import { readCases } from '../core/qa/cases.ts';
import { QA_ROLE } from '../core/qa/propose.ts';
import { QaRuns, summary, type QaRun } from '../core/qa/runs.ts';
import { qaSettings } from '../core/qa/settings.ts';
import { DEPLOY_WORKFLOW, setSecret, setUpCi, workflowState } from '../core/release/ci.ts';
import { releaseCommand, type ReleaseIO } from '../core/release/cli.ts';
import { places, removePlace, savePlace } from '../core/release/environments.ts';
import * as flow from '../core/release/flow.ts';
import { automate, issuesIn } from '../core/release/follow.ts';
import { verdict } from '../core/release/verdict.ts';
import { inboxEntries } from '../core/roles/service.ts';
import { RoleStore } from '../core/roles/store.ts';
import { repoRoot } from '../core/repo/api.ts';
import { findWorkspaceRoot } from '../core/workspace.ts';
import type { WebAction } from './server.ts';

export interface Going { step: string; since: number }
export interface Ended extends Going { at: number; ok: boolean; lines: string[] }
type Said = { said: string; lines: string[] };

const word = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function pipelinePageApi(o: { root: string; home?: string; /** How long a request waits for a step before it goes on alone. */ waitMs?: number; /** Replaced in tests. */ io?: Partial<ReleaseIO>; gh?: Gh }): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction>; view: () => object } {
  const { root, home } = o;
  let going: Going | undefined, ended: Ended | undefined;
  const repo = (): string | null => { try { return repoRoot(root); } catch { return null; } };
  const inRepo = (): string => { const at = repo(); if (!at) throw new Error('this workspace is not a git repository'); return at; };
  const github = (at: string): Gh => o.gh ?? ghIn(at, originRepo(at));

  /**
   * `onecrew release` with these words, and what it said. The person signed in to this page confirmed the step, so the
   * marks an agent leaves in the environment of whoever started the daemon say nothing about who is asking. A step can
   * run for an hour, longer than a request may wait, so it goes on without the page and the page reads how it stands.
   */
  async function release(args: string[]): Promise<Said> {
    if (going) throw new Error(`${going.step} is still running; wait until it is done`);
    const at = inRepo(), lines: string[] = [], { CLAUDECODE: _c, ONECREW_AGENT: _a, ...env } = process.env;
    const step = args.slice(0, 2).filter((a) => !a.startsWith('--') && a.length < 40).join(' '), mine: Going = { step, since: Date.now() };
    going = mine;
    ended = undefined;
    const run = releaseCommand(args, at, { ask: null, env, ...o.io, out: (t) => lines.push(...t.split('\n')) }).catch((e: Error) => { lines.push(e.message); return 1; })
      .then((code) => { going = undefined; ended = { ...mine, at: Date.now(), ok: code === 0, lines: lines.slice(-60) }; return code; });
    let timer: NodeJS.Timeout | undefined;
    const code = await Promise.race([run, new Promise<undefined>((ok) => { timer = setTimeout(() => ok(undefined), o.waitMs ?? 8000); })]);
    clearTimeout(timer);
    if (code === undefined) return { said: `It goes on without this page: ${step}`, lines: [] };
    if (code !== 0) throw new Error(lines.join('\n') || 'the step did not succeed');
    return { said: args[0] === 'plan' ? 'The release is planned' : `${args[0]![0]!.toUpperCase()}${args[0]!.slice(1)} is done`, lines };
  }
  const reason = (v: unknown, what: string): string => { const t = word(v); if (!t) throw new Error(what); if (t.startsWith('--')) throw new Error('the words cannot start with --'); return t; };

  function view(): object {
    const at = repo();
    if (!at) return { repository: false };
    const workspace = findWorkspaceRoot(at) ?? at, c = flow.config(at), runs = new QaRuns(root, home).list();
    const open = flow.releases(at).filter((r) => !flow.closed(r)).at(-1), suggestion = open ? undefined : flow.suggest(at);
    const lastOf = (on?: string): object | undefined => { const r = runs.find((x: QaRun) => (x.on ?? '') === (on ?? '')); return r ? { id: r.id, what: r.what, state: r.state, at: r.startedAt, summary: summary(r), good: r.cases.every((x) => x.state === 'passed') } : undefined; };
    let problem: string | undefined, urls: Record<string, string> = {}, tags: string[] = [], cases = 0;
    try { urls = Object.fromEntries(Object.entries(qaSettings(workspace).projects).flatMap(([n, p]) => (p.url ? [[n, p.url]] : []))); } catch (e) { problem = (e as Error).message; }
    try { const all = readCases(root).cases; cases = all.length; tags = [...new Set(all.flatMap((x) => x.tags))].sort(); } catch (e) { problem ??= (e as Error).message; }
    const where = { root, ...(home ? { home } : {}) }, waiting = inboxEntries(where).filter((i) => i.role === QA_ROLE.name);
    const bugs = new RoleStore(root, home).findings().filter((x) => x.role === QA_ROLE.name && !x.kind.startsWith('script ') && !['done', 'dismissed'].includes(x.status))
      .map((x) => { const i = waiting.find((w) => w.findingId === x.id); return { id: x.id, title: x.title, severity: x.severity, seen: x.seen, ...(x.output ? { filed: x.output.ref } : {}), ...(i && i.kind === 'review' ? { item: i.id } : {}) }; });
    const board = readBoardConfig(at).config;
    return {
      repository: true, workspace: basename(workspace), ...(problem ? { problem } : {}), cases, tags,
      here: { urls, ...(lastOf() ? { last: lastOf() } : {}) },
      places: places(at, workspace).map((e) => { const s = open ? flow.live(open, e.name) : undefined, last = lastOf(e.name); return { ...e, ...(s ? { state: { what: s.what, at: s.at, note: s.note } } : {}), ...(last ? { last } : {}) }; }),
      release: open ? {
        version: open.version, kind: open.kind, branch: open.branch, standing: flow.standing(open), next: flow.nextStep(at, open), asks: flow.stepAsks(at, open), issues: issuesIn(at, open),
        verdict: verdict(at, open, workspace), ...(flow.refused(open) ? { refused: flow.refused(open)!.note ?? '' } : {}), events: open.events.slice(-12).reverse(),
      } : null,
      ...(suggestion ? { suggestion: { version: suggestion.version, why: suggestion.why, commits: suggestion.commits.length } } : {}),
      bugs, github: originRepo(at) ?? null,
      setup: { check: c.check, tests: c.tests ?? '', automate: { board: c.automate.board === true, github: c.automate.github === true }, board: board ? `${board.project.owner}/${board.project.number}` : null, ci: workflowState(at), workflow: DEPLOY_WORKFLOW },
      ...(going ? { going } : {}), ...(ended ? { ended } : {}),
    };
  }

  return {
    view,
    endpoints: { pipeline: view },
    actions: {
      'release-plan': { run: (b) => release(['plan', ...(word(b.version) ? [word(b.version)] : [])]) },
      // The next step of the open release, and no other: what the page showed may have moved on since.
      'release-step': {
        confirm: true,
        run: (b) => {
          const at = inRepo(), r = flow.openRelease(at), next = flow.nextStep(at, r), asks = flow.stepAsks(at, r);
          if (b.version !== r.version || b.command !== next.command) throw new Error(`the release has moved on: ${r.version} now needs ${next.command}. Read the page again`);
          const words = word(b.words);
          if (asks.words === 'required' && !words) throw new Error('say why, or what you checked');
          if (words.startsWith('--')) throw new Error('the words cannot start with --');
          return release([asks.name, ...(asks.target ? [asks.target] : []), ...(words && asks.words !== 'none' ? [words] : []), '--yes', ...(asks.name === 'publish' ? ['--push'] : []), ...(b.failed === true && asks.mayFail ? ['--failed'] : []), ...(asks.name === 'approve' && b.anyway === true ? ['--anyway'] : [])]);
        },
      },
      'release-no-go': { confirm: true, run: (b) => release(['no-go', reason(b.words, 'say why it is a no-go')]) },
      'release-rollback': { confirm: true, run: (b) => release(['rollback', reason(b.env, 'say where'), reason(b.words, 'say what failed'), '--yes']) },
      'release-abandon': { confirm: true, run: (b) => release(['abandon', reason(b.words, 'say why')]) },
      'environment-save': { run: (b) => {
        const at = inRepo(), given = Object.fromEntries((['url', 'project', 'deploy', 'smoke', 'rollback', 'tests', 'only', 'runs'] as const).flatMap((k) => (typeof b[k] === 'string' ? [[k, b[k] as string]] : [])));
        const e = savePlace(at, { name: word(b.name), ...given, ...(typeof b.approval === 'boolean' ? { approval: b.approval } : {}) }, findWorkspaceRoot(at) ?? at);
        return { said: `${e.name} is saved. Commit the change on the Git page to share it.` };
      } },
      'environment-remove': { confirm: true, run: (b) => { const at = inRepo(); removePlace(at, word(b.name), findWorkspaceRoot(at) ?? at); return { said: `${word(b.name)} is no longer an environment here. Nothing that runs there was touched.` }; } },
      'release-automate': { run: (b) => ({ said: automate(inRepo(), word(b.what), b.on === true) }) },
      'release-ci': { confirm: true, run: () => { const at = inRepo(), lines = setUpCi(at, github(at)); return { said: lines[0], lines }; } },
      // The value goes to GitHub on gh's own input and is neither kept nor written to a log.
      'release-secret': { confirm: true, run: (b) => {
        const at = inRepo(), value = word(b.value);
        if (!value) throw new Error('the secret is empty');
        return { said: setSecret(at, word(b.env), word(b.name), (args) => { github(at)(args, value); }) };
      } },
    },
  };
}
