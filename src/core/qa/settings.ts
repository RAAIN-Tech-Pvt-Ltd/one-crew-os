/**
 * How each project is reached for its tests, `.onecrew/qa.json` in the repository, so a change to what a test may touch is
 * reviewed like code. A file with a wrong entry is refused whole: a typo never widens it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NO_FLOW, parseFlow, type Flow } from './flow.ts';

export interface QaProject {
  /** Where the running app answers, such as http://localhost:3000. */
  url?: string;
  /** Other origins its pages may load. An address that is not on this computer is reached only when it is named here. */
  allowedOrigins: string[];
  /** A path that says the app is well, such as /healthz. Without one, any answer below 500 counts. */
  health?: string;
  timeoutSec: number;
  /** Test accounts: each field names the environment variable that holds it. */
  accounts: Record<string, Record<string, string>>;
  /** Commands that load test data, by name. */
  data: Record<string, string>;
  /** Text of fields whose content is hidden in every picture, by CSS selector. */
  mask: string[];
  android?: { app: string; apk?: string; build?: string };
  ios?: { app: string; path?: string; build?: string };
  /** How a pull request's version is reached: its own copy started here, or the preview it was deployed to. */
  pulls?: { install?: string; start?: string; preview?: string };
  environments: Record<string, QaEnvironment>;
  /** The environment the run goes to, when it is not this computer. */
  on?: string;
  only?: string;
}
/** Another place the same project runs, such as staging. Its cases go to this address and to nothing on this computer. */
export interface QaEnvironment extends Partial<Pick<QaProject, 'health' | 'accounts' | 'data' | 'android' | 'ios'>> {
  url?: string;
  allowedOrigins: string[];
  /** The tag of the cases that may run there. Needed where real users are, so no case that changes their data runs by mistake. */
  only?: string;
}
export interface QaSettings { version: 1; /** How many cases run at once on this computer. */ concurrency: number; projects: Record<string, QaProject>; /** What follows a test of a pull request. */ flow?: Flow }

export const DEFAULT_CONCURRENCY = 2;
const ENV_NAME = /^[A-Z][A-Z0-9_]{1,80}$/;
const LOCAL = /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|\[::1\]|10\.0\.2\.2)$/;
export const isLocal = (origin: string): boolean => LOCAL.test(new URL(origin).hostname);
/** `https://example.com:8443` from any address of it; anything that is not http or https is refused. */
export function originOf(url: string): string {
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) throw new Error(`'${url}' is not an http or https address`);
  return new URL(url).origin;
}
const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const FIELDS = ['url', 'allowedOrigins', 'health', 'timeoutSec', 'accounts', 'data', 'mask', 'android', 'ios', 'pulls', 'environments'];
const ENV_FIELDS = ['url', 'allowedOrigins', 'health', 'accounts', 'data', 'android', 'ios', 'only'];
export const ENVIRONMENT_NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;
/** A place where real people are. */
export const isLive = (name: string): boolean => /^(prod|production|live)$/i.test(name);

export function qaSettings(root: string): QaSettings {
  const file = join(root, '.onecrew', 'qa.json');
  if (!existsSync(file)) return { version: 1, concurrency: DEFAULT_CONCURRENCY, projects: {} };
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; } catch (e) { throw new Error(`refused: .onecrew/qa.json is not valid JSON: ${(e as Error).message}`); }
  return parseQaSettings(raw);
}

export function parseQaSettings(raw: Record<string, unknown>): QaSettings {
  const wrong: string[] = [], projects: Record<string, QaProject> = {};
  for (const k of Object.keys(raw)) if (!['version', 'concurrency', 'projects', 'flow'].includes(k)) wrong.push(`unknown field '${k}'`);
  if (raw.version !== 1) wrong.push('version must be 1');
  if (raw.concurrency !== undefined && !(Number.isInteger(raw.concurrency) && (raw.concurrency as number) >= 1 && (raw.concurrency as number) <= 16)) wrong.push('concurrency is a whole number from 1 to 16');
  if (raw.projects !== undefined && !isMap(raw.projects)) wrong.push('projects names each project');
  // A project and each of its environments are reached the same way, so their fields are checked the same way.
  const reach = (at: string, v: Record<string, unknown>, known: string[], named: boolean): { url?: string; origins: string[] } => {
    for (const k of Object.keys(v)) if (!known.includes(k)) wrong.push(`${at}.${k} is not known (known: ${known.join(', ')})`);
    const origins: string[] = [];
    if (v.allowedOrigins !== undefined && !Array.isArray(v.allowedOrigins)) wrong.push(`${at}.allowedOrigins is a list`);
    for (const o of Array.isArray(v.allowedOrigins) ? v.allowedOrigins : []) { try { if (originOf(String(o)) !== String(o).replace(/\/$/, '')) throw new Error(`'${String(o)}' must be an origin alone, such as https://login.example.com`); origins.push(originOf(String(o))); } catch (e) { wrong.push(`${at}.allowedOrigins: ${(e as Error).message}`); } }
    if (v.url !== undefined) {
      try { const o = originOf(String(v.url)); if (!named && !isLocal(o) && !origins.includes(o)) wrong.push(`${at}.url is not on this computer; name ${o} under allowedOrigins too, so that nobody tests a live address by mistake`); } catch (e) { wrong.push(`${at}.url: ${(e as Error).message}`); }
    }
    if (v.health !== undefined && !/^\/(?!\/)\S*$/.test(String(v.health))) wrong.push(`${at}.health is a path, such as /healthz`);
    if (v.timeoutSec !== undefined && !(typeof v.timeoutSec === 'number' && v.timeoutSec > 0 && v.timeoutSec <= 3600)) wrong.push(`${at}.timeoutSec is a number of seconds up to 3600`);
    for (const [who, f] of Object.entries(isMap(v.accounts) ? v.accounts : {})) for (const [field, env] of Object.entries(isMap(f) ? f : { '': '' })) if (!/^\w[\w-]*$/.test(who) || !/^\w+$/.test(field) || typeof env !== 'string' || !ENV_NAME.test(env)) wrong.push(`${at}.accounts.${who}.${field} is the name of an environment variable, never the value itself`);
    for (const [k, c] of Object.entries(isMap(v.data) ? v.data : {})) if (typeof c !== 'string' || !c.trim()) wrong.push(`${at}.data.${k} is the command that loads it`);
    for (const k of ['accounts', 'data']) if (v[k] !== undefined && !isMap(v[k])) wrong.push(`${at}.${k} names each entry`);
    if (v.mask !== undefined && !(Array.isArray(v.mask) && v.mask.every((x) => typeof x === 'string' && x.trim()))) wrong.push(`${at}.mask is a list of CSS selectors`);
    for (const [k, file] of [['android', 'apk'], ['ios', 'path']] as const) {
      const m = v[k];
      if (m === undefined) continue;
      if (!isMap(m) || typeof m.app !== 'string' || !/^[\w.-]+$/.test(m.app)) wrong.push(`${at}.${k}.app is the app's id, such as com.example.shop`);
      for (const x of Object.keys(isMap(m) ? m : {})) if (!['app', file, 'build'].includes(x) || typeof (m as Record<string, unknown>)[x] !== 'string') wrong.push(`${at}.${k}.${x} is not known (known: app, ${file}, build)`);
    }
    return { ...(v.url !== undefined ? { url: String(v.url) } : {}), origins };
  };
  for (const [name, v] of Object.entries(isMap(raw.projects) ? raw.projects : {})) {
    const at = `projects.${name}`;
    if (!isMap(v)) { wrong.push(`${at} must hold its fields`); continue; }
    if (v.pulls !== undefined) {
      const how = isMap(v.pulls) ? v.pulls : {};
      if (!isMap(v.pulls) || Object.entries(how).some(([k, x]) => !['install', 'start', 'preview'].includes(k) || typeof x !== 'string' || !x.trim())) wrong.push(`${at}.pulls names how a pull request is reached: "start" and "install" are commands, "preview" is an address`);
      // `*` stands for a part of a host name, never for all of it.
      else if (typeof how.preview === 'string' && !/^https:\/\/[\w{}*-]+(\.[\w{}*-]+)*\.[a-z][a-z0-9-]*\.[a-z]{2,}(:\d+)?(\/[\w{}./-]*)?$/i.test(how.preview)) wrong.push(`${at}.pulls.preview is an https address such as https://shop-*.vercel.app or https://pr-{pr}.example.com`);
    }
    const { url, origins } = reach(at, v, FIELDS, false), environments: Record<string, QaEnvironment> = {};
    if (v.environments !== undefined && !isMap(v.environments)) wrong.push(`${at}.environments names each one`);
    for (const [env, e] of Object.entries(isMap(v.environments) ? v.environments : {})) {
      const where = `${at}.environments.${env}`;
      if (!ENVIRONMENT_NAME.test(env) || env === 'local') wrong.push(`${where}: a name is lowercase letters, digits and hyphens, and not local`);
      if (!isMap(e)) { wrong.push(`${where} must hold its fields`); continue; }
      const r = reach(where, e, ENV_FIELDS, true);
      if (!r.url && !e.android && !e.ios) wrong.push(`${where}.url is needed: the address the app has there`);
      if (e.only !== undefined && !(typeof e.only === 'string' && /^[\w-]+$/.test(e.only))) wrong.push(`${where}.only is the tag of the cases that may run there`);
      if (isLive(env) && !e.only) wrong.push(`${where}.only is needed: the tag of the cases that are safe where real people are, such as smoke`);
      environments[env] = { ...(r.url ? { url: r.url } : {}), allowedOrigins: r.origins, ...(e.health !== undefined ? { health: String(e.health) } : {}), ...(typeof e.only === 'string' ? { only: e.only } : {}),
        ...(isMap(e.accounts) ? { accounts: e.accounts as QaProject['accounts'] } : {}), ...(isMap(e.data) ? { data: e.data as QaProject['data'] } : {}), ...(e.android ? { android: e.android as QaProject['android'] & object } : {}), ...(e.ios ? { ios: e.ios as QaProject['ios'] & object } : {}) };
    }
    projects[name] = {
      ...(url ? { url } : {}), allowedOrigins: origins, environments, ...(v.health !== undefined ? { health: String(v.health) } : {}), timeoutSec: typeof v.timeoutSec === 'number' ? v.timeoutSec : 120,
      accounts: (v.accounts ?? {}) as QaProject['accounts'], data: (v.data ?? {}) as QaProject['data'], mask: (v.mask ?? []) as string[],
      ...(isMap(v.pulls) ? { pulls: v.pulls as QaProject['pulls'] & object } : {}), ...(v.android ? { android: v.android as QaProject['android'] & object } : {}), ...(v.ios ? { ios: v.ios as QaProject['ios'] & object } : {}),
    };
  }
  const { flow, wrong: bad } = parseFlow(raw.flow);
  wrong.push(...bad);
  if (wrong.length) throw new Error(`refused: .onecrew/qa.json: ${wrong.join('; ')}`);
  return { version: 1, concurrency: (raw.concurrency as number | undefined) ?? DEFAULT_CONCURRENCY, projects, ...(raw.flow !== undefined ? { flow } : {}) };
}
export const flowOf = (s: QaSettings): Flow => s.flow ?? NO_FLOW;

/** Every environment a project names, once each. */
export const environmentsOf = (s: QaSettings): string[] => [...new Set(Object.values(s.projects).flatMap((p) => Object.keys(p.environments)))];

/**
 * The same settings for a run on an environment. Test accounts carry over unless it has its own. Nothing else does: the
 * commands that load test data, the phone builds and the other addresses belong to this computer.
 */
export function inEnvironment(s: QaSettings, env: string): QaSettings {
  if (!environmentsOf(s).includes(env)) throw new Error(`no project has the environment '${env}'${environmentsOf(s).length ? ` (${environmentsOf(s).join(', ')} are there)` : ''}; add it with: onecrew release env set ${env} --url https://<its address>`);
  const projects = Object.fromEntries(Object.entries(s.projects).flatMap(([name, p]) => {
    const e = p.environments[env];
    if (!e) return [];
    const { url: _u, health: _h, android: _a, ios: _i, ...rest } = p;
    return [[name, { ...rest, on: env, data: {}, ...e, allowedOrigins: e.allowedOrigins, accounts: e.accounts ?? p.accounts } satisfies QaProject]];
  }));
  return { ...s, projects };
}

/** The project a case tests: the one it names, or the only one there is. */
export function projectOf(s: QaSettings, wanted: string | undefined): { name: string; project: QaProject } {
  const names = Object.keys(s.projects), name = wanted ?? (names.length === 1 ? names[0]! : undefined);
  if (!name) throw new Error(names.length ? `say which project it tests with project: (${names.join(', ')})` : 'no project says where its app answers. Say it: onecrew qa app --url http://localhost:3000');
  const project = s.projects[name];
  if (!project) throw new Error(`the project '${name}' is not in .onecrew/qa.json${names.length ? ` (${names.join(', ')} are)` : ''}. Say where its app answers: onecrew qa app ${name} --url <address>`);
  return { name, project };
}
