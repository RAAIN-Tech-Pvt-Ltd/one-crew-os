/**
 * The column beside an open project: the services it answers on, the services inside its folder when it has several,
 * and its tests with how each last ended. A click puts the matching command in the input.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EntryView } from '../core/protocol.ts';
import type { Color } from './ansi.ts';

export const PROJECT_SIDE = 38;
/** Narrower than this, the output keeps the whole width. */
export const SIDE_FROM = 100;

/** `run` marks a command that only shows something, so a click runs it without waiting for Enter. */
export interface SideRow { text: string; color: Color; fill?: string; run?: boolean }
export interface Service { label: string; url: string }
export interface Inside { name: string; folder: string; command: string }

const LOCAL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?[^\s'"<>|)\]]*/gi;

/** The addresses of a project: the ones it declares (`label url`), then local ones it printed, one per port. */
export function services(declared: readonly string[], tail: readonly string[]): Service[] {
  const found = new Map<string, Service>();
  const add = (label: string, address: string) => {
    // A sentence's own punctuation is not part of the address.
    const url = address.replace(/[.,;:]+$/, '');
    let key: string;
    try { key = new URL(url).port || new URL(url).protocol; } catch { return; }
    if (!found.has(key)) found.set(key, { label, url });
  };
  for (const d of declared) { const at = d.lastIndexOf(' '); add(d.slice(0, at).replace(/^\[(up|down)\] /, '') || 'link', d.slice(at + 1)); }
  for (const line of tail) for (const m of line.matchAll(LOCAL)) add(`port ${/:(\d+)/.exec(m[0].slice(6))?.[1] ?? ''}`.trim(), m[0].replace('0.0.0.0', 'localhost'));
  return [...found.values()];
}

/** The folders inside a project that run on their own: one with a package.json that has a dev or start script, or a .NET web project. */
export function servicesInside(dir: string): Inside[] {
  const folders = (at: string): string[] => { try { return readdirSync(join(dir, at), { withFileTypes: true }).filter((e) => e.isDirectory() && !/^(\.|node_modules$|dist$|build$|bin$|obj$)/.test(e.name)).map((e) => (at ? `${at}/${e.name}` : e.name)); } catch { return []; } };
  const candidates = folders('').flatMap((f) => (/^(services|apps|packages|src)$/i.test(f) ? folders(f) : [f])).slice(0, 80);
  return candidates.flatMap((folder): Inside[] => {
    const name = folder.split('/').at(-1)!;
    try {
      const scripts = (JSON.parse(readFileSync(join(dir, folder, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
      const script = ['dev', 'start', 'serve'].find((s) => scripts[s]);
      // A folder name with shell characters is not turned into a command.
      return script && /^[\w./-]+$/.test(folder) ? [{ name, folder, command: `!npm --prefix ${folder} run ${script}` }] : [];
    } catch { /* not a Node service */ }
    try {
      const project = readdirSync(join(dir, folder)).find((f) => f.endsWith('.csproj'));
      return project && /^[\w./-]+$/.test(folder) && /Microsoft\.NET\.Sdk\.(Web|Worker)/.test(readFileSync(join(dir, folder, project), 'utf8')) ? [{ name, folder, command: `!dotnet run --project ${folder}` }] : [];
    } catch { return []; }
  });
}

export const testTasks = (tasks: readonly string[]): string[] => tasks.filter((t) => /(^|[:_-])(test|tests|lint|check|e2e|typecheck|spec)([:_-]|$)/i.test(t));

/** The task a job ran, when the job is one of this project's: `<project>/<task>`. */
const taskOf = (project: string, e: EntryView): string | null => (e.kind === 'job' && e.name.startsWith(`${project}/`) ? e.name.slice(project.length + 1) : null);

/** How a task last ended, from the job it ran as. */
export function lastRun(project: string, task: string, entries: readonly EntryView[]): { state: string; color: Color } {
  const e = entries.find((x) => taskOf(project, x) === task);
  if (!e) return { state: 'not run', color: 'darkgray' };
  if (e.state === 'running') return { state: 'running…', color: 'yellow' };
  return e.exitCode === 0 ? { state: 'passed', color: 'green' } : { state: `failed (${e.exitCode ?? '?'})`, color: 'red' };
}

export function projectSide(o: { project: string; entry?: EntryView; entries: readonly EntryView[]; tasks: readonly string[]; links: readonly string[]; up: ReadonlyMap<string, boolean>; inside: readonly Inside[] }, height: number): SideRow[] {
  const rows: SideRow[] = [];
  const put = (text: string, color: Color = 'gray', fill?: string, run?: boolean) => rows.push({ text: text.length > PROJECT_SIDE ? `${text.slice(0, PROJECT_SIDE - 1)}…` : text, color, ...(fill ? { fill } : {}), ...(run ? { run } : {}) });
  const running = o.entry?.state === 'running';

  const found = services(o.links, running ? o.entry!.tail : []);
  put(`Services (${found.length})${found.length ? '   click to open' : ''}`, 'cyan');
  if (!found.length) put(running ? '  no address seen yet' : '  start the project to see them', 'darkgray');
  for (const s of found.slice(0, 6)) {
    const answers = running ? o.up.get(s.url) : false;
    put(`  ${answers ? '●' : '○'} ${s.label}  ${s.url.replace(/^https?:\/\//, '')}`, answers ? 'green' : 'gray', `browse ${o.project} ${s.url}`, true);
  }

  if (o.inside.length > 1) {
    put('');
    put(`Inside this project (${o.inside.length})   click to use`, 'cyan');
    for (const i of o.inside.slice(0, 8)) put(`  ▸ ${i.name}  ${i.folder}`, 'gray', i.command);
  }

  put('');
  const tests = testTasks(o.tasks);
  put(`Tests (${tests.length})${tests.length ? '   click to run' : ''}`, 'cyan');
  if (!tests.length) put('  no test task in this project', 'darkgray');
  for (const t of tests.slice(0, 10)) {
    const r = lastRun(o.project, t, o.entries);
    put(`  ${t.padEnd(18)} ${r.state}`, r.color, `task ${o.project} ${t}`);
  }

  const other = o.entries.flatMap((e) => { const task = taskOf(o.project, e); return task && !tests.includes(task) ? [{ task, name: e.name }] : []; });
  if (other.length) {
    put('');
    put('Other runs', 'cyan');
    for (const e of other.slice(0, 5)) { const r = lastRun(o.project, e.task, o.entries); put(`  ${e.task.padEnd(18)} ${r.state}`, r.color, `logs ${e.name}`); }
  }
  return rows.slice(0, Math.max(0, height));
}
