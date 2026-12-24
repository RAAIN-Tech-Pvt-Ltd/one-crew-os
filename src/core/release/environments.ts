/**
 * The places a version goes through on its way to people, such as test, staging and production, kept as one thing: how it
 * is deployed there (`release.environments` in `.onecrew/standards.json`) and how it is tested there (`.onecrew/qa.json`).
 * Both files are in the repository, so a change is reviewed like code.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENVIRONMENT_NAME, environmentsOf, isLive, parseQaSettings, qaSettings, type QaSettings } from '../qa/settings.ts';
import { findSecrets } from '../standards/checks.ts';
import { writeJsonAtomic } from '../state.ts';
import { config, needsApproval, ReleaseError, type Environment } from './flow.ts';

export interface Place extends Environment {
  approval: boolean;
  /** Where each project answers there. */
  urls: Record<string, string>;
  /** The tag of the cases that may run there. */
  only?: string;
}
export interface PlaceChange { name: string; url?: string; project?: string; deploy?: string; smoke?: string; rollback?: string; tests?: string; only?: string; approval?: boolean; runs?: string }

const readable = (root: string): QaSettings => { try { return qaSettings(root); } catch { return { version: 1, concurrency: 1, projects: {} }; } };

/** Every environment, in the order a version reaches them: those a person's go is not needed for come first. */
export function places(root: string, workspace: string = root): Place[] {
  const own = config(root).environments, qa = readable(workspace);
  const all: Environment[] = [...own, ...environmentsOf(qa).filter((n) => !own.some((e) => e.name === n)).map((name) => ({ name }))];
  return all.map((e) => {
    const at = Object.entries(qa.projects).flatMap(([p, v]) => (v.environments[e.name] ? [[p, v.environments[e.name]!] as const] : []));
    const only = at.find(([, x]) => x.only)?.[1].only;
    return { ...e, approval: needsApproval(e), urls: Object.fromEntries(at.flatMap(([p, x]) => (x.url ? [[p, x.url]] : []))), ...(only ? { only } : {}) };
  }).sort((a, b) => Number(a.approval) - Number(b.approval));
}

const read = (file: string): Record<string, unknown> => {
  if (!existsSync(file)) return {};
  try { return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; } catch (e) { throw new ReleaseError(`${file} is not valid JSON: ${(e as Error).message}`); }
};
type Raw = Record<string, Record<string, unknown>>;

/** Adds an environment or changes the fields given; an empty value clears one. Both files are checked before either is written. */
export function savePlace(root: string, c: PlaceChange, workspace: string = root): Place {
  const name = c.name.trim();
  if (!ENVIRONMENT_NAME.test(name) || name === 'local') throw new ReleaseError('a name is lowercase letters, digits and hyphens, such as staging; local is this computer');
  for (const v of [c.deploy, c.smoke, c.rollback, c.url]) if (v && findSecrets(v).length) throw new ReleaseError('that looks like it holds a secret. Keep it in an environment variable and name the variable in the command');
  if (c.tests && !(/^[\w:./#-]+( [\w:./#-]+)*$/.test(c.tests) && !/(^| )-/.test(c.tests))) throw new ReleaseError('tests names cases, such as tag:smoke or all');
  const standardsFile = join(root, '.onecrew', 'standards.json'), standards = read(standardsFile);
  const release = { ...((standards.release as object | undefined) ?? {}) } as { environments?: Environment[] };
  const list = [...(release.environments ?? config(root).environments)], i = list.findIndex((e) => e.name === name);
  const next: Record<string, unknown> = { ...(i >= 0 ? list[i] : { name }) };
  for (const k of ['deploy', 'smoke', 'rollback', 'tests'] as const) if (c[k] !== undefined) { if (c[k]!.trim()) next[k] = c[k]!.trim(); else delete next[k]; }
  if (c.runs !== undefined) { if (c.runs !== 'here' && c.runs !== 'github') throw new ReleaseError('its commands run here or on github'); next.runs = c.runs; }
  if (c.approval !== undefined) next.approval = c.approval;
  // A name that says production keeps needing a person, whatever a form sends.
  if (isLive(name) && next.approval === false) throw new ReleaseError(`${name} always needs a person's go`);
  if (i >= 0) list[i] = next as unknown as Environment; else list.push(next as unknown as Environment);
  release.environments = list;

  const qaFile = join(workspace, '.onecrew', 'qa.json'), qa = read(qaFile);
  const reach = c.url !== undefined || c.only !== undefined;
  if (reach) {
    const projects = (qa.projects ?? {}) as Raw, names = Object.keys(projects), project = c.project?.trim() || (names.length > 1 ? '' : names[0] ?? 'web');
    if (!project) throw new ReleaseError(`say which project answers there: ${names.join(', ')}`);
    const p = { ...(projects[project] ?? {}) }, envs = { ...((p.environments as Raw | undefined) ?? {}) }, e: Record<string, unknown> = { ...(envs[name] ?? {}) };
    if (c.url !== undefined) { if (c.url.trim()) e.url = c.url.trim(); else delete e.url; }
    if (c.only !== undefined) { if (c.only.trim()) e.only = c.only.trim(); else delete e.only; }
    if (Object.keys(e).some((k) => k !== 'only')) envs[name] = e; else delete envs[name];
    p.environments = envs;
    qa.version = 1;
    qa.projects = { ...projects, [project]: p };
    try { parseQaSettings(qa); } catch (x) { throw new ReleaseError((x as Error).message.replace(/^refused: /, '')); }
  }
  const after = reach ? parseQaSettings(qa) : readable(workspace);
  if (next.tests && !environmentsOf(after).includes(name)) throw new ReleaseError(`give the address of ${name} too, or its tests have nowhere to go`);
  writeJsonAtomic(standardsFile, { ...standards, release });
  if (reach) writeJsonAtomic(qaFile, qa);
  return places(root, workspace).find((e) => e.name === name)!;
}

export function removePlace(root: string, name: string, workspace: string = root): void {
  if (!places(root, workspace).some((e) => e.name === name)) throw new ReleaseError(`there is no environment '${name}'`);
  const standardsFile = join(root, '.onecrew', 'standards.json'), standards = read(standardsFile), list = config(root).environments.filter((e) => e.name !== name);
  if (!list.length) throw new ReleaseError('a release needs at least one environment');
  writeJsonAtomic(standardsFile, { ...standards, release: { ...((standards.release as object | undefined) ?? {}), environments: list } });
  const qaFile = join(workspace, '.onecrew', 'qa.json'), qa = read(qaFile);
  if (!qa.projects) return;
  const projects = Object.fromEntries(Object.entries(qa.projects as Raw).map(([p, v]) => {
    const { [name]: _gone, ...environments } = (v.environments as Raw | undefined) ?? {};
    return [p, v.environments ? { ...v, environments } : v];
  }));
  writeJsonAtomic(qaFile, { ...qa, projects });
}
