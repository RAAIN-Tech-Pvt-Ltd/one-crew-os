/**
 * Settings in a monorepo. The repository's own `.onecrew/standards.json` is the root, wherever you run from. A folder
 * below it may carry its own file for what its project does differently:
 *
 *   rules add up      protected paths, forbidden commit lines, boundary terms and "no agent signatures" from a project
 *                     apply to its files on top of the repository's; a project can never remove one
 *   steps add up      a project's own format, lint, type and test commands run in its folder when its files change
 *   preferences       the closest one wins (response style)
 *
 * Everything else (hooks, work map, schedule) belongs to the repository.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { git } from './git.ts';
import { OPTIONS_FILE } from './files.ts';
import type { StandardsOptions, Step } from './options.ts';

export interface Layer {
  /** The project's folder, relative to the root, with forward slashes. */
  dir: string;
  raw: Partial<StandardsOptions>;
}

export function readSettings(folder: string): Partial<StandardsOptions> | null {
  const file = join(folder, OPTIONS_FILE);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Partial<StandardsOptions>;
  } catch (e) {
    // Rules that silently stop applying are worse than a failing command.
    throw new Error(`${relative(process.cwd(), file) || file} is not valid JSON, so its rules cannot apply: ${(e as Error).message}`);
  }
}

/** The settings files below the root, outermost first. */
export function projectLayers(root: string): Layer[] {
  const found = git(root, ['-c', 'core.quotepath=false', 'ls-files', '-co', '--exclude-standard', '--', ':(glob)**/.onecrew/standards.json']);
  return [...new Set(found.split(/\r?\n/).filter(Boolean))]
    .map((f) => f.slice(0, -'/.onecrew/standards.json'.length))
    .filter((dir) => dir && !dir.startsWith('.onecrew') && !/(^|\/)node_modules(\/|$)/.test(dir))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
    .flatMap((dir) => {
      const raw = readSettings(join(root, dir));
      return raw ? [{ dir, raw }] : [];
    });
}

/** The company's rules for this repository, written by `governance sync` (ADR 0015); they apply everywhere in it. */
export const SYNCED_SETTINGS = join('.onecrew', 'company-rules.json');

export function companyLayer(root: string): (Partial<StandardsOptions> & { forbiddenProviders?: string[] }) | null {
  const file = join(root, SYNCED_SETTINGS);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Partial<StandardsOptions> & { forbiddenProviders?: string[] };
  } catch (e) {
    throw new Error(`${SYNCED_SETTINGS.split(sep).join('/')} is not valid JSON, so the company's rules cannot apply: ${(e as Error).message}`);
  }
}

const union = <T>(a: T[] | undefined, b: T[] | undefined): T[] => [...new Set([...(a ?? []), ...(b ?? [])])];

const merged = new WeakSet<StandardsOptions>();

/** The repository's settings with every project's additions, for checking and for hooks. Never saved back. */
export function withLayers(root: string, o: StandardsOptions): StandardsOptions {
  if (merged.has(o)) return o;
  const out: StandardsOptions = {
    ...o,
    protectedPaths: [...o.protectedPaths],
    steps: { fast: [...o.steps.fast], full: [...o.steps.full], pr: [...o.steps.pr] },
  };
  const company = companyLayer(root);
  if (company) {
    out.protectedPaths.push(...(company.protectedPaths ?? []));
    out.forbiddenCommitLines = union(out.forbiddenCommitLines, company.forbiddenCommitLines);
    out.boundaryTerms = union(out.boundaryTerms, company.boundaryTerms);
    out.forbidAgentSignatures ||= company.forbidAgentSignatures === true;
  }
  for (const { dir, raw } of projectLayers(root)) {
    const under = (glob: string): string => `${dir}/${glob}`;
    out.protectedPaths.push(...(raw.protectedPaths ?? []).map((p) => ({ ...p, glob: under(p.glob) })));
    out.forbiddenCommitLines = union(out.forbiddenCommitLines, raw.forbiddenCommitLines);
    out.boundaryTerms = union(out.boundaryTerms, raw.boundaryTerms);
    out.forbidAgentSignatures ||= raw.forbidAgentSignatures === true;
    for (const tier of ['fast', 'full', 'pr'] as const) {
      out.steps[tier].push(...(raw.steps?.[tier] ?? []).map((s): Step => ({ id: `${dir}:${s.id}`, command: s.command, dir, when: (s.when?.length ? s.when : ['**']).map(under) })));
    }
  }
  merged.add(out);
  return out;
}

/** The folders from `from` up to the root, closest first. */
export function foldersUp(from: string, root: string): string[] {
  const top = resolve(root);
  const out: string[] = [];
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    out.push(dir);
    const rel = relative(top, dir);
    if (!rel || rel.startsWith('..') || dirname(dir) === dir) break;
  }
  return out;
}

/** What applies in one folder, and where each part comes from. */
export function describeLayers(root: string, from: string): string[] {
  const here = relative(resolve(root), resolve(from)).split(sep).join('/');
  const base = readSettings(root);
  if (!base) return ['The standards kit is not installed here. Install it with: onecrew standards install'];
  const lines = [`Repository settings: ${OPTIONS_FILE.split(sep).join('/')}  (${base.protectedPaths?.length ?? 0} protected path rule(s))`];
  const company = companyLayer(root) as { scopes?: string[] } | null;
  if (company) lines.push(`Company rules: ${SYNCED_SETTINGS.split(sep).join('/')}  (from ${(company.scopes ?? ['company']).join(', ')}; written by governance sync)`);
  const layers = projectLayers(root);
  if (!layers.length) lines.push('No project has its own settings. Add .onecrew/standards.json in a project folder to give it more rules, its own steps or a response style.');
  for (const { dir, raw } of layers) {
    const adds = [
      raw.protectedPaths?.length ? `${raw.protectedPaths.length} protected path rule(s)` : '',
      Object.values(raw.steps ?? {}).flat().length ? `${Object.values(raw.steps ?? {}).flat().length} step(s)` : '',
      raw.boundaryTerms?.length || raw.forbiddenCommitLines?.length ? 'text rules' : '',
      raw.forbidAgentSignatures ? 'no agent signatures' : '',
      raw.style ? `style ${raw.style}` : '',
    ].filter(Boolean).join(', ') || 'nothing that is applied';
    const applies = here === dir || here.startsWith(`${dir}/`);
    lines.push(`${applies ? '*' : ' '} ${dir}: ${adds}`);
  }
  lines.push('Protections and steps apply to a project\'s files from anywhere; * marks the ones around this folder.');
  return lines;
}
