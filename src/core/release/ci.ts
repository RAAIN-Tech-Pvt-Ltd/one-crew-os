/**
 * Deploying from GitHub Actions instead of this computer. onecrew writes one workflow that runs the project's own deploy
 * and rollback commands, makes GitHub's environments, stores the secrets a person types there, and starts and follows a
 * run, so nobody has to open GitHub to set it up. A secret goes straight to GitHub and is kept nowhere else.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Gh } from '../git/github.ts';
import { originRepo } from '../hub/report.ts';
import { writeJsonAtomic } from '../state.ts';
import * as f from './flow.ts';

export const DEPLOY_WORKFLOW = '.github/workflows/onecrew-deploy.yml';
const MARK = '# Written by onecrew from "release" in .onecrew/standards.json.';
const SECRET = /^[A-Z][A-Z0-9_]{1,80}$/;

const block = (text: string, pad: string): string => text.split('\n').map((l) => pad + l).join('\n');

/** One job for each environment that deploys on GitHub. What was typed into a run is read from the environment, never pasted into a command. */
export function deployWorkflow(root: string): string {
  const envs = f.config(root).environments.filter((e) => e.runs === 'github');
  if (!envs.length) throw new f.ReleaseError('no environment deploys on GitHub yet: onecrew release env set staging --runs github');
  for (const e of envs) if (!e.deploy) throw new f.ReleaseError(`${e.name} has no deploy command to run on GitHub`);
  const jobs = envs.map((e) => `  ${e.name}:
    if: inputs.environment == '${e.name}'
    runs-on: ubuntu-latest
    environment: ${e.name}
    env:
      ONECREW_ENVIRONMENT: ${e.name}
      ONECREW_VERSION: \${{ inputs.version }}
      ONECREW_COMMIT: \${{ inputs.commit }}
${(e.secrets ?? []).map((n) => `      ${n}: \${{ secrets.${n} }}\n`).join('')}    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ inputs.commit }}
      - name: Deploy
        if: inputs.action == 'deploy'
        run: |
${block(e.deploy!, '          ')}
      - name: Roll back
        if: inputs.action == 'rollback'
        run: |
${block(e.rollback ?? 'echo "No rollback command is set for this environment." && exit 1', '          ')}
      - name: Test it there
        if: inputs.action == 'deploy' && inputs.test == 'true'
        env:
          GH_TOKEN: \${{ github.token }}
        run: gh workflow run onecrew-qa.yml --repo "$GITHUB_REPOSITORY" -f environment=${e.name}`);
  return `${MARK} Change it there or on the Releases page,
# then write it again with: onecrew release ci --yes
name: onecrew deploy
run-name: "\${{ inputs.action }} \${{ inputs.version }} on \${{ inputs.environment }} (\${{ inputs.request }})"
on:
  workflow_dispatch:
    inputs:
      environment: { type: choice, required: true, options: [${envs.map((e) => e.name).join(', ')}] }
      action: { type: choice, required: true, options: [deploy, rollback] }
      version: { type: string, required: true }
      commit: { type: string, required: true }
      request: { type: string, required: true }
      test: { type: choice, required: false, default: 'false', options: ['true', 'false'] }
permissions:
  actions: write
  contents: read
concurrency:
  group: onecrew-\${{ inputs.environment }}
  cancel-in-progress: false
jobs:
${jobs.join('\n')}
`;
}

export type WorkflowState = 'not needed' | 'missing' | 'changed' | 'theirs' | 'current';
export function workflowState(root: string): WorkflowState {
  const file = join(root, DEPLOY_WORKFLOW), wanted = f.config(root).environments.some((e) => e.runs === 'github');
  if (!wanted) return 'not needed';
  if (!existsSync(file)) return 'missing';
  const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  if (!text.startsWith(MARK)) return 'theirs';
  try { return text === deployWorkflow(root) ? 'current' : 'changed'; } catch { return 'changed'; }
}

/** Writes the workflow and makes the environments GitHub does not have yet. An environment that is there keeps its rules. */
export function setUpCi(root: string, gh: Gh): string[] {
  const text = deployWorkflow(root), file = join(root, DEPLOY_WORKFLOW);
  if (workflowState(root) === 'theirs') throw new f.ReleaseError(`${DEPLOY_WORKFLOW} was not written by onecrew, so it is left alone. Rename it to let onecrew write its own`);
  const repo = originRepo(root);
  if (!repo) throw new f.ReleaseError('origin is not a GitHub repository');
  const there = ((JSON.parse(gh(['api', `repos/${repo}/environments?per_page=100`])) as { environments?: { name: string }[] }).environments ?? []).map((e) => e.name);
  const made: string[] = [];
  for (const e of f.config(root).environments) if (e.runs === 'github' && !there.includes(e.name)) { gh(['api', '-X', 'PUT', `repos/${repo}/environments/${e.name}`]); made.push(e.name); }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return [`Wrote ${DEPLOY_WORKFLOW}. Commit and push it to ${f.config(root).base}: GitHub starts a workflow only from there.`, ...(made.length ? [`Made on GitHub: ${made.join(', ')}.`] : [])];
}

/** Stores a secret on GitHub for one environment and lets its deploy command read it by name. The value is not kept here. */
export function setSecret(root: string, env: string, name: string, store: (args: string[]) => void): string {
  const file = join(root, '.onecrew', 'standards.json'), list = f.config(root).environments, e = list.find((x) => x.name === env);
  if (!e) throw new f.ReleaseError(`there is no environment '${env}'`);
  if (!SECRET.test(name) || /^(GITHUB|ONECREW)_/.test(name)) throw new f.ReleaseError('a secret is named in capitals, digits and underscores, such as DEPLOY_TOKEN, and not GITHUB_ or ONECREW_');
  store(['secret', 'set', name, '--env', env]);
  const all = JSON.parse(readFileSync(file, 'utf8')) as { release?: object };
  writeJsonAtomic(file, { ...all, release: { ...all.release, environments: list.map((x) => (x === e ? { ...x, secrets: [...new Set([...(x.secrets ?? []), name])].sort() } : x)) } });
  return `${name} is stored on GitHub for ${env}. Its deploy command reads it as $${name}. Write the workflow again so it is passed on.`;
}

const pause = (ms: number): Promise<void> => new Promise((ok) => { setTimeout(ok, ms); });

/** Starts the workflow for one environment and waits until it is over. */
export async function runOnGitHub(root: string, r: f.Release, env: f.Environment, action: 'deploy' | 'rollback', gh: Gh, out: (t: string) => void, everyMs = 5000, limitMs = 60 * 60_000): Promise<{ code: number; output: string }> {
  // A rollback goes to what ran before; the command decides how, and is told the version it leaves.
  const commit = f.standing(r).candidate!, state = workflowState(root);
  if (state !== 'current') return { code: 1, output: `the workflow on GitHub is ${state === 'missing' ? 'not written yet' : 'not up to date'}: onecrew release ci --yes, then commit and push it` };
  if (!f.git(root, 'branch', '-r', '--contains', commit).trim()) return { code: 1, output: `GitHub does not have commit ${commit.slice(0, 9)} yet: push ${r.branch ?? f.config(root).base} first` };
  const request = randomBytes(4).toString('hex');
  gh(['workflow', 'run', 'onecrew-deploy.yml', '--ref', f.config(root).base, '-f', `environment=${env.name}`, '-f', `action=${action}`, '-f', `version=${r.version}`, '-f', `commit=${commit}`, '-f', `request=${request}`]);
  type Run = { databaseId: number; displayTitle: string; status: string; conclusion: string; url: string };
  let said = '';
  for (const end = Date.now() + limitMs; Date.now() < end; await pause(everyMs)) {
    const run = (JSON.parse(gh(['run', 'list', '--workflow', 'onecrew-deploy.yml', '--limit', '20', '--json', 'databaseId,displayTitle,status,conclusion,url'])) as Run[]).find((x) => x.displayTitle.includes(`(${request})`));
    if (!run) continue;
    if (run.status !== said) { said = run.status; out(`${run.url}: ${run.status.replace(/_/g, ' ')}${run.status === 'waiting' ? ', it needs an approval on GitHub' : ''}`); }
    if (run.status !== 'completed') continue;
    if (run.conclusion === 'success') return { code: 0, output: `${run.url} succeeded` };
    let log = '';
    try { log = gh(['run', 'view', String(run.databaseId), '--log-failed']); } catch { /* the address still says where to look */ }
    return { code: 1, output: `${log}\n${run.url} ended with ${run.conclusion}`.trim() };
  }
  return { code: 1, output: 'GitHub did not finish the run in an hour; look at its Actions page' };
}
