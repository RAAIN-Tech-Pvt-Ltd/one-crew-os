/**
 * A test case: a file a team keeps in its repository, `qa/cases/<name>.yaml` (issue 394). Its steps and expectations are
 * plain words, as a person who tests by hand writes them; checks a machine can judge exactly may stand beside them.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readYaml, writeYaml, type Yaml } from './yaml.ts';

export const TARGETS = ['web', 'android', 'ios', 'api'] as const;
export type Target = (typeof TARGETS)[number];
/** What a machine judges exactly, written `<what>: <value>`. */
export const CHECKS = {
  url: 'the address ends with this, such as /login',
  title: 'the page has this title',
  text: 'the screen shows this text',
  'no-text': 'the screen does not show this text',
} as const;
export type CheckKind = keyof typeof CHECKS;
export interface Check { kind: CheckKind; value: string }

export interface Case {
  /** The file's name without its ending. */
  id: string;
  name: string;
  target: Target;
  /** The project it tests, when the workspace has more than one. */
  project?: string;
  /** A path of the project's address, or a screen of its app. */
  start: string;
  /** Services to start first. */
  needs: string[];
  /** Test data to load first, by its name in the project's settings. */
  data?: string;
  steps: string[];
  expect: string[];
  checks: Check[];
  tags: string[];
  /** Where the case came from: `issue 123`, `docs/login.md`, `route /login`. */
  source?: string;
  /** `vision` works from pictures of the screen, for one that is drawn, such as a canvas or a game. */
  driver?: 'vision';
}

export const casesDir = (root: string): string => join(root, 'qa', 'cases');
const FIELDS = ['name', 'target', 'project', 'start', 'needs', 'data', 'steps', 'expect', 'checks', 'tags', 'source', 'driver'] as const;
const LISTS: readonly string[] = ['needs', 'steps', 'expect', 'checks', 'tags'];
const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
export const idOf = (name: string): string => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');

/** What an editor needs to help with a case file: `onecrew qa schema`. */
export const CASE_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', title: 'OneCrew test case', type: 'object', additionalProperties: false, required: ['name', 'target', 'steps', 'expect'],
  properties: {
    name: { type: 'string', minLength: 1, description: 'What it shows when it passes' },
    target: { enum: TARGETS },
    project: { type: 'string', description: 'The project it tests, when there is more than one' },
    start: { type: 'string', description: 'A path of the project\'s address, or a screen' },
    needs: { type: 'array', items: { type: 'string' }, description: 'Services to start first' },
    data: { type: 'string', description: 'Test data to load first, by its name in .onecrew/qa.json' },
    steps: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
    expect: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
    checks: { type: 'array', description: Object.entries(CHECKS).map(([k, v]) => `${k}: ${v}`).join('; '), items: { anyOf: [{ type: 'string', pattern: `^(${Object.keys(CHECKS).join('|')}): .+` }, { type: 'object', additionalProperties: false, minProperties: 1, maxProperties: 1, properties: Object.fromEntries(Object.keys(CHECKS).map((k) => [k, { type: 'string' }])) }] } },
    tags: { type: 'array', items: { type: 'string' } },
    source: { type: 'string' },
    driver: { enum: ['vision'] },
  },
} as const;

/** A case from its text, or every problem with it. */
export function parseCase(id: string, text: string): { case: Case } | { errors: string[] } {
  let y: Yaml;
  try { y = readYaml(text); } catch (e) { return { errors: [(e as Error).message] }; }
  const errors: string[] = [];
  if (!ID.test(id)) errors.push(`the file name '${id}' must be lowercase letters, digits and dashes`);
  for (const k of Object.keys(y)) if (!(FIELDS as readonly string[]).includes(k)) errors.push(`unknown field '${k}' (known: ${FIELDS.join(', ')})`);
  for (const [k, v] of Object.entries(y)) if (LISTS.includes(k) !== Array.isArray(v) && !(Array.isArray(v) && !v.length)) errors.push(LISTS.includes(k) ? `'${k}' must be a list` : `'${k}' must be one value`);
  const one = (k: string): string | undefined => { const v = y[k]; return typeof v === 'string' && v.trim() ? v : undefined; };
  const list = (k: string): string[] => { const v = y[k]; return Array.isArray(v) ? v.filter((x) => x.trim()) : []; };
  if (!one('name')) errors.push("'name' says what the case shows");
  const target = one('target') as Target | undefined;
  if (!target || !TARGETS.includes(target)) errors.push(`'target' must be one of ${TARGETS.join(', ')}`);
  if (!list('steps').length) errors.push("'steps' has no steps, so there is nothing to do");
  if (!list('expect').length) errors.push("'expect' has no expectations, so nothing could fail");
  const checks: Check[] = [];
  for (const c of list('checks')) {
    const m = /^([a-z-]+):\s*(.+)$/.exec(c);
    if (m && Object.hasOwn(CHECKS, m[1]!)) checks.push({ kind: m[1] as CheckKind, value: m[2]!.replace(/^(['"])(.*)\1$/, '$2') });
    else errors.push(`'checks': cannot read '${c}'; write ${Object.keys(CHECKS).map((k) => `${k}: ...`).join(', ')}`);
  }
  if (target === 'web' && y.start !== undefined && !/^\/(?!\/)/.test(one('start') ?? '')) errors.push("'start' must be a path of the project's address, such as /login");
  if ((target === 'android' || target === 'ios') && y.start !== undefined && !/^[a-z][\w+.-]*:\S+$/i.test(one('start') ?? '')) errors.push("'start' must be a link of the app, such as shop://cart; without it the app opens at its first screen");
  if (y.driver !== undefined && one('driver') !== 'vision') errors.push("'driver' can only be vision");
  if (errors.length) return { errors };
  return { case: {
    id, name: one('name')!, target: target!, start: one('start') ?? '/', needs: list('needs'), steps: list('steps'), expect: list('expect'), checks, tags: list('tags'),
    ...(one('project') ? { project: one('project')! } : {}), ...(one('data') ? { data: one('data')! } : {}), ...(one('source') ? { source: one('source')! } : {}), ...(y.driver ? { driver: 'vision' as const } : {}),
  } };
}

export function caseText(c: Case): string {
  return writeYaml({
    name: c.name, target: c.target, ...(c.project ? { project: c.project } : {}), ...(c.start === '/' && c.target !== 'web' ? {} : { start: c.start }), ...(c.needs.length ? { needs: c.needs } : {}), ...(c.data ? { data: c.data } : {}), ...(c.driver ? { driver: c.driver } : {}),
    steps: c.steps, expect: c.expect, ...(c.checks.length ? { checks: c.checks.map((x) => `${x.kind}: ${x.value}`) } : {}), ...(c.tags.length ? { tags: c.tags } : {}), ...(c.source ? { source: c.source } : {}),
  });
}

/** Every case of the repository, and the files that are not one, with why. */
export function readCases(root: string): { cases: Case[]; wrong: { file: string; errors: string[] }[] } {
  const dir = casesDir(root), cases: Case[] = [], wrong: { file: string; errors: string[] }[] = [];
  for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => /\.ya?ml$/.test(x)).sort() : []) {
    const r = parseCase(f.replace(/\.ya?ml$/, ''), readFileSync(join(dir, f), 'utf8'));
    if ('case' in r) cases.push(r.case); else wrong.push({ file: `qa/cases/${f}`, errors: r.errors });
  }
  return { cases, wrong };
}

/** Saves a new case. A file that is there is never written over. */
export function saveCase(root: string, c: Case): string {
  const text = caseText(c), back = parseCase(c.id, text);
  if ('errors' in back) throw new Error(`${c.id}: ${back.errors.join('; ')}`);
  mkdirSync(casesDir(root), { recursive: true });
  const file = join(casesDir(root), `${c.id}.yaml`);
  try { writeFileSync(file, text, { flag: 'wx' }); } catch (e) { throw (e as NodeJS.ErrnoException).code === 'EEXIST' ? new Error(`qa/cases/${c.id}.yaml is there already; rename the new case or change that file`) : e; }
  return `qa/cases/${c.id}.yaml`;
}

/** The cases a person means: an id, `tag:<tag>`, `issue:<n>`, `module:<path>`, or `all`. */
export function pick(cases: readonly Case[], what: string): Case[] {
  const [kind, v = ''] = what.includes(':') ? [what.slice(0, what.indexOf(':')), what.slice(what.indexOf(':') + 1)] : ['id', what];
  const got = cases.filter((c) => what === 'all' || (kind === 'id' ? c.id === v : kind === 'tag' ? c.tags.includes(v) : kind === 'issue' ? c.source === `issue ${v}` : kind === 'module' ? c.source === `module ${v}` : kind === 'draft' ? c.source === what : false));
  if (!got.length) throw new Error(`no case is '${what}'; onecrew qa cases lists them`);
  return got;
}
