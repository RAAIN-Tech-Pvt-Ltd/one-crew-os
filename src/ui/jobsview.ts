/**
 * The automation screens of the Work tab: the jobs with where each stands and what can be done to it, the latest
 * runs, and the templates by use. Each item is a short card whose text wraps, so nothing is cut off at any width.
 * Every action is a button that runs at once, or fills the input with the command to finish. The commands are in Help.
 */
import type { Color } from './ansi.ts';
import type { JobLine, Overview } from '../core/schedule/overview.ts';
import { GROUPS, groupOf, type Found } from '../core/schedule/templates.ts';
import { chipStrip } from './strip.ts';
import { blank, buttons, line, row, summary, wrap, type Action, type ViewRow } from './table.ts';

const STATE_COLOR: Record<JobLine['state'], Color> = { running: 'cyan', waiting: 'yellow', held: 'yellow', paused: 'darkgray', failed: 'red', ok: 'green', new: 'gray' };
const STATE_WORD: Record<JobLine['state'], string> = { running: 'RUNNING', waiting: 'WAITING FOR A RESET', held: 'HELD BACK', paused: 'PAUSED', failed: 'FAILED', ok: 'OK', new: 'NOT RUN YET' };

const NEW_JOB = 'schedule add my-job --agent any --prompt "" --budget 2 --at "daily 02:00"';

/** A title line in a colour, then its wrapped text and buttons. */
const card = (title: string, titleColor: Color, body: string[], actions: readonly Action[], width: number): ViewRow[] => [
  row([{ t: `  ${title}`, c: titleColor }]),
  ...body.flatMap((b) => wrap(b, width, 'gray', 4)),
  ...buttons(actions, width, 4),
  blank(),
];

export function jobsViewRows(o: Overview, width: number): ViewRow[] {
  const n = o.jobs.length;
  const count = (s: JobLine['state']): number => o.jobs.filter((j) => j.state === s).length;
  const platform = `On our platform: ${o.platform.used} of ${o.platform.cap}. On this computer or your own server: no limit.`;
  const add: Action[] = [{ label: 'New job', command: NEW_JOB }, { label: 'From a template', command: 'schedule template list', run: true }];
  if (!n) {
    return [
      ...summary('No automations yet', 'darkgray', add, width),
      blank(),
      ...wrap('An automation is an agent that does a task for you in the background: it fixes what a check found, works through issues, a todo list or a prompt, switches account at a usage limit, waits for the reset, and leaves a summary and a draft pull request to review. Start from a template.', width, 'darkgray'),
      blank(),
      ...wrap(platform, width, 'darkgray'),
    ];
  }
  const head = `${n} automation${n === 1 ? '' : 's'}  ·  ${count('running') + count('waiting')} working or waiting  ·  ${count('failed')} failed  ·  ${count('paused')} paused`;
  return [
    ...summary(head, count('failed') ? 'yellow' : 'green', add, width),
    ...wrap(platform, width, 'darkgray'),
    blank(),
    ...o.jobs.flatMap((j) => card(
      `${j.id}   ${STATE_WORD[j.state]}`,
      STATE_COLOR[j.state],
      [j.status, `Does: ${j.what}`, `Next run: ${j.next}.  Delivers: ${j.delivers}.  Runs on: ${j.where}.`],
      [
        { label: 'Run now', command: `schedule run ${j.id}`, run: true },
        { label: j.paused ? 'Resume' : 'Pause', command: `schedule ${j.paused ? 'resume' : 'pause'} ${j.id}`, run: true },
        ...(j.kind === 'agent' ? [{ label: 'Dry run', command: `schedule dryrun ${j.id}`, run: true }, { label: 'Decisions', command: `schedule decisions ${j.id}`, run: true }] : []),
        { label: 'Customize', command: `schedule edit ${j.id} ` },
        { label: 'Last run', command: 'schedule history 20', run: true },
        { label: 'Save as template', command: `schedule template save ${j.id}-template --from ${j.id}` },
        { label: 'Remove', command: `schedule remove ${j.id}` },
      ],
      width,
    )),
  ];
}

const OUTCOME: Record<string, [string, Color]> = { passed: ['nothing to do', 'gray'], found: ['finished', 'green'], failed: ['failed', 'red'], timeout: ['timed out', 'red'], waiting: ['waiting for a reset', 'yellow'] };

export function runsViewRows(o: Overview, width: number): ViewRow[] {
  if (!o.runs.length) return summary('No automation has run yet', 'darkgray', [{ label: 'Jobs', command: 'schedule list', run: true }], width);
  return [
    ...summary(`${o.runs.length} latest run${o.runs.length === 1 ? '' : 's'}`, 'green', [], width),
    blank(),
    ...o.runs.flatMap((r, i) => {
      const [word, color] = OUTCOME[r.outcome] ?? [r.outcome, 'gray' as Color];
      const result = r.summary?.find((l) => l.startsWith('Result:'))?.replace(/^Result:\s*\w+:?\s*/, '') ?? r.tail[0] ?? '';
      return card(`${new Date(r.startedAt).toISOString().slice(5, 16).replace('T', ' ')} UTC   ${r.job}   ${word.toUpperCase()}`, color, [`Took ${Math.round(r.ms / 1000)}s${r.runner ? ` on ${r.runner}` : ''}. ${result}`], [{ label: 'Read the whole run', command: `schedule history --show ${i + 1}`, run: true }], width);
    }),
  ];
}

const settings = (t: Found['template']): string => [
  t.mode ? ({ report: 'reports only', propose: 'draft pull request', branch: 'pushes a branch', push: 'pushes to a branch' } as Record<string, string>)[t.mode] : undefined,
  t.budgetUsd ? `up to $${t.budgetUsd}` : undefined,
  t.autonomy ? `${t.autonomy} decisions` : undefined,
  t.routes ? 'plan, build and review on their own models' : undefined,
  t.fromCheck ? `works from the ${t.fromCheck} check` : t.issues?.length ? 'works from issues' : t.files?.length ? `works from ${t.files.join(', ')}` : t.prompt ? 'works from a prompt' : 'you say what it works on',
].filter(Boolean).join('  ·  ');

/** A group's name on a narrow screen. */
const SHORT: Record<string, string> = { 'Fix what a check finds': 'Fixes', 'Keep the code healthy': 'Upkeep', 'Build from a list': 'Build', 'Read and report only': 'Reports', 'Research, analyze and plan': 'Research', 'Run without you': 'Unattended', 'Saved in this repository': 'This repository', 'Yours, on every repository': 'Yours' };

/** The name a group has on its sub-tab, and in the command that opens it. */
export const groupSlug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function templateGroups(o: Overview): { name: string; slug: string; about: string; items: Found[] }[] {
  const all = [
    ...GROUPS.map((g) => ({ name: g.name, about: g.about, items: o.templates.filter((t) => groupOf(t) === g.name) })),
    { name: 'Saved in this repository', about: 'Templates you saved here: shared with whoever uses this repository', items: o.templates.filter((t) => t.scope === 'repo') },
    { name: 'Yours, on every repository', about: 'Templates you saved for yourself', items: o.templates.filter((t) => t.scope === 'user') },
  ];
  return all.filter((g) => g.items.length).map((g) => ({ ...g, slug: groupSlug(g.name) }));
}

/** The templates in nested tabs: one sub-tab for each group under the Templates tab. */
export function templatesViewRows(o: Overview, width: number, group = ''): ViewRow[] {
  const groups = templateGroups(o);
  const open = groups.find((g) => g.slug === group) ?? groups[0];
  if (!open) return summary('No templates', 'darkgray', [], width);
  // Full names where they fit across the screen; the short names where they would be cut off.
  const full = chipStrip(groups.map((g) => ({ id: g.slug, label: g.name })), open.slug, 1000);
  const strip = full.text.length <= width ? chipStrip(groups.map((g) => ({ id: g.slug, label: g.name })), open.slug, width) : chipStrip(groups.map((g) => ({ id: g.slug, label: SHORT[g.name] ?? g.name })), open.slug, width);
  const [a, b] = [strip.active.from - 1, strip.active.to];
  const tabs = row([{ t: strip.text.slice(0, a), c: 'gray' }, { t: strip.text.slice(a, b), c: 'green' }, { t: strip.text.slice(b), c: 'gray' }], strip.hits.map((h) => ({ from: h.from, to: h.to, command: `tab templates ${h.id}`, run: true })));
  return [
    ...summary(`${o.templates.length} templates in ${groups.length} groups`, 'green', [{ label: 'Jobs', command: 'schedule list', run: true }], width),
    ...wrap('Pick a group, then a template: give it a name and a time, say what it should work on, and press Enter. To change one for good, make a job from it, customize the job, and save that as your own template.', width, 'darkgray'),
    blank(),
    tabs,
    row([{ t: strip.under, c: 'darkgray' }]),
    ...wrap(open.about, width, 'darkgray', 2),
    blank(),
    ...open.items.flatMap((t) => card(
      t.name,
      'green',
      [t.template.description ?? '', settings(t.template)],
      [
        { label: 'Use', command: `schedule add ${t.name} --template ${t.name} --at "daily 02:00"` },
        { label: 'Show everything', command: `schedule template show ${t.name}`, run: true },
        ...(t.scope === 'built-in' ? [] : [{ label: 'Delete', command: `schedule template delete ${t.name}${t.scope === 'user' ? ' --scope user' : ''}` }]),
      ],
      width,
    )),
  ];
}

export { line };
