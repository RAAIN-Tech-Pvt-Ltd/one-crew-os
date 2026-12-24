/**
 * The checks a repository already has, as steps of the standards kit: its own format, lint, type and build scripts, and
 * the tests of each project in it. Read from what the projects declare; nothing is run.
 */
import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { discoverScripts } from '../scripts.ts';
import { suggestSteps, type Step } from '../standards/options.ts';
import { detectSuites, type Suite } from './tests.ts';

/** A root test script that hands the work to every package: running the packages' own tests as well would run them twice. */
function runsEveryPackage(root: string, body: string): boolean {
  if (/\b(turbo|nx|lerna|rush|moon)\b|--workspaces?\b|\s-ws\b|\bpnpm\b.*\s(-r|--recursive)\b/.test(body)) return true;
  try { return Array.isArray((JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { workspaces?: unknown }).workspaces); } catch { return false; }
}

/** The test command of each project: one a project, its quick tests where it has several kinds. */
export function projectTests(root: string): Suite[] {
  const all = detectSuites(root).filter((s) => s.tier !== 'e2e');
  const best = new Map<string, Suite>();
  const rank = (s: Suite): number => (s.tier === 'unit' ? 0 : 2) + (/^test$/i.test(s.id.slice(s.project.length + 1)) ? 0 : 1);
  for (const s of all) { const now = best.get(s.project); if (!now || rank(s) < rank(now)) best.set(s.project, s); }
  const picked = [...best.values()];
  const own = picked.find((s) => resolve(s.dir) === resolve(root));
  return own && runsEveryPackage(root, own.body ?? '') ? [own] : picked;
}

/** What to run as fast, full and pull request checks here. Suggested, never run without a yes. */
export function checkSteps(root: string): { fast: Step[]; full: Step[]; pr: Step[] } {
  const steps = suggestSteps(discoverScripts(root).map((s) => ({ name: s.name, command: s.command })));
  const used = new Set(steps.full.map((s) => s.id));
  const tests: Step[] = [];
  for (const s of projectTests(root)) {
    const dir = relative(root, s.dir).split('\\').join('/');
    const id = dir ? `test-${s.project}` : 'test';
    if (!used.has(id)) { used.add(id); tests.push({ id, command: s.command, ...(dir ? { dir } : {}) }); }
  }
  return { fast: steps.fast, full: [...steps.full, ...tests], pr: [...steps.pr, ...tests] };
}
