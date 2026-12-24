/**
 * `onecrew starter`: optional files that make a project easy to open: an editor tasks file, a run script and a short
 * readme in the project, and a launcher on the desktop, in the start menu or in a folder you choose. Nothing is
 * written by `plan`; `apply` never overwrites a file that differs unless that file is named with `--overwrite`;
 * `remove` deletes only files that still hold exactly what was written. The taskbar cannot be pinned from here:
 * the operating system leaves that to the person.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export type Platform = 'win32' | 'darwin' | 'linux';
export type Target = 'project' | 'desktop' | 'startmenu' | { folder: string };

export interface Entry { path: string; content: string; kind: 'starter' | 'launcher'; executable?: boolean }
export interface Env { platform: Platform; home: string; appData?: string; icon?: string }

const platformOf = (p: NodeJS.Platform): Platform => (p === 'win32' || p === 'darwin' ? p : 'linux');
export const currentEnv = (): Env => ({ platform: platformOf(process.platform), home: homedir(), ...(process.env.APPDATA ? { appData: process.env.APPDATA } : {}) });

/** The folder a launcher goes in for each target, per platform. */
export function launcherFolder(target: Target, root: string, env: Env): string {
  if (typeof target === 'object') return resolve(target.folder);
  if (target === 'project') return root;
  if (target === 'desktop') return join(env.home, 'Desktop');
  if (env.platform === 'win32') return join(env.appData ?? join(env.home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  if (env.platform === 'darwin') return join(env.home, 'Applications');
  return join(env.home, '.local', 'share', 'applications');
}

/** The launcher for one platform: it opens the deck for `root`. */
export function launcher(root: string, target: Target, env: Env): Entry {
  const dir = launcherFolder(target, root, env);
  if (env.platform === 'win32') {
    return { kind: 'launcher', path: join(dir, 'OneCrew.cmd'), content: `@echo off\r\nrem Opens the onecrew deck for this project.\r\ncd /d "${root}"\r\ncall onecrew deck\r\nif errorlevel 1 pause\r\n` };
  }
  if (env.platform === 'darwin') {
    return { kind: 'launcher', path: join(dir, 'OneCrew.command'), executable: true, content: `#!/bin/sh\n# Opens the onecrew deck for this project.\ncd "${root}" || exit 1\nexec onecrew deck\n` };
  }
  return {
    kind: 'launcher', path: join(dir, 'onecrew.desktop'), executable: true,
    content: `[Desktop Entry]\nType=Application\nName=OneCrew\nComment=Run and watch every project in ${root}\nExec=sh -c 'cd "${root}" && onecrew deck'\nTerminal=true\n${env.icon ? `Icon=${env.icon}\n` : ''}`,
  };
}

export type Kind = 'node' | 'python' | 'go' | 'other';
export function projectKind(root: string): Kind {
  if (existsSync(join(root, 'package.json'))) return 'node';
  if (existsSync(join(root, 'pyproject.toml')) || existsSync(join(root, 'requirements.txt'))) return 'python';
  if (existsSync(join(root, 'go.mod'))) return 'go';
  return 'other';
}

const RUN_HINT: Record<Kind, string> = { node: 'npm install', python: 'python -m venv .venv', go: 'go mod download', other: 'your own setup command' };

/** The starter files written into the project. */
export function starterFiles(root: string, env: Env): Entry[] {
  const kind = projectKind(root);
  const tasks = {
    version: '2.0.0',
    tasks: [
      { label: 'onecrew: deck', type: 'shell', command: 'onecrew deck', problemMatcher: [] },
      { label: 'onecrew: start everything', type: 'shell', command: 'onecrew start', problemMatcher: [] },
      { label: 'onecrew: checks', type: 'shell', command: 'onecrew standards check', problemMatcher: [] },
    ],
  };
  const entries: Entry[] = [
    { kind: 'starter', path: join(root, '.vscode', 'tasks.json'), content: `${JSON.stringify(tasks, null, 2)}\n` },
    { kind: 'starter', path: join(root, 'onecrew.md'), content: `# Working here with OneCrew\n\nThis is a ${kind === 'other' ? 'project' : `${kind} project`}. Before the first run: \`${RUN_HINT[kind]}\`.\n\n- \`onecrew deck\` opens the deck: every project, its status and its logs.\n- \`onecrew start\` starts the projects; \`onecrew stop\` stops them.\n- \`onecrew standards check\` runs the checks.\n- Remove the files this step wrote: \`onecrew starter remove\`.\n` },
  ];
  if (env.platform === 'win32') entries.push({ kind: 'starter', path: join(root, 'run.cmd'), content: '@echo off\r\nrem Starts the projects with onecrew.\r\ncd /d "%~dp0"\r\ncall onecrew start\r\n' });
  else entries.push({ kind: 'starter', path: join(root, 'run.sh'), executable: true, content: '#!/bin/sh\n# Starts the projects with onecrew.\ncd "$(dirname "$0")" || exit 1\nexec onecrew start\n' });
  return entries;
}

export function plan(root: string, targets: Target[], env: Env = currentEnv(), withStarterFiles = true): Entry[] {
  const out = withStarterFiles ? starterFiles(root, env) : [];
  for (const t of targets) out.push(launcher(root, t, env));
  const seen = new Set<string>();
  return out.filter((e) => !seen.has(e.path) && seen.add(e.path));
}

export type State = 'new' | 'same' | 'differs';
export const stateOf = (e: Entry): State => (!existsSync(e.path) ? 'new' : readFileSync(e.path, 'utf8') === e.content ? 'same' : 'differs');

export interface Result { lines: string[]; code: number; written: string[] }

/** Writes the plan. A file that differs stops the whole run (exit 2, nothing written) unless it is listed in `overwrite`. */
export function apply(entries: Entry[], overwrite: string[] = []): Result {
  const blocked = entries.filter((e) => stateOf(e) === 'differs' && !overwrite.map((p) => resolve(p)).includes(resolve(e.path)));
  if (blocked.length) {
    return { code: 2, written: [], lines: [...blocked.map((e) => `${e.path} exists and is different. Nothing was written.`), 'To replace a file, name it: --overwrite <path> (repeat for each)'] };
  }
  const lines: string[] = [];
  const written: string[] = [];
  for (const e of entries) {
    const state = stateOf(e);
    if (state === 'same') { lines.push(`${e.path} is already there.`); continue; }
    mkdirSync(dirname(e.path), { recursive: true });
    writeFileSync(e.path, e.content);
    if (e.executable) { try { chmodSync(e.path, 0o755); } catch { /* no execute bit on this file system */ } }
    written.push(e.path);
    lines.push(`${state === 'new' ? 'wrote' : 'replaced'} ${e.path}`);
  }
  return { code: 0, written, lines };
}

/** Removes the files that still hold exactly what was written; anything edited since is left alone. */
export function remove(entries: Entry[]): Result {
  const lines: string[] = [];
  const written: string[] = [];
  for (const e of entries) {
    const state = stateOf(e);
    if (state === 'new') lines.push(`${e.path} is not there.`);
    else if (state === 'differs') lines.push(`${e.path} was changed since it was written, so it was left alone.`);
    else { rmSync(e.path); written.push(e.path); lines.push(`removed ${e.path}`); }
  }
  return { code: 0, written, lines };
}

export const STARTER_HELP = `onecrew starter [plan]                  list every file that would be written; writes nothing
onecrew starter apply                   write them; stops if a file exists and differs
onecrew starter remove                  remove the files that are still exactly as written
Options: --target project|desktop|startmenu|<folder> (repeatable; default: project)   --no-files (launchers only)   --overwrite <path>
The taskbar is not pinned: your operating system leaves that to you.`;

export function starterCommand(args: string[], root: string, env: Env = currentEnv()): Result {
  const sub = args[0] && !args[0].startsWith('-') ? args[0] : 'plan';
  const all = (flag: string): string[] => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]!] : []));
  if (!['plan', 'apply', 'remove'].includes(sub)) return { code: 2, written: [], lines: [STARTER_HELP] };
  const targets = (all('--target').length ? all('--target') : ['project']).map((t): Target => (t === 'project' || t === 'desktop' || t === 'startmenu' ? t : { folder: t }));
  const entries = plan(resolve(root), targets, env, !args.includes('--no-files'));
  if (sub === 'apply') return apply(entries, all('--overwrite'));
  if (sub === 'remove') return remove(entries);
  return { code: 0, written: [], lines: [...entries.map((e) => `${stateOf(e).padEnd(7)} ${e.kind.padEnd(8)} ${e.path}`), 'Nothing was written. Write them with: onecrew starter apply'] };
}
