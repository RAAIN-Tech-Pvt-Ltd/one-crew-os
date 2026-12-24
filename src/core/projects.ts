/**
 * `onecrew projects add|remove|list`: registers a runnable project that onecrew cannot find by itself (a folder with no
 * dev-run script and no start script in its package.json, or a start command that is not a script). Registered
 * projects are kept in the workspace settings; nothing is written into the repository.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { Client } from './daemon/client.ts';
import type { EntryView, StatusView } from './protocol.ts';
import { workspacePaths } from './paths.ts';
import { writeJsonAtomic } from './state.ts';
import { discoverScripts, pickStartScript } from './scripts.ts';
import { isDatabaseFolder, repositoryOf } from './stacks.ts';
import { discoverProjects, loadConfig } from './workspace.ts';
import type { Config, ExtraProject, ProjectInfo } from './workspace.ts';

export const PROJECTS_HELP = `onecrew projects                                  every project onecrew runs here, started or not
onecrew projects list                             the same list
onecrew projects add <folder>                     add a folder onecrew did not list; how it starts is read from it
onecrew projects add <name> --dir <folder> [--command "<start command>"]
                                               the same with a name of your own, or a start command of your own
onecrew projects remove <name>                 unregister one you added (found projects are not removed)
onecrew projects rename <name> <new name>      show and call a project by your own name (back: rename it to its first name)

Examples:
  onecrew projects add src/backend
  onecrew projects add website --dir . --command "npm run site:serve"
  onecrew projects add platform --dir platform --command "node main.ts"
After a change, start it with: onecrew start <name>`;

const NAME = /^[a-z0-9][a-z0-9._-]*$/i;

const SIZE_SKIP = new Set(['node_modules', '.git', '.dev', '.onecrew', 'dist', 'build']);

/** Only projects inside this workspace are listed: a folder that is its own repository is its own workspace. */
function insideWorkspace(dir: string, root: string): boolean {
  const rel = relative(root, dir);
  return !rel.startsWith('..') && !existsSync(join(dir, '.git'));
}

/** Source size of a project folder, without dependencies and build output, which the package manager owns. */
function sizeOf(dir: string): string {
  let total = 0;
  let files = 0;
  const walk = (d: string): void => {
    let entries: string[];
    try { entries = readdirSync(d); } catch { return; }
    for (const name of entries.sort()) {
      if (name === '.git' || name.startsWith('.') || SIZE_SKIP.has(name)) continue;
      const full = join(d, name);
      try {
        const s = statSync(full);
        if (s.isDirectory()) walk(full);
        else { total += s.size; files += 1; }
      } catch { /* a file that vanishes mid-walk changes nothing */ }
    }
  };
  walk(dir);
  return total < 1024 ? `${total} B` : total < 1024 * 1024 ? `${(total / 1024).toFixed(0)} KB` : `${(total / 1024 / 1024).toFixed(1)} MB`;
}

/** How long a running project has been up, in a human form. */
function uptime(startedAt: number): string {
  const s = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** How a project starts, in the words of the command it runs: what `projects` and setup show. */
export function howItStarts(p: ProjectInfo): string {
  if (p.kind === 'dev-run') return 'dev-run script';
  if (p.command) return p.command;
  if (p.members?.length) return `starts ${p.members.join(', ')}`;
  if (p.startScript) {
    const def = discoverScripts(p.dir).find((s) => s.name === p.startScript);
    if (!def) return p.startScript;
    // A database's server runs where its compose file is, which is worth saying.
    return resolve(def.cwd) === resolve(p.dir) ? def.command : `${def.command} (in ${relative(repositoryOf(p.dir), def.cwd).split(/[\\/]/).join('/') || '.'})`;
  }
  if (isDatabaseFolder(p.dir)) return 'database (SQL files): no server found to start';
  return 'its own scripts';
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value, e.g. ${name} ${name === '--dir' ? 'platform' : '"npm run dev"'}`);
  return value;
}

/** Projects onecrew finds on its own in the workspace, with the settings applied. */
function foundNames(root: string, config: Config): string[] {
  return discoverProjects(root, { ...config, extraProjects: [] }).map((p) => p.name);
}

/** The name a folder gets when none is given: its own name, in the letters a project name may use. */
export function defaultName(dir: string): string {
  return basename(dir).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '') || 'project';
}

/**
 * What starts a folder, read from it: a solution's programs, or the one start command its stack has (dotnet run,
 * flutter run, a package.json dev script, a database's compose service ...). Null when nothing there says.
 */
export function detectStart(dir: string): string | null {
  const scripts = discoverScripts(dir);
  const programs = scripts.filter((s) => s.source === 'standard' && s.service && /^dotnet-run-/.test(s.name));
  if (programs.length > 1) return `a .NET solution; start runs ${programs.map((s) => s.name.slice('dotnet-run-'.length)).join(', ')}, each with dotnet run`;
  const start = pickStartScript(scripts);
  return start ? `starts with ${start.command}` : null;
}

/** Says so when a folder is already a project here, so it is not added twice. Throws when there is no such folder. */
export function whatIsThere(dir: string, root: string, config: Config): string | null {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`there is no folder at ${dir}.`);
  const p = discoverProjects(root, config).find((x) => resolve(x.dir) === resolve(dir));
  return p ? `${relative(root, dir) || '.'} is already in the list as ${p.name} (${howItStarts(p)}). Start it with: onecrew start ${p.name}` : null;
}

/**
 * Checks a project request and returns the entry to register. Used by `projects add` and by setup, so both give the
 * same answers. The start command is read from the folder when none is given. Throws with the reason; nothing is
 * written here.
 */
export function newProject(args: string[], root: string, cwd: string, config: Config): ExtraProject {
  let name = args[0];
  if (!name || name.startsWith('--')) throw new Error('projects add needs a name or a folder, e.g. onecrew projects add src/backend   or   onecrew projects add website --dir . --command "npm run serve"');
  const command = flag(args, '--command');
  if (command !== undefined && !command.trim()) throw new Error(`projects add ${name} needs --command "<start command>", e.g. --command "npm run dev".`);
  let given = flag(args, '--dir');
  // `projects add src/backend`: the folder alone; its name is the folder's.
  if (given === undefined && (/[\\/]/.test(name) || (!NAME.test(name) && existsSync(resolve(cwd, name))))) { given = name; name = defaultName(resolve(cwd, name)); }
  if (!NAME.test(name)) throw new Error(`'${name}' is not a usable name: letters, digits, '.', '_' and '-', starting with a letter or digit.`);
  const dir = resolve(cwd, given ?? '.');
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`there is no folder at ${dir}. Give an existing folder with --dir.`);
  if (foundNames(root, config).includes(name)) throw new Error(`'${name}' is already a project onecrew finds here; pick another name.`);
  if ((config.extraProjects ?? []).some((e) => e.name === name)) throw new Error(`'${name}' is already registered. Remove it first: onecrew projects remove ${name}`);
  if (command) return { name, dir, kind: 'scripts', command: command.trim() };
  if (!detectStart(dir)) throw new Error(`projects add ${name} needs --command "<start command>": nothing in ${dir} says how it starts (no package.json script, .NET program, Flutter app, compose file and so on).`);
  return { name, dir, kind: 'scripts' };
}

/**
 * Runs one `projects` command and returns the lines to print. Throws with the reason when the request is wrong, so
 * the caller exits non-zero; nothing is written unless the whole request is valid.
 */
export async function projectsCommand(args: string[], root: string, cwd: string, json = false): Promise<{ lines: string[]; changed: boolean }> {
  const file = workspacePaths(root).config;
  // loadConfig treats an unreadable file as empty, and a write would then erase the settings: refuse instead.
  if (existsSync(file)) {
    try { JSON.parse(readFileSync(file, 'utf8')); } catch (err) {
      throw new Error(`the settings file ${file} is not valid JSON (${(err as Error).message}). Fix it before changing projects.`);
    }
  }
  const config: Config = loadConfig(file);
  const registered = config.extraProjects ?? [];
  const verb = args[0] ?? '';

  if (verb === 'add') {
    const entry = newProject(args.slice(1), root, cwd, config);
    writeJsonAtomic(file, { ...config, extraProjects: [...registered, entry] });
    return { lines: [`added ${entry.name}: ${entry.command ?? detectStart(entry.dir)} in ${entry.dir}`, `start it with: onecrew start ${entry.name}`], changed: true };
  }

  if (verb === 'rename') {
    const [, from, to] = args;
    if (!from || !to) throw new Error('projects rename needs the name and the new name, e.g. onecrew projects rename web storefront');
    const all = discoverProjects(root, config);
    if (!all.some((p) => p.name === from)) throw new Error(`unknown project '${from}'; known: ${all.map((p) => p.name).join(', ')}`);
    if (!NAME.test(to) || /^(all|home|\d+)$/i.test(to)) throw new Error(`'${to}' is not a usable name: letters, digits, '.', '_' and '-', starting with a letter or digit; not all, home or a number.`);
    if (to === from) return { lines: [`${from} already has that name`], changed: false };
    const names = config.projectNames ?? {};
    const first = Object.keys(names).find((k) => names[k] === from) ?? from;
    if (all.some((p) => p.name === to)) throw new Error(`'${to}' is already a project here; pick another name.`);
    let running = false;
    try {
      const c = await Client.open(root, { autostart: false });
      try { running = (await c.call<StatusView>('status')).entries.some((e) => e.project === from && e.state === 'running'); }
      finally { c.close(); }
    } catch { /* no daemon, so nothing of this workspace is being watched */ }
    if (running) throw new Error(`${from} is running; stop it first (stop ${from}), so its run is not left under the old name.`);
    const projectNames = { ...names };
    if (to === first) delete projectNames[first];
    else projectNames[first] = to;
    // Every setting that names the project follows it.
    const list = (v: string[] | undefined) => v?.map((n) => (n === from ? to : n));
    const keyed = <T>(v: Record<string, T> | undefined) => v && Object.fromEntries(Object.entries(v).map(([k, x]) => [k === from ? to : k, x]));
    writeJsonAtomic(file, { ...config, projectNames, defaultProjects: list(config.defaultProjects), autoStart: list(config.autoStart), startOptions: keyed(config.startOptions), reloadKeys: keyed(config.reloadKeys) });
    return { lines: [`renamed ${from} to ${to}`], changed: true };
  }

  if (verb === 'remove') {
    const typed = args[1];
    if (!typed) throw new Error('projects remove needs a name, e.g. onecrew projects remove website');
    const name = Object.keys(config.projectNames ?? {}).find((k) => config.projectNames![k] === typed) ?? typed;
    if (!registered.some((e) => e.name === name)) {
      throw new Error(`'${name}' is not a registered project. Only projects added with onecrew projects add can be removed; a project onecrew finds itself stays until its folder changes.`);
    }
    writeJsonAtomic(file, { ...config, extraProjects: registered.filter((e) => e.name !== name) });
    return { lines: [`removed ${name}. Add it again any time with: onecrew projects add ${name} --dir <folder> --command "<start command>"`], changed: true };
  }

  if (verb === 'list' || verb === '') {
    const all = discoverProjects(root, config).filter((p) => insideWorkspace(p.dir, root));
    if (!all.length && json) return { lines: ['[]'], changed: false };
    if (!all.length) return { lines: ['no projects found here yet: onecrew init sets the workspace up, or onecrew projects add <name> --dir <folder> --command "<start command>"'], changed: false };
    const head = ['project', 'status', 'how it starts', 'path', 'size', 'time'];
    const base = all.map((p) => [
      p.name,
      '', // filled in below when the daemon answers
      howItStarts(p),
      relative(root, p.dir) || '.',
      sizeOf(p.dir),
      '',
    ]);
    // Status and uptime come from the daemon when it answers; without one the projects are still listed.
    let entries: EntryView[] = [];
    try {
      const c = await Client.open(root, { autostart: false });
      try { entries = (await c.call<StatusView>('status')).entries.filter((e) => e.kind === 'service'); }
      finally { c.close(); }
    } catch { /* no daemon: the list still works, status stays unknown */ }
    for (const row of base) {
      const members = all.find((p) => p.name === row[0])?.members ?? [];
      const e = entries.find((x) => (x.project === row[0] || members.includes(x.project)) && x.state === 'running');
      row[1] = e ? 'running' : entries.some((x) => x.project === row[0]) ? 'not running' : 'not started';
      row[5] = e?.startedAt ? uptime(e.startedAt) : '—';
    }
    if (json) {
      const rows = base.map((r, i) => ({ name: r[0], kind: all[i]?.kind ?? null, status: r[1], startsWith: r[2], path: r[3], size: r[4], uptime: r[5] === '—' ? null : r[5] }));
      return { lines: [JSON.stringify(rows, null, 2)], changed: false };
    }
    const w = [head, ...base].reduce<number[]>((acc, r) => r.map((c, i) => Math.max(acc[i] ?? 0, c.length)), []);
    const line = (r: string[]) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(w[i] ?? 0))).join('  ').trimEnd();
    return { lines: [line(head), ...base.map(line)], changed: false };
  }

  throw new Error(`unknown projects action '${verb}'.\n${PROJECTS_HELP}`);
}
