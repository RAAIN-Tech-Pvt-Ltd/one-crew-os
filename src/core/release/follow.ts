/**
 * What follows from a step of a release, so nobody keeps it in step by hand: the issues in it move on the project board,
 * its record is written, and GitHub gets the release with that record. The board and GitHub are shared with other people,
 * so each is off until a person turns it on (`release.automate` in `.onecrew/standards.json`). What does not work is said
 * and never undoes the step it follows.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readBoardConfig } from '../board/config.ts';
import { readBoard } from '../board/github.ts';
import { rankOf, statusNamed, type Role } from '../board/model.ts';
import { linkedIssues, type Drift } from '../board/reconcile.ts';
import { readIds, repoLabels, statusWorkflows, writeMoves } from '../board/write.ts';
import type { Gh } from '../git/github.ts';
import { writeJsonAtomic } from '../state.ts';
import * as f from './flow.ts';

export type Automated = 'board' | 'github';
export const AUTOMATED: Record<Automated, string> = {
  board: 'issues in the release move on the project board as it is tested, deployed and released',
  github: 'publishing makes a draft release on GitHub with its notes and record, and finishing makes it public',
};

export function automate(root: string, what: string, on: boolean): string {
  if (!Object.hasOwn(AUTOMATED, what)) throw new f.ReleaseError(`choose ${Object.keys(AUTOMATED).join(' or ')}`);
  if (on && what === 'board' && !readBoardConfig(root).config) throw new f.ReleaseError('no project board is connected yet: onecrew board map --auto --project <owner>/<number> --yes');
  const file = join(root, '.onecrew', 'standards.json'), all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as { release?: { automate?: object } } : {};
  writeJsonAtomic(file, { ...all, release: { ...all.release, automate: { ...all.release?.automate, [what]: on } } });
  return `${on ? 'On' : 'Off'}: ${AUTOMATED[what as Automated]}.`;
}

/** The issues the release's own commits name, such as `Fixes #7`, oldest first. */
export function issuesIn(root: string, r: f.Release): number[] {
  const to = f.standing(r).candidate ?? 'HEAD';
  let log = '';
  try { log = f.git(root, 'log', '--no-merges', '--format=%B%x00', r.from ? `${r.from}..${to}` : to); } catch { return []; }
  return [...new Set(log.split('\0').flatMap(linkedIssues))].sort((a, b) => a - b);
}

/** Where a step leaves the issues of its release. A failure moves none: it does not say whose fault it is. */
export function stageOf(root: string, r: f.Release): Role | undefined {
  const s = f.standing(r), envs = f.config(root).environments, live = envs.filter(f.needsApproval), before = envs.filter((e) => !f.needsApproval(e));
  if (!s.candidate || f.refused(r)) return undefined;
  if (live.length && live.every((e) => f.live(r, e.name)?.what === 'smoked')) return 'released';
  if (!s.tested) return 'readyForQA';
  if (s.approved || (before.length && before.every((e) => f.live(r, e.name)?.what === 'smoked'))) return 'readyForRelease';
  if (before.some((e) => ['deployed', 'smoked'].includes(f.live(r, e.name)?.what ?? ''))) return 'staging';
  return 'readyForStaging';
}

/** Moves the release's issues forward to where it is now. Never back, and never to a status the board does not map. */
export function moveIssues(root: string, r: f.Release, gh: Gh): string[] {
  const role = stageOf(root, r), numbers = issuesIn(root, r);
  if (!role) return [];
  if (!numbers.length) return ['Board: no commit of this release names an issue, so nothing moved.'];
  const { config, problems } = readBoardConfig(root);
  if (!config) return [`Board: ${problems[0]}`];
  const to = statusNamed(config, role);
  if (!to) return [`Board: no status stands for '${role}', so nothing moved. Map one: onecrew board map ${role} <status> --yes`];
  const others = statusWorkflows(gh, config.project);
  if (others.length) return [`Board: GitHub's own workflows also set the status (${others.join(', ')}). Turn them off in the project's settings and nothing is written twice.`];
  const board = readBoard(gh, config.project, config.statusField);
  const moves: Drift[] = [], away: number[] = [];
  for (const n of numbers) {
    const i = board.snapshot.issues.find((x) => x.number === n), here = i?.status ? rankOf(config, i.status) : -1;
    if (!i) { away.push(n); continue; }
    if (i.stateReason === 'NOT_PLANNED' || here === undefined || here >= rankOf(config, to)!) continue;
    moves.push({ issue: n, from: i.status ?? '', to, event: 'by-hand', why: `release ${r.version}`, addLabels: [], removeLabels: i.labels.filter((l) => l.toLowerCase() === config.labels.rework.toLowerCase()) });
  }
  const written = moves.length ? writeMoves(gh, readIds(gh, config.project, config.statusField), board.items, moves, repoLabels(gh)) : [];
  const done = written.filter((w) => !w.error), failed = written.filter((w) => w.error);
  return [
    done.length ? `Board: ${done.map((w) => `#${w.issue}`).join(', ')} moved to ${to}.` : `Board: every issue is at ${to} or further.`,
    ...failed.map((w) => `Board: #${w.issue} did not move: ${w.error}`),
    ...(away.length ? [`Board: ${away.map((n) => `#${n}`).join(', ')} ${away.length === 1 ? 'is' : 'are'} not on the project.`] : []),
  ];
}

// ---- the record -----------------------------------------------------------------------------------------------------

export const recordFile = (root: string, r: f.Release): string => join(f.recordDir(root), `${r.version}.md`);

const cell = (t: string): string => t.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
const time = (at: string): string => `${at.slice(0, 16).replace('T', ' ')} UTC`;

/** The release as one document: what went in, what was tested, who decided and why, and where it went. */
export function recordText(root: string, r: f.Release): string {
  const s = f.standing(r), c = f.config(root), decided = [...r.events].reverse().find((e) => e.what === 'approved' || e.what === 'no-go');
  const issues = issuesIn(root, r), notes = f.notesOf(root, r);
  const lines = [
    `# ${r.kind === 'hotfix' ? 'Hotfix' : 'Release'} ${c.tagPrefix}${r.version}`, '',
    '| Fact | Value |', '| --- | --- |',
    `| Commit | ${s.candidate ?? 'no candidate yet'} |`, `| After | ${r.from ?? 'the first release'} |`, ...(r.branch ? [`| Branch | ${r.branch} |`] : []),
    `| Decision | ${decided ? `${decided.what === 'approved' ? 'Go' : 'No-go'}, ${time(decided.at)}` : 'not made yet'} |`, `| Issues | ${issues.length ? issues.map((n) => `#${n}`).join(', ') : 'none named by its commits'} |`, '',
    '## What changed', '', notes.trim() || 'Nothing is recorded.', '',
    '## Go or no-go', '',
    ...(decided ? [`${decided.what === 'approved' ? 'Go' : 'No-go'}: ${decided.note ?? ''}`, ''] : []),
    ...(decided?.reasons?.length ? ['| What | Holds | Evidence |', '| --- | --- | --- |', ...decided.reasons.map((x) => `| ${cell(x.what)} | ${x.ok ? 'Yes' : 'No'} | ${cell(x.detail)} |`), ''] : decided ? [] : ['No one has decided yet.', '']),
    '## What happened', '', '| When | What | Where | Note |', '| --- | --- | --- | --- |',
    ...r.events.map((e) => `| ${time(e.at)} | ${e.what} | ${e.env ?? ''} | ${cell(e.note ?? '')} |`), '',
  ];
  return lines.join('\n');
}
export function writeRecord(root: string, r: f.Release): string {
  const file = recordFile(root, r);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, recordText(root, r));
  return file;
}

// ---- the release on GitHub ------------------------------------------------------------------------------------------

/** A draft once the tag is on GitHub, public once the release is finished. The record is attached and kept up to date. */
export function githubRelease(root: string, r: f.Release, gh: Gh): string[] {
  const tag = `${f.config(root).tagPrefix}${r.version}`, file = writeRecord(root, r), done = r.events.some((e) => e.what === 'finished');
  let there: { isDraft: boolean } | undefined;
  try { there = JSON.parse(gh(['release', 'view', tag, '--json', 'isDraft'])) as { isDraft: boolean }; } catch (e) { if (!/not found/i.test((e as Error).message)) throw e; }
  if (!there) {
    gh(['release', 'create', tag, file, '--verify-tag', '--title', tag, '--notes-file', '-', ...(done ? [] : ['--draft'])], f.notesOf(root, r));
    return [`GitHub: ${done ? 'released' : 'a draft release'} ${tag}, with its record.`];
  }
  gh(['release', 'upload', tag, file, '--clobber']);
  if (done && there.isDraft) { gh(['release', 'edit', tag, '--draft=false']); return [`GitHub: ${tag} is public.`]; }
  return [`GitHub: the record of ${tag} is up to date.`];
}

/** After each step. The step stands whatever happens here. */
export function follow(root: string, r: f.Release, step: string, gh: Gh): string[] {
  const on = f.config(root).automate, said: string[] = [];
  const attempt = (name: string, run: () => string[]): void => { try { said.push(...run()); } catch (e) { said.push(`${name}: not done, ${(e as Error).message.split('\n')[0]}`); } };
  if (['approve', 'no-go', 'publish', 'deploy', 'smoke', 'rollback', 'finish'].includes(step)) attempt('Record', () => { writeRecord(root, r); return []; });
  if (on.board && ['candidate', 'test', 'deploy', 'smoke', 'approve'].includes(step)) attempt('Board', () => moveIssues(root, r, gh));
  // A tag that was not pushed is not on GitHub yet, so there is nothing to make a release of.
  if (on.github && f.standing(r).published && ['publish', 'deploy', 'smoke', 'rollback', 'finish'].includes(step)) attempt('GitHub', () => githubRelease(root, r, gh));
  return said;
}
