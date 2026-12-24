/**
 * `onecrew look`: what an existing repository says about itself, in one screen, before anything is set up. It joins what
 * other commands already read: the projects and how each starts, their tests, what stands out in the files and history,
 * and whether the coding agents on this computer would find instructions here. It writes nothing, starts none of the
 * repository's commands and uses no network, so it needs no trust and no sign-in.
 */
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, join, relative, resolve } from 'node:path';
import { paint } from '../ui/ansi.ts';
import { AGENTS } from './agents/list.ts';
import * as g from './git/git.ts';
import { howItStarts } from './projects.ts';
import { detectSuites } from './testing/tests.ts';
import { insights, sourceFiles } from './tools/insights.ts';
import { clean } from './work/model.ts';
import { discoverProjects, isSetUp } from './workspace.ts';

export interface Look {
  repository: string;
  branch?: string;
  projects: { name: string; folder: string; start: string | null; tests: { command: string; runner: string; declared: boolean }[] }[];
  /** What to read first, most serious first. Heuristics over text and history: they point, they do not prove. */
  standsOut: { what: string; more: string }[];
  /** Of the coding agents installed here, which would find instructions for this repository. */
  agents: { name: string; reads: string; present: boolean }[];
  next: { command: string; why: string }[];
  notes: string[];
}

const LISTED = 5;
/** "3 variable(s) are" as a person would write it: "3 variables are", "1 variable is". */
const counted = (t: string): string => t.replace(/\b(\d+) ([^\d(]*)\(s\)( are)?/g, (_, n: string, what: string, are?: string) => `${n} ${what}${n === '1' ? '' : 's'}${are ? (n === '1' ? ' is' : ' are') : ''}`);
const onPath = (command: string, env: NodeJS.ProcessEnv): boolean => {
  const names = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', '.com'].map((e) => command + e) : [command];
  return (env.PATH ?? env.Path ?? '').split(delimiter).some((dir) => dir && names.some((n) => existsSync(join(dir, n))));
};

export function look(from: string, env: NodeJS.ProcessEnv = process.env): Look {
  const top = g.topLevel(resolve(from));
  const root = top ?? resolve(from);
  const notes: string[] = [];

  const suites = detectSuites(root);
  const projects = discoverProjects(root, {}).map((p) => {
    const start = howItStarts(p);
    const startable = p.kind === 'dev-run' || Boolean(p.startScript || p.command || p.members?.length);
    return {
      name: clean(p.name), folder: relative(root, p.dir).split('\\').join('/') || '.', start: startable ? clean(start) : null,
      tests: suites.filter((s) => s.project === p.name).map((s) => ({ command: clean(s.command), runner: s.runner, declared: s.source === 'declared' })),
    };
  });

  const standsOut: Look['standsOut'] = [];
  if (top) {
    const secret = sourceFiles(root).filter((f) => /(^|\/)\.env(\.[a-z]+)?$/i.test(f) && !/example|sample|template/i.test(f)).map((f) => clean(f));
    if (secret.length) standsOut.push({ what: `${secret.length === 1 ? 'an environment file is' : `${secret.length} environment files are`} committed: ${secret.slice(0, 3).join(', ')}`, more: 'onecrew audit' });
    const rows = insights(root).rows.filter((r) => r.level === 'fail' || r.level === 'warn');
    for (const level of ['fail', 'warn']) for (const r of rows.filter((x) => x.level === level)) standsOut.push({ what: counted(clean(r.detail ?? r.label)), more: r.fix ?? '' });
  } else notes.push('This folder is not a git repository, so its history and files were not looked through.');
  const untested = projects.filter((p) => p.start && !p.tests.length).map((p) => p.name);
  if (untested.length) standsOut.push({ what: `no tests found in ${untested.slice(0, 4).join(', ')}${untested.length > 4 ? ` and ${untested.length - 4} more` : ''}`, more: 'onecrew tests advise' });

  const agents = AGENTS.filter((a) => !a.acpOnly && onPath(a.command, env)).flatMap((a) => {
    const reads = a.account?.instructions ?? a.reads;
    if (!reads) return [];
    const found = [reads, ...(a.readsInstead ?? [])].find((f) => existsSync(join(root, f)));
    return [{ name: a.name, reads: found ?? reads, present: found !== undefined }];
  });

  const next: Look['next'] = [];
  const first = projects.find((p) => p.start);
  if (first) next.push({ command: `onecrew start ${first.name}`, why: 'run it, with its log beside you' });
  if (projects.some((p) => p.tests.length)) next.push({ command: 'onecrew tests', why: 'run the tests found above' });
  for (const s of standsOut) if (next.length < 2 && s.more && !next.some((n) => n.command === s.more)) next.push({ command: s.more, why: s.what });
  const setUp = isSetUp(root);
  next.push(setUp ? { command: 'onecrew next', why: 'what to do next here, and why' } : { command: 'onecrew setup', why: 'keep this: hand work from one session to the next, and check what an agent says it did' });
  if (next.length < 3) next.push({ command: 'onecrew insights', why: 'what is worth cleaning up' });

  const branch = top ? clean(g.runGit(root, ['--no-optional-locks', 'branch', '--show-current'])) : '';
  return { repository: clean(root.split(/[\\/]/).filter(Boolean).at(-1) ?? root), ...(branch ? { branch } : {}), projects, standsOut: standsOut.slice(0, LISTED), agents, next: next.slice(0, 3), notes };
}

export function renderLook(l: Look): string {
  const out: string[] = [paint(l.repository, 'cyan') + (l.branch ? paint(`  on ${l.branch}`, 'darkgray') : ''), ''];
  const names = Math.max(4, ...l.projects.map((p) => p.name.length)) + 2;
  const starts = Math.max(8, ...l.projects.map((p) => (p.start ?? 'nothing to start').length)) + 2;
  out.push(paint('What it runs', 'cyan'));
  if (!l.projects.length) out.push('  no project found: no package.json, solution, compose file or script this knows how to start');
  for (const p of l.projects) out.push(`  ${p.name.padEnd(names)}${(p.start ?? 'nothing to start').padEnd(starts)}${paint(p.tests.length ? `tests: ${p.tests.map((t) => t.command).join(', ')}` : 'no tests found', p.tests.length ? 'gray' : 'yellow')}`);
  out.push('', paint('What stands out', 'cyan'));
  if (!l.standsOut.length) out.push('  nothing');
  for (const s of l.standsOut) out.push(`  ${s.what}${s.more ? paint(`   ${s.more}`, 'darkgray') : ''}`);
  if (l.agents.length) {
    const width = Math.max(...l.agents.map((a) => a.name.length)) + 2;
    out.push('', paint('Coding agents on this computer', 'cyan'));
    for (const a of l.agents) out.push(`  ${a.name.padEnd(width)}${a.present ? `reads ${a.reads} here` : `finds no ${a.reads} here, so it starts with no instructions`}`);
  }
  const width = Math.max(...l.next.map((n) => n.command.length)) + 2;
  out.push('', paint('Next', 'cyan'));
  for (const n of l.next) out.push(`  ${n.command.padEnd(width)}${paint(n.why, 'gray')}`);
  out.push('', ...l.notes, paint('Nothing was written, and nothing in the repository was run.', 'darkgray'));
  return out.join('\n');
}

const esc = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** One page that stands alone: no script, no outside file, and no product name on it. */
export function lookPage(l: Look): string {
  const list = (rows: string[]): string => (rows.length ? `<ul>${rows.map((r) => `<li>${r}</li>`).join('')}</ul>` : '<p>Nothing.</p>');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(l.repository)}</title>
<style>:root{color-scheme:light dark}body{font:16px/1.55 system-ui,sans-serif;max-width:52rem;margin:2.5rem auto;padding:0 1rem}h1{font-size:1.6rem}h2{font-size:1.1rem;margin-top:2rem}.t{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:.45rem .9rem .45rem 0;border-bottom:1px solid #8884}code{font-size:.92em}</style></head>
<body><h1>${esc(l.repository)}</h1>${l.branch ? `<p>On ${esc(l.branch)}</p>` : ''}
<h2>What it runs</h2>${l.projects.length ? `<div class="t"><table><thead><tr><th>Project</th><th>Folder</th><th>Starts with</th><th>Tests</th></tr></thead><tbody>${l.projects.map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.folder)}</td><td>${p.start ? `<code>${esc(p.start)}</code>` : 'nothing to start'}</td><td>${p.tests.map((t) => `<code>${esc(t.command)}</code>`).join('<br>') || 'none found'}</td></tr>`).join('')}</tbody></table></div>` : '<p>No project found.</p>'}
<h2>What stands out</h2>${list(l.standsOut.map((s) => esc(s.what)))}
${l.agents.length ? `<h2>Coding agents</h2>${list(l.agents.map((a) => `${esc(a.name)}: ${a.present ? `reads ${esc(a.reads)}` : `no ${esc(a.reads)} here`}`))}` : ''}
<h2>Next</h2>${list(l.next.map((n) => `<code>${esc(n.command)}</code>: ${esc(n.why)}`))}
${l.notes.map((n) => `<p>${esc(n)}</p>`).join('')}</body></html>
`;
}

export const LOOK_USAGE = `onecrew look [folder]            what this repository runs, how it is tested, what stands out and what to do next
onecrew look --json              the same, for a script
onecrew look --html <file>       the same, as a page to keep or share
It writes nothing else, runs none of the repository's commands and needs no setup, network or sign-in.`;

export function lookCommand(args: string[], from: string, out: (t: string) => void, json = args.includes('--json')): number {
  if (args.includes('--help') || args.includes('-h')) { out(LOOK_USAGE); return 0; }
  const at = args.indexOf('--html');
  const file = at >= 0 ? args[at + 1] : undefined;
  if (at >= 0 && (!file || file.startsWith('-'))) { out('--html needs a file, for example: onecrew look --html look.html'); return 2; }
  const folder = args.find((a, i) => !a.startsWith('-') && (at < 0 || i !== at + 1));
  const dir = resolve(from, folder ?? '.');
  if (!existsSync(dir) || !statSync(dir).isDirectory()) { out(`there is no folder ${dir}`); return 2; }
  const l = look(dir);
  if (file) { writeFileSync(resolve(from, file), lookPage(l)); out(`wrote ${resolve(from, file)}`); return 0; }
  out(json ? JSON.stringify(l, null, 2) : renderLook(l));
  return 0;
}
