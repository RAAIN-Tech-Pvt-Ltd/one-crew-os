/** Testing every pull request without being asked: one job of the schedule, turned on and off with one word. */
import { readSchedule, writeSchedule } from '../schedule/file.ts';
import { validate, type Job } from '../schedule/schedule.ts';

const JOB = 'qa-pulls';
export const autopilot = (root: string): Job | undefined => readSchedule(root).jobs.find((j) => j.check === 'qa' && j.pulls === true);

export function setAutopilot(root: string, on: boolean, every = '15m'): string {
  const file = readSchedule(root), others = file.jobs.filter((j) => !(j.check === 'qa' && j.pulls === true)), was = autopilot(root);
  if (!on) {
    if (!was) return 'It is off already.';
    writeSchedule(root, { ...file, jobs: others });
    return 'Off. A pull request is tested when somebody asks for it.';
  }
  const at = `every ${every.replace(/^every /, '')}`;
  if (others.some((j) => j.id === JOB)) throw new Error(`another job is named ${JOB}; rename or remove it first (onecrew schedule list)`);
  const jobs = [...others, { ...(was ?? {}), id: was?.id ?? JOB, check: 'qa', pulls: true, at, paused: undefined } as Job].map((j) => JSON.parse(JSON.stringify(j)) as Job), ok = validate({ version: 1, jobs });
  if (!ok.ok) throw new Error(ok.problems.join('; '));
  writeSchedule(root, { ...file, jobs });
  return `On. Every open pull request is tested ${at} when it has a new commit, and the result is said on it, on its issues and in the Inbox. This computer must run its schedule: onecrew schedule install.`;
}
