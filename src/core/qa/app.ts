/** Says where a project's app answers for its tests, and how a pull request's own copy of it is started, without editing a file. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { discoverProjects } from '../workspace.ts';
import { isLocal, originOf, parseQaSettings, qaSettings } from './settings.ts';

export interface AppAddress { project?: string; url?: string; install?: string; start?: string; preview?: string }

/** The project a person means: the one they named, the only one described, or the only one in the workspace. */
export function appName(root: string, wanted?: string): string {
  if (wanted) return wanted;
  for (const names of [Object.keys(qaSettings(root).projects), discoverProjects(root, {}).map((p) => p.name)]) {
    if (names.length === 1) return names[0]!;
    if (names.length) throw new Error(`say which project it is: ${names.join(', ')}`);
  }
  return 'app';
}

/** Writes it into `.onecrew/qa.json` and leaves the rest of the file as it is; the file is checked whole before it is written. */
export function saveApp(root: string, a: AppAddress): string {
  const name = appName(root, a.project), file = join(root, '.onecrew', 'qa.json');
  if (!/^[\w.-]{1,80}$/.test(name)) throw new Error(`'${name}' is not a project's name`);
  const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as { projects?: Record<string, Record<string, unknown>> } : {};
  const had = raw.projects?.[name] ?? {}, pulls = { ...(had.pulls as object | undefined), ...Object.fromEntries((['install', 'start', 'preview'] as const).flatMap((k) => (a[k] ? [[k, a[k]]] : []))) };
  const url = a.url || had.url;
  if (typeof url !== 'string') throw new Error('say the address the app answers at, such as http://localhost:3000');
  const origin = originOf(url), known = Array.isArray(had.allowedOrigins) ? had.allowedOrigins as string[] : [];
  // An address that is not on this computer is one the tests may reach only because a person wrote it here.
  const allowed = isLocal(origin) || known.includes(origin) ? known : [...known, origin];
  const next = { version: 1, ...raw, projects: { ...raw.projects, [name]: { ...had, url, ...(allowed.length ? { allowedOrigins: allowed } : {}), ...(Object.keys(pulls).length ? { pulls } : {}) } } };
  parseQaSettings(next);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return `Tests of ${name} open ${url}. Saved in .onecrew/qa.json: commit it to share it.`;
}
