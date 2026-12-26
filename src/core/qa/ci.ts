/** The workflow that tests every pull request on GitHub Actions, for a team that leaves no computer on. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SOURCE } from '../npm-package.ts';
import type { QaSettings } from './settings.ts';

export const QA_WORKFLOW = '.github/workflows/onecrew-qa.yml';

/** `accounts` of the settings name variables; each becomes a secret of the same name. */
export const variables = (s: QaSettings): string[] => [...new Set(Object.values(s.projects).flatMap((p) => Object.values(p.accounts).flatMap((f) => Object.values(f))))].sort();

export function qaWorkflow(s: QaSettings, version: string): string {
  const env = [...variables(s), 'ANTHROPIC_API_KEY'].map((n) => `          ${n}: \${{ secrets.${n} }}`).join('\n');
  return `# Written by onecrew qa ci. Tests each pull request, and each environment, on the real app and says the result on it, on its issues and as the
# check onecrew/qa. A case with a saved script asks no model; the others need the secret ANTHROPIC_API_KEY.
# After a deployment that GitHub is told of, and when it is started by hand with an environment, it tests the app where it
# runs instead, such as staging, and says it as onecrew/qa/<environment> on the commit that is deployed there.
# A pull request from a fork gets no secrets and is not tested here: read it, then start this by hand on your own computer.
name: OneCrew QA
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  workflow_dispatch:
    inputs:
      pull:
        description: Number of the pull request; empty tests an environment
        required: false
      environment:
        description: The environment to test, such as staging; with a pull request, where its test runs
        required: false
      cases:
        description: The cases to run there, such as tag:smoke or all; empty takes the ones set for it
        required: false
  deployment_status:
permissions:
  contents: read
  deployments: read
  issues: write
  pull-requests: write
  statuses: write
# A newer push ends the test of the one it replaces.
concurrency:
  group: onecrew-qa-\${{ github.event.pull_request.number || inputs.pull || inputs.environment || github.event.deployment.environment }}
  cancel-in-progress: true
jobs:
  qa:
    if: github.event_name == 'workflow_dispatch' || (github.event_name == 'deployment_status' && github.event.deployment_status.state == 'success') || (github.event_name == 'pull_request' && !github.event.pull_request.draft && github.event.pull_request.head.repo.full_name == github.repository)
    runs-on: ubuntu-latest
    timeout-minutes: 60
    env:
      PULL: \${{ github.event.pull_request.number || inputs.pull }}
      ENVIRONMENT: \${{ inputs.environment || github.event.deployment.environment }}
      CASES: \${{ inputs.cases }}
      DEPLOYED: \${{ github.event.deployment.sha }}
      GH_TOKEN: \${{ github.token }}
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - name: Install OneCrew OS and the browser tools
        env:
          ONECREW_HOME: \${{ runner.temp }}/onecrew-data
        run: |
          git clone --quiet --depth 1 --branch v${version} ${SOURCE} "$RUNNER_TEMP/onecrew"
          npm install --omit=dev --no-audit --no-fund --prefix "$RUNNER_TEMP/onecrew"
          npm install --global @anthropic-ai/claude-code
          node "$RUNNER_TEMP/onecrew/bin/onecrew.js" qa setup --yes
      - name: Test it
        env:
          ONECREW_HOME: \${{ runner.temp }}/onecrew-data
${env}
        # What was typed into a run is read from the environment, never pasted into a command.
        run: |
          crew="$RUNNER_TEMP/onecrew/bin/onecrew.js"
          if [ -n "$PULL" ] && [ -n "$ENVIRONMENT" ]; then node "$crew" qa pr "$PULL" --on "$ENVIRONMENT" --post
          elif [ -n "$PULL" ]; then node "$crew" qa pr "$PULL" --post
          elif [ -n "$DEPLOYED" ]; then node "$crew" qa env "$ENVIRONMENT" --deployed "$DEPLOYED" --post
          else node "$crew" qa env "$ENVIRONMENT" --cases "$CASES" --post; fi
      - name: Keep the pictures and videos
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: onecrew-qa
          path: \${{ runner.temp }}/onecrew-data/**/qa/runs
          if-no-files-found: ignore
          retention-days: 14
`;
}

/** Writes the workflow; one that a person changed is left as it is. */
export function writeWorkflow(root: string, s: QaSettings, version: string, force = false): { file: string; written: boolean; secrets: string[] } {
  const file = join(root, QA_WORKFLOW), text = qaWorkflow(s, version), secrets = [...variables(s), 'ANTHROPIC_API_KEY'];
  if (existsSync(file) && !force && readFileSync(file, 'utf8') !== text) return { file: QA_WORKFLOW, written: false, secrets };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return { file: QA_WORKFLOW, written: true, secrets };
}
