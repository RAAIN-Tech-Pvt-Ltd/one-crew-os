/**
 * `governance list|show|validate|test|add|fix`: the rules of a repository and of a project below it, as written in
 * their `.onecrew/standards.json` files (the rule documents beside them are read by `rule-documents.ts`). A project's file adds rules and never removes or loosens one; every change
 * is shown as a dry run first and written only with `--apply`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { globToRegExp } from './checks.ts';
import { DEFAULT_PROTECTED, OPTIONS_FILE } from './options.ts';
import { companyLayer, projectLayers, SYNCED_SETTINGS } from './layers.ts';
import { syncedProblems } from './company-rules.ts';
import { ruleDocumentProblems } from './rule-documents.ts';
import { writeJsonAtomic } from '../state.ts';

type Json = Record<string, unknown>;

export interface Rule {
  /** `kind:value`, with the scope in front for a project's rule. */
  id: string;
  kind: 'protect' | 'commit-line' | 'term' | 'no-signatures' | 'provider';
  value: string;
  /** The folder whose file carries it; empty for the repository. */
  scope: string;
  file: string;
  /** For a company rule written by `governance sync`: the scopes it came from. */
  company?: string[];
  why?: string;
  instead?: string;
}

export interface Problem { file: string; line: number; rule: string; message: string; fixable: boolean }

const PROJECT_KEYS = new Set(['version', 'project', 'style', 'protectedPaths', 'forbiddenCommitLines', 'boundaryTerms', 'forbidAgentSignatures', 'steps']);
const KINDS = { protect: 'protectedPaths', 'commit-line': 'forbiddenCommitLines', term: 'boundaryTerms' } as const;
const FALSEY = new Set(['false', 'off', 'no', 'none', '0']);

const fileOf = (root: string, scope: string): string => join(root, scope, OPTIONS_FILE);
const norm = (root: string, scope: string): string => {
  const rel = relative(resolve(root), resolve(root, scope || '.')).split(sep).join('/');
  if (rel.startsWith('..')) throw new Error(`${scope} is outside the repository`);
  return rel === '.' ? '' : rel;
};

function read(root: string, scope: string): { file: string; text: string; json: Json } | { file: string; error: Problem } | null {
  const file = fileOf(root, scope);
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  try { return { file, text, json: JSON.parse(text) as Json }; } catch (e) {
    const at = /position (\d+)/.exec((e as Error).message);
    const line = at ? text.slice(0, Number(at[1])).split('\n').length : 1;
    return { file, error: { file, line, rule: 'json', message: `not valid JSON: ${(e as Error).message}`, fixable: false } };
  }
}

const lineOf = (text: string, needle: string): number => {
  const i = text.indexOf(needle);
  return i < 0 ? 1 : text.slice(0, i).split('\n').length;
};

/** Every rule that applies to files in `scope`: the repository's, then each enclosing project's. */
export function rules(root: string, scope = ''): Rule[] {
  const s = norm(root, scope);
  const out: Rule[] = [];
  const take = (dir: string, json: Json, file: string): void => {
    const pre = dir ? `${dir}/` : '';
    for (const p of Array.isArray(json.protectedPaths) ? json.protectedPaths as Json[] : []) {
      if (typeof p?.glob === 'string') out.push({ id: `${pre}protect:${p.glob}`, kind: 'protect', value: `${pre}${p.glob}`, scope: dir, file, why: String(p.why ?? ''), instead: String(p.instead ?? '') });
    }
    for (const [kind, key] of [['commit-line', 'forbiddenCommitLines'], ['term', 'boundaryTerms']] as const) {
      for (const v of Array.isArray(json[key]) ? json[key] as unknown[] : []) if (typeof v === 'string' && v) out.push({ id: `${pre}${kind}:${v}`, kind, value: v, scope: dir, file });
    }
    for (const p of Array.isArray(json.forbiddenProviders) ? json.forbiddenProviders as unknown[] : []) if (typeof p === 'string' && p) out.push({ id: `${pre}provider:${p}`, kind: 'provider', value: p, scope: dir, file, why: 'no work of this repository runs on it' });
    if (json.forbidAgentSignatures === true) out.push({ id: `${pre}no-signatures`, kind: 'no-signatures', value: 'true', scope: dir, file });
  };
  const top = read(root, '');
  if (top && 'json' in top) {
    take('', top.json, top.file);
    // Defaults the repository file may not list but always protects.
    if (!Array.isArray(top.json.protectedPaths)) for (const p of DEFAULT_PROTECTED) out.push({ id: `protect:${p.glob}`, kind: 'protect', value: p.glob, scope: '', file: top.file, why: p.why, instead: p.instead });
  }
  const company = companyLayer(root) as (Json & { scopes?: string[] }) | null;
  if (company) {
    const before = out.length;
    take('', company, join(root, SYNCED_SETTINGS));
    for (const r of out.slice(before)) { r.id = `company:${r.id}`; r.company = company.scopes ?? ['company']; }
  }
  for (const l of projectLayers(root)) if (s === l.dir || s.startsWith(`${l.dir}/`)) take(l.dir, l.raw as Json, fileOf(root, l.dir));
  return out;
}

export function list(root: string, scope = ''): Rule[] { return rules(root, scope); }

export function show(root: string, id: string, scope = ''): Rule | undefined {
  return rules(root, scope).find((r) => r.id === id);
}

/** Which rules protect this path. A path is relative to the repository. */
export function test(root: string, path: string): Rule[] {
  const rel = path.split(sep).join('/').replace(/^\.\//, '');
  const dir = rel.includes('/') ? dirname(rel) : '';
  return rules(root, dir).filter((r) => r.kind === 'protect' && globToRegExp(r.value).test(rel));
}

/** Everything wrong in the settings files and the rule documents, each with the file, line and rule. */
export function validate(root: string): Problem[] {
  const out: Problem[] = [];
  const topRead = read(root, '');
  const topSigs = !!(topRead && 'json' in topRead && topRead.json.forbidAgentSignatures === true);
  const files: [string, string][] = [['', fileOf(root, '')], ...projectLayers(root).map((l): [string, string] => [l.dir, fileOf(root, l.dir)])];
  for (const [scope] of files) {
    const r = read(root, scope);
    if (!r) continue;
    if ('error' in r) { out.push(r.error); continue; }
    const { file, text, json } = r;
    const add = (needle: string, rule: string, message: string, fixable: boolean) => out.push({ file, line: lineOf(text, needle), rule, message, fixable });
    if (scope) for (const k of Object.keys(json)) if (!PROJECT_KEYS.has(k)) add(`"${k}"`, 'layer-key', `'${k}' is ignored in a project's file: it belongs to the repository's`, true);
    if (scope && topSigs && json.forbidAgentSignatures === false) add('"forbidAgentSignatures"', 'no-loosen', 'a project cannot turn off a rule the repository turns on', true);
    for (const key of ['forbiddenCommitLines', 'boundaryTerms'] as const) {
      const list = json[key];
      if (list === undefined) continue;
      if (!Array.isArray(list) || list.some((v) => typeof v !== 'string')) { add(`"${key}"`, key, 'must be a list of text', false); continue; }
      const seen = new Set<string>();
      for (const v of list as string[]) {
        if (!v.trim()) add(`"${key}"`, key, 'has an empty entry, which would match everything', true);
        else if (seen.has(v)) add(JSON.stringify(v), key, `'${v}' is listed twice`, true);
        seen.add(v);
      }
    }
    if (json.protectedPaths !== undefined) {
      if (!Array.isArray(json.protectedPaths)) add('"protectedPaths"', 'protectedPaths', 'must be a list', false);
      else for (const p of json.protectedPaths as Json[]) {
        const bad = ['glob', 'why', 'instead'].filter((f) => typeof p?.[f] !== 'string' || !(p[f] as string).trim());
        if (bad.length) add(typeof p?.glob === 'string' ? JSON.stringify(p.glob) : '"protectedPaths"', 'protectedPaths', `an entry needs ${bad.join(', ')}`, false);
      }
    }
  }
  return out.concat(ruleDocumentProblems(root), syncedProblems(root));
}

export interface Change { file: string; before: string; after: string; summary: string[] }

const render = (json: Json): string => `${JSON.stringify(json, null, 2)}\n`;

/** The change `add` would make; null when the rule is already there. Throws for anything that would loosen. */
export function planAdd(root: string, kind: string, value: string[], scope: string): Change | null {
  const s = norm(root, scope);
  if (kind === 'no-signatures') {
    if (value[0] && FALSEY.has(value[0].toLowerCase())) throw new Error('refused: a rule is never switched off here; a project can only add rules');
  } else if (!(kind in KINDS)) throw new Error(`unknown rule kind '${kind}'; use protect, commit-line, term or no-signatures`);
  if (kind !== 'no-signatures' && !value[0]?.trim()) throw new Error(`${kind} needs a value`);
  const r = read(root, s);
  if (r && 'error' in r) throw new Error(`${r.error.file}:${r.error.line} ${r.error.message}; fix it first`);
  const before = r ? r.text : '';
  const json: Json = r ? structuredClone(r.json) : { version: 1 };
  let summary: string;
  if (kind === 'no-signatures') {
    if (json.forbidAgentSignatures === true) return null;
    json.forbidAgentSignatures = true;
    summary = 'forbid agent signatures';
  } else if (kind === 'protect') {
    const [glob, why, instead] = [value[0]!, value[1] ?? '', value[2] ?? ''];
    if (!why || !instead) throw new Error('protect needs the glob, why it is protected, and what to do instead: governance add protect <glob> "<why>" "<instead>"');
    const list = (json.protectedPaths as Json[] | undefined) ?? [];
    if (list.some((p) => p.glob === glob)) return null;
    json.protectedPaths = [...list, { glob, why, instead }];
    summary = `protect ${s ? `${s}/` : ''}${glob}`;
  } else {
    const key = KINDS[kind as 'commit-line' | 'term'];
    const list = (json[key] as string[] | undefined) ?? [];
    if (list.includes(value[0]!)) return null;
    json[key] = [...list, value[0]!];
    summary = `${kind} '${value[0]}'`;
  }
  return { file: fileOf(root, s), before, after: render(json), summary: [summary] };
}

/** The change `fix` would make to a settings file: duplicates and empties dropped, ignored and loosening keys removed. */
export function planFix(root: string): Change[] {
  const topRead = read(root, '');
  const topSigs = !!(topRead && 'json' in topRead && topRead.json.forbidAgentSignatures === true);
  const out: Change[] = [];
  for (const scope of ['', ...projectLayers(root).map((l) => l.dir)]) {
    const r = read(root, scope);
    if (!r || 'error' in r) continue;
    const json: Json = structuredClone(r.json);
    const summary: string[] = [];
    if (scope) for (const k of Object.keys(json)) if (!PROJECT_KEYS.has(k)) { delete json[k]; summary.push(`remove '${k}'`); }
    if (scope && topSigs && json.forbidAgentSignatures === false) { delete json.forbidAgentSignatures; summary.push('remove forbidAgentSignatures: false'); }
    for (const key of ['forbiddenCommitLines', 'boundaryTerms'] as const) {
      const list = json[key];
      if (!Array.isArray(list) || list.some((v) => typeof v !== 'string')) continue;
      const clean = [...new Set((list as string[]).filter((v) => v.trim()))];
      if (clean.length !== list.length) { json[key] = clean; summary.push(`${key}: ${list.length - clean.length} empty or repeated entr${list.length - clean.length === 1 ? 'y' : 'ies'} dropped`); }
    }
    if (summary.length) out.push({ file: r.file, before: r.text, after: render(json), summary });
  }
  return out;
}

/** The lines that differ, as `-` and `+`; enough to read a settings change before it is written. */
export function diff(c: Change): string[] {
  const a = c.before.split('\n');
  const b = c.after.split('\n');
  const ina = new Set(a);
  const inb = new Set(b);
  return [`--- ${c.file.split(sep).join('/')}`, ...a.filter((l) => !inb.has(l)).map((l) => `- ${l}`), ...b.filter((l) => !ina.has(l)).map((l) => `+ ${l}`)];
}

export function apply(c: Change): void { writeJsonAtomic(c.file, JSON.parse(c.after)); }
