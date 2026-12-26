/**
 * What an assistant still needs before it can work, and giving it all in one step: the tools it uses, the repositories it
 * reads, the objectives or the spending it measures against. The web's Set up form and `role on` with options both call it.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { LOCAL_SOURCES, readSettings, writeSettings, type Pack, type RoleSettings } from './pack.ts';
import { companyFile } from '../company/home.ts';

/** Named in the pack format so a role may declare them, and not built: nothing reads or writes them yet. */
export const UNBUILT: readonly string[] = ['dependency-alerts', 'calendar', 'drive', 'messages', 'drive-doc', 'message'];
export const SHEET = '.onecrew/company/spending.csv';
const FROM_GITHUB: readonly string[] = ['ci', 'pull-requests', 'issues', 'releases'];

export type Asked = 'repositories' | 'objectives' | 'finance';
export interface Setup { /** Tools it uses that one press connects. */ connect: string[]; /** Tools it names that this version cannot connect. */ unbuilt: string[]; /** What only a person can say. */ ask: Asked[] }

export function setupOf(p: Pick<Pack, 'runner' | 'sources' | 'outputs'>, s: RoleSettings): Setup {
  const have = new Set<string>([...LOCAL_SOURCES, 'inbox', ...s.connections]);
  const lacks = [...p.sources, ...p.outputs].filter((c) => !have.has(c));
  const ask: Asked[] = [];
  if (p.sources.some((x) => FROM_GITHUB.includes(x)) && !s.repositories?.length) ask.push('repositories');
  if (p.runner === 'builtin:cpo' && !s.objectives?.length) ask.push('objectives');
  if (p.runner === 'builtin:cfo' && !s.finance) ask.push('finance');
  return { connect: [...new Set(lacks)].filter((c) => !UNBUILT.includes(c)), unbuilt: [...new Set(lacks)].filter((c) => UNBUILT.includes(c)), ask };
}
export const isReady = (s: Setup): boolean => !s.connect.length && !s.unbuilt.length && !s.ask.length;

export interface Answers { repositories?: string[]; objectives?: string[]; /** Month and amount, one pair to a line. */ spending?: string; monthBudget?: number }

/** The options of `role on` that give what is asked, as a person would type them. */
export const optionFor: Record<Asked, string> = { repositories: '--repository <owner/name>', objectives: '--objective "<text>"', finance: '--month-budget <amount> [--spent-in <YYYY-MM=amount>]...' };

const clean = (l: string[] | undefined): string[] => [...new Set((l ?? []).map((x) => x.trim()).filter(Boolean))];

function sheetOf(text: string): string {
  const rows = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).filter((l) => !/^month\b/i.test(l)).map((l) => {
    const m = /^(\d{4}-(?:0[1-9]|1[0-2]))\s*[,;=\s]\s*(\d+(?:\.\d+)?)$/.exec(l);
    if (!m) throw new Error(`'${l}' is not a month and an amount, such as 2026-12, 4200`);
    return `${m[1]},${m[2]}`;
  });
  if (!rows.length) throw new Error('give at least one month with what was spent, such as 2026-12, 4200');
  return ['month,amount', ...rows].join('\n') + '\n';
}

/** Connects what the assistant uses and saves what the person answered. Everything is checked before anything is written. */
export function makeReady(root: string, pack: Pack, a: Answers): string[] {
  const s = readSettings(root), need = setupOf(pack, s), said: string[] = [];
  if (need.unbuilt.length) throw new Error(`${pack.title} needs ${need.unbuilt.join(', ')}, which this version cannot connect yet`);
  const repositories = clean(a.repositories), objectives = clean(a.objectives);
  for (const r of repositories) if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw new Error(`'${r}' is not owner/name`);
  if (need.ask.includes('repositories') && !repositories.length) throw new Error(`choose at least one repository for ${pack.title} to read`);
  if (need.ask.includes('objectives') && !objectives.length) throw new Error('write at least one objective');
  const next: RoleSettings = { ...s, connections: [...new Set([...s.connections, ...need.connect])] };
  if (repositories.length) { next.repositories = clean([...(s.repositories ?? []), ...repositories]); said.push(`Reads ${next.repositories.join(', ')}.`); }
  if (objectives.length) { next.objectives = objectives; said.push(`Objectives: ${objectives.join('; ')}.`); }
  let sheet: string | undefined;
  if (need.ask.includes('finance') || a.monthBudget !== undefined) {
    if (!(Number.isFinite(a.monthBudget) && a.monthBudget! > 0)) throw new Error('the monthly budget is an amount above 0');
    const file = s.finance?.file ?? SHEET;
    if (a.spending?.trim()) {
      if (existsSync(companyFile(root, file))) throw new Error(`${file} already has your spending: change it there, or leave the months empty here`);
      sheet = sheetOf(a.spending);
    } else if (!existsSync(companyFile(root, file))) throw new Error('give at least one month with what was spent, such as 2026-12, 4200');
    next.finance = { file, monthBudget: a.monthBudget! };
    said.push(`Compares ${file} with a budget of ${a.monthBudget} a month.`);
  }
  if (sheet !== undefined) { const f = companyFile(root, next.finance!.file); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, sheet); }
  writeSettings(root, next);
  // Without a repository a finding reaches the Inbox, and approving it has nowhere to go.
  if (pack.outputs.includes('github-issue') && !next.repositories?.length) said.push('It can file issues once you say where: onecrew role repositories <owner/name>');
  if (need.connect.length) said.unshift(`Connected ${need.connect.join(', ')}.`);
  return said;
}
