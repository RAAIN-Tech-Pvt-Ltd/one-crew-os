/**
 * Everything a project can run to check itself, in one list: tests, scripts, lints, migrations, end-to-end suites, tools
 * and governance. Nothing is invented: an item exists only because the project declares it (or the standards kit is
 * installed). Running is explicit, a dry run prints the commands, and a check that did not run is `skipped`, never passed.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dataHome, workspacePaths } from '../paths.ts';
import { discoverScripts } from '../scripts.ts';
import { readJson, writeJsonAtomic } from '../state.ts';
import { CHANGES_THINGS, detectSuites, shellRunner } from '../testing/tests.ts';
import type { Runner } from '../testing/tests.ts';
import { discoverProjects } from '../workspace.ts';

export const CATEGORIES = ['tests', 'e2e', 'lints', 'scripts', 'migrations', 'tools', 'governance'] as const;
export type Category = (typeof CATEGORIES)[number];

export interface CheckItem {
  /** `<project>/<name>`, stable across runs. */
  id: string;
  project: string;
  category: Category;
  command: string;
  dir: string;
  /** Changes something outside the project's files (a migration, a deploy, a seed): it runs only with `--yes`. */
  destructive: boolean;
  source: string;
}

const LINT = /(^|[:._-])(lint|eslint|stylelint|ruff|flake8|pylint|format|fmt|prettier|typecheck|tsc|mypy|clippy|vet)([:._-]|$)/i;
/** A script that ends by serving (it never finishes), and launchers in bin/: neither is a check. */
const SERVES = /(^|[\s:&;|])serve\b|serve\.mjs/i;
const MIGRATION = /migrat|db[:._-]?(push|upgrade)|schema[:._-]?(apply|sync)/i;

/** Every check the projects of this workspace define. Reads files; executes nothing. */
export function listChecks(root: string, o: { project?: string; category?: Category; governance?: string } = {}): CheckItem[] {
  const items: CheckItem[] = [];
  const seen = new Set<string>();
  const add = (i: CheckItem) => { if (!seen.has(i.id)) { seen.add(i.id); items.push(i); } };
  const suiteIds = new Set<string>();
  for (const s of detectSuites(root)) {
    suiteIds.add(s.id);
    add({ id: s.id, project: s.project, category: s.tier === 'e2e' ? 'e2e' : 'tests', command: s.command, dir: s.dir, destructive: false, source: s.source });
  }
  for (const p of discoverProjects(root, {})) {
    for (const s of discoverScripts(p.dir)) {
      const id = `${p.name}/${s.name}`;
      if (suiteIds.has(id) || s.service || s.source === 'standard' || /^bin\//.test(s.name) || SERVES.test(s.detail)) continue;
      const changes = CHANGES_THINGS.test(s.name) || MIGRATION.test(s.name);
      const category: Category = MIGRATION.test(s.name) ? 'migrations' : /^tools\//.test(s.name) ? 'tools' : LINT.test(s.name) ? 'lints' : 'scripts';
      add({ id, project: p.name, category, command: s.command, dir: s.cwd, destructive: changes, source: s.source });
    }
  }
  if (o.governance) add({ id: 'repo/standards', project: 'repo', category: 'governance', command: o.governance, dir: root, destructive: false, source: 'standards kit' });
  return items
    .filter((i) => (!o.project || i.project === o.project) && (!o.category || i.category === o.category))
    .sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.id.localeCompare(b.id));
}

/** The checks a custom run names. A name that matches nothing is an error, not a silent empty run. */
export function select(items: CheckItem[], only: string[]): CheckItem[] {
  const chosen: CheckItem[] = [];
  for (const name of only) {
    const hit = items.filter((i) => i.id === name || i.id.split('/').slice(1).join('/') === name);
    if (!hit.length) throw new Error(`no check named '${name}'   (checks list shows them)`);
    for (const i of hit) if (!chosen.includes(i)) chosen.push(i);
  }
  return chosen;
}

export interface ItemResult {
  id: string;
  category: Category;
  command: string;
  status: 'pass' | 'fail' | 'skipped';
  /** Why it did not run, or the tail of its output when it failed. */
  why?: string;
  ms: number;
}

/** Runs these checks in order. A destructive one is skipped, and says so, unless `yes`. */
export async function runCatalog(items: CheckItem[], o: { yes?: boolean; dry?: boolean; runner?: Runner; timeoutMs?: number; onItem?: (i: CheckItem) => void } = {}): Promise<ItemResult[]> {
  const run = o.runner ?? shellRunner;
  const out: ItemResult[] = [];
  for (const i of items) {
    const base = { id: i.id, category: i.category, command: i.command };
    if (o.dry) { out.push({ ...base, status: 'skipped', why: 'dry run: not executed', ms: 0 }); continue; }
    if (i.destructive && !o.yes) { out.push({ ...base, status: 'skipped', why: 'it changes things outside the project files: run it with --yes', ms: 0 }); continue; }
    o.onItem?.(i);
    const r = await run(i.command, i.dir, o.timeoutMs ?? 30 * 60_000);
    out.push({ ...base, status: r.exitCode === 0 ? 'pass' : 'fail', ms: r.ms, ...(r.exitCode === 0 ? {} : { why: r.output.trim().split(/\r?\n/).slice(-8).join('\n') }) });
  }
  return out;
}

export interface CatalogRun { at: number; results: ItemResult[] }

const file = (root: string): string => join(workspacePaths(root, dataHome()).dir, 'catalog-run.json');

export function recordCatalogRun(root: string, results: ItemResult[]): void {
  mkdirSync(workspacePaths(root, dataHome()).dir, { recursive: true });
  writeJsonAtomic(file(root), { at: Date.now(), results } satisfies CatalogRun);
}

export function lastCatalogRun(root: string): CatalogRun | null {
  return readJson<CatalogRun | null>(file(root), null);
}

/** One line per check and a total that counts skipped on its own: a run with skips is not reported as all passed. */
export function describeResults(results: ItemResult[]): string[] {
  const n = (s: ItemResult['status']) => results.filter((r) => r.status === s).length;
  const lines = results.map((r) => `${r.status.toUpperCase().padEnd(7)} ${r.id.padEnd(28)} ${r.category.padEnd(10)} ${r.status === 'skipped' ? `(${r.why})` : `${(r.ms / 1000).toFixed(1)}s`}`);
  lines.push(`${n('pass')} passed, ${n('fail')} failed, ${n('skipped')} skipped${n('skipped') ? ' (skipped checks did not run and are not passes)' : ''}`);
  return lines;
}
