/**
 * `onecrew board doctor`: everything that would make a board command fail or misbehave, found before the first event
 * instead of at it. It reads only. Each finding is a problem (a command will refuse or a move will fail), or a note
 * (something is skipped or cannot be told from here).
 */
import { readBoardConfig } from './config.ts';
import { readStatuses, type ProjectRef } from './github.ts';
import { hiddenCards, hiddenLines, readCards } from './hidden.ts';
import { readLive } from './template.ts';
import { STATE_WORDS, suggest } from './map.ts';
import { validateStatuses, type BoardConfig } from './model.ts';
import { repoLabels, statusWorkflows } from './write.ts';
import type { Gh } from '../git/github.ts';

export interface Finding { level: 'ok' | 'problem' | 'note'; text: string }

/**
 * The scopes of the gh login, from the `X-OAuth-Scopes` header GitHub sends for a classic token. A fine-grained or app
 * token sends none, and then the answer is null: unknown, not missing.
 */
export function tokenScopes(gh: Gh): string[] | null {
  const head = gh(['api', '-i', 'user']).split(/\r?\n\r?\n/)[0] ?? '';
  const line = head.split(/\r?\n/).find((l) => /^x-oauth-scopes:/i.test(l));
  if (line === undefined) return null;
  return line.slice(line.indexOf(':') + 1).split(',').map((s) => s.trim()).filter(Boolean);
}

export function scopeFindings(scopes: string[] | null): Finding[] {
  if (scopes === null) return [{ level: 'note', text: 'the gh login sends no scope list (a fine-grained or app token), so whether it may write the project is only known at the first write' }];
  if (scopes.includes('project')) return [{ level: 'ok', text: 'the gh login has the project scope: it can read and write the board' }];
  if (scopes.includes('read:project')) return [{ level: 'problem', text: 'the gh login can read the project but not write it, so board apply and board move will fail. Run: gh auth refresh -s project' }];
  return [{ level: 'problem', text: `the gh login has no project scope (it has: ${scopes.join(', ') || 'none'}), so the board cannot be read or written. Run: gh auth refresh -s project` }];
}

/** Runs every check it can; a check that cannot run is reported, and the rest still run. */
export function doctor(gh: Gh, root: string, project: ProjectRef | undefined, field: string | undefined, fallback: (project: ProjectRef) => BoardConfig): Finding[] {
  const out: Finding[] = [];
  const loaded = readBoardConfig(root);
  let config: BoardConfig | null = loaded.config;
  if (!config && !project) {
    out.push({ level: 'problem', text: `there is no usable .onecrew/board.json (${loaded.problems.join('; ')}). Write one with: onecrew board map --auto --project <owner>/<number> --yes` });
  } else if (!config) {
    out.push({ level: 'note', text: `there is no .onecrew/board.json; checking ${project!.owner}/${project!.number} with the default status names. onecrew board map --auto --project ${project!.owner}/${project!.number} --yes writes one` });
    config = fallback(project!);
  } else {
    out.push({ level: 'ok', text: `.onecrew/board.json maps project ${config.project.owner}/${config.project.number}` });
    for (const p of loaded.problems) out.push({ level: 'note', text: p });
  }
  if (config && project) config = { ...config, project };
  if (config && field) config = { ...config, statusField: field };

  try { out.push(...scopeFindings(tokenScopes(gh))); } catch (err) {
    out.push({ level: 'problem', text: `the gh login could not be checked: ${(err as Error).message}` });
  }
  if (!config) return out;

  let live: string[] | null = null;
  try {
    live = readStatuses(gh, config.project, config.statusField);
    out.push({ level: 'ok', text: `the project has a ${config.statusField} field with ${live.length} statuses` });
  } catch (err) {
    out.push({ level: 'problem', text: (err as Error).message });
  }
  if (live) {
    const checked = validateStatuses(config, live);
    for (const e of checked.errors) out.push({ level: 'problem', text: e });
    const fixes = suggest(config.statuses, live).filter((s) => s.how === 'same name' && config!.statuses.some((x) => x.role === s.role));
    if (fixes.length) out.push({ level: 'note', text: `onecrew board map --auto would fix: ${fixes.map((s) => `${STATE_WORDS[s.role]} -> ${s.status}`).join(', ')}` });
    for (const n of checked.notes) out.push({ level: 'note', text: n });
    if (!checked.errors.length) out.push({ level: 'ok', text: 'every mapped status is an option on the project' });
  }

  try {
    const on = statusWorkflows(gh, config.project);
    if (on.length) for (const w of on) out.push({ level: 'problem', text: `GitHub's own project workflow '${w}' sets ${config.statusField}, so board apply and board move refuse to write. Turn it off in the project's Workflows settings` });
    else out.push({ level: 'ok', text: `none of GitHub's own workflows that set ${config.statusField} is on` });
  } catch (err) {
    out.push({ level: 'problem', text: `${(err as Error).message}, so board apply and board move refuse to write` });
  }

  try {
    const labels = repoLabels(gh);
    if (labels.has(config.labels.rework.toLowerCase())) out.push({ level: 'ok', text: `the repository has the '${labels.get(config.labels.rework.toLowerCase())}' label for rework` });
    else out.push({ level: 'note', text: `the repository has no '${config.labels.rework}' label, so a move to rework is made without it; a person adds the label, onecrew never does` });
  } catch (err) {
    out.push({ level: 'note', text: `the repository's labels could not be read: ${(err as Error).message}` });
  }

  try {
    const seen = readLive(gh, config.project);
    const hidden = hiddenLines(hiddenCards(readCards(gh, config.project), seen.views, seen.fields.map((f) => f.name)));
    for (const h of hidden) out.push({ level: 'note', text: h });
    if (!hidden.length) out.push({ level: 'ok', text: 'no view leaves a card out for a missing value' });
    if (seen.owner.kind === 'user') out.push({ level: 'note', text: 'the project belongs to a person: GitHub has issue types only for organizations, so the kind of work is the project\'s own field' });
  } catch (err) {
    out.push({ level: 'note', text: `the project's views could not be read: ${(err as Error).message}` });
  }
  return out;
}

export function doctorLines(findings: Finding[]): string[] {
  const mark = { ok: 'ok     ', problem: 'problem', note: 'note   ' } as const;
  const problems = findings.filter((f) => f.level === 'problem').length;
  return [
    ...findings.map((f) => `${mark[f.level]}  ${f.text}`),
    '',
    problems ? `${problems} problem${problems === 1 ? '' : 's'}; nothing was changed.` : 'no problems; nothing was changed.',
  ];
}
