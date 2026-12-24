/**
 * The per-project `dev-run` contract, a small convention some repositories use to make every project runnable the same way:
 *   dev-run.ps1 -Inside [opts]      run the project in this terminal (what a supervisor starts)
 *   dev-run.ps1 -Task list          print the names of the standard tasks (also `choices`, `links` when offered)
 *   dev-run.ps1 -Task <name> [...]  run one standard task and exit
 *   dev-run.ps1 -Task choices       print `Q|param|prompt`, `O|label|value`, `N|note` lines
 *   dev-run.ps1 -Task links         print `Label|url` lines
 * The POSIX twin takes --inside, --task <name>, --rebuild and --<param> <value>.
 * onecrew adopts this contract unchanged; projects need no edits.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Platform = 'win32' | 'posix';

export function platformOf(p: NodeJS.Platform = process.platform): Platform {
  return p === 'win32' ? 'win32' : 'posix';
}

export function runnerFile(dir: string, plat: Platform = platformOf()): string | null {
  const file = join(dir, plat === 'win32' ? 'dev-run.ps1' : 'dev-run.sh');
  return existsSync(file) ? file : null;
}

/**
 * Whether a runner reads the task option, or hands its arguments on to something that may. A runner that ignores it
 * would run the whole project when asked for its task list, so it is never asked.
 */
export function answersTasks(file: string): boolean {
  const text = readFileSync(file, 'utf8');
  return file.endsWith('.ps1') ? /\$Task\b|[@$]args\b|\$PSBoundParameters/i.test(text) : /--task\b|\$[@*1]|\$\{[@*1]/.test(text);
}

export interface Command {
  cmd: string;
  args: string[];
}

export type Mode = { kind: 'inside' } | { kind: 'task'; task: string } | { kind: 'open' };

export function buildCommand(file: string, mode: Mode, extra: string[] = [], plat: Platform = platformOf()): Command {
  if (plat === 'win32') {
    const base = ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file];
    if (mode.kind === 'inside') base.push('-Inside');
    if (mode.kind === 'task') base.push('-Task', mode.task);
    return { cmd: 'powershell.exe', args: [...base, ...extra] };
  }
  const base = [file];
  if (mode.kind === 'inside') base.push('--inside');
  if (mode.kind === 'task') base.push('--task', mode.task);
  return { cmd: 'bash', args: [...base, ...extra] };
}

/**
 * An npm project (for example a Remotion visuals repository) runs its package.json scripts through the shell:
 * Node refuses to spawn npm.cmd directly on Windows, and the script names come from the user's own package.json.
 */
export function npmCommand(script: string, extra: string[] = []): Command {
  const quoted = extra.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : JSON.stringify(a)));
  const tail = quoted.length ? ` -- ${quoted.join(' ')}` : '';
  return { cmd: `npm run ${script}${tail}`, args: [] };
}

/** The option that asks the project for a clean build. */
export function rebuildFlag(plat: Platform = platformOf()): string {
  return plat === 'win32' ? '-Rebuild' : '--rebuild';
}

/** How an answer to a `Q|param|...` question is passed to the project. */
export function answerArgs(param: string, value: string, plat: Platform = platformOf()): string[] {
  if (plat === 'win32') return ['-' + param.charAt(0).toUpperCase() + param.slice(1), value];
  return ['--' + param, value];
}

export interface TaskList {
  tasks: string[];
  hasChoices: boolean;
  hasLinks: boolean;
}

export function parseTaskList(output: string): TaskList {
  const words = output.split(/\s+/).filter(Boolean);
  return {
    tasks: words.filter((w) => w !== 'choices' && w !== 'links'),
    hasChoices: words.includes('choices'),
    hasLinks: words.includes('links'),
  };
}

export interface Choice {
  kind: 'none' | 'note' | 'question';
  note?: string;
  param?: string;
  prompt?: string;
  options: { label: string; value: string }[];
}

export function parseChoices(output: string): Choice {
  const choice: Choice = { kind: 'none', options: [] };
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [kind, first = '', second = ''] = splitN(line, '|', 3);
    if (kind === 'N') return { kind: 'note', note: first, options: [] };
    if (kind === 'Q') {
      choice.kind = 'question';
      choice.param = first;
      choice.prompt = second;
    } else if (kind === 'O') {
      choice.options.push({ label: first, value: second });
    }
  }
  return choice;
}

export function parseLinks(output: string): { label: string; url: string }[] {
  const links: { label: string; url: string }[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const [label, url] = splitN(raw.trim(), '|', 2);
    if (label && url) links.push({ label, url });
  }
  return links;
}

/** Split on the first n-1 separators, leaving the remainder in the last part. */
function splitN(text: string, sep: string, n: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (out.length < n - 1) {
    const i = rest.indexOf(sep);
    if (i < 0) break;
    out.push(rest.slice(0, i));
    rest = rest.slice(i + sep.length);
  }
  out.push(rest);
  return out;
}
