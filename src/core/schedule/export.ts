/**
 * The schedule as a GitHub Actions workflow, for when this computer is not on reliably: GitHub runs the same jobs at the
 * same local times, and a finding fails the run, which GitHub reports by email.
 */
import { parseCadence, resting, toCron } from './schedule.ts';
import type { ScheduleFile } from './schedule.ts';

export const WORKFLOW_FILE = '.github/workflows/onecrew-schedule.yml';

export interface ExportOptions {
  /** The local offset from UTC in minutes, east positive. */
  offsetMinutes: number;
  /** How the workflow gets onecrew: this repository's own copy, or the published package. */
  install: { kind: 'repository'; command: string } | { kind: 'package'; name: string };
}

/** The workflow text. Paused jobs are left out; a job cron cannot express is refused with the reason. */
export function workflow(schedule: ScheduleFile, o: ExportOptions): string {
  const byCron = new Map<string, string[]>();
  const agentJobs = schedule.jobs.filter((j) => !resting(j, new Date()) && j.check === 'agent');
  if (agentJobs.length) throw new Error(`${agentJobs.map((j) => j.id).join(', ')}: an agent job runs where your agent is signed in, not in GitHub Actions; pause it or run it on this computer or your own server`);
  for (const job of schedule.jobs.filter((j) => !resting(j, new Date()))) {
    let cron: string;
    try { cron = toCron(parseCadence(job.at), o.offsetMinutes); } catch (e) { throw new Error(`${job.id}: ${(e as Error).message}`); }
    byCron.set(cron, [...(byCron.get(cron) ?? []), job.id]);
  }
  if (!byCron.size) throw new Error('there are no jobs to export; add one with onecrew schedule add');
  const setup = o.install.kind === 'repository'
    ? ['      - run: npm ci']
    : [`      - run: npm install -g ${o.install.name}`];
  const onecrew = o.install.kind === 'repository' ? o.install.command : 'onecrew';
  const cases = [...byCron].map(([cron, ids]) => `            '${cron}') jobs="${ids.join(' ')}" ;;`);
  const sign = o.offsetMinutes >= 0 ? '+' : '-';
  const off = Math.abs(o.offsetMinutes);
  return [
    `# Written by \`onecrew schedule export github\` from .onecrew/schedule.json. Change the schedule there and export again.`,
    `# Times are converted from UTC${sign}${String(Math.floor(off / 60)).padStart(2, '0')}:${String(off % 60).padStart(2, '0')} to UTC; export again after a clock change.`,
    '# A job that finds something fails this run, and GitHub tells you by email.',
    'name: onecrew schedule',
    'on:',
    '  schedule:',
    ...[...byCron.keys()].map((cron) => `    - cron: '${cron}'`),
    '  workflow_dispatch:',
    '    inputs:',
    '      jobs:',
    '        description: Job ids to run, separated by spaces',
    '        required: true',
    'permissions:',
    '  contents: read',
    'concurrency:',
    '  group: onecrew-schedule',
    '  cancel-in-progress: false',
    'jobs:',
    '  run:',
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 60',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '        with:',
    '          fetch-depth: 0',
    '      - uses: actions/setup-node@v4',
    '        with:',
    '          node-version: 24',
    ...setup,
    '      - name: run the scheduled jobs',
    '        env:',
    '          EVENT_SCHEDULE: ${{ github.event.schedule }}',
    '          INPUT_JOBS: ${{ inputs.jobs }}',
    '        run: |',
    '          jobs="$INPUT_JOBS"',
    '          if [ -z "$jobs" ]; then',
    '            case "$EVENT_SCHEDULE" in',
    ...cases,
    '            esac',
    '          fi',
    `          ${onecrew} schedule run --ci $jobs`,
    '',
  ].join('\n');
}
