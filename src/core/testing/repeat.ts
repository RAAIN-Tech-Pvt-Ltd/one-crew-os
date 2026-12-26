/**
 * What a planned run leaves out and adds, from the results of earlier runs (ledger.ts): a test file that still holds is
 * not run again, and a few files the change does not reach take a turn. A failure among those is a gap in the choice.
 */
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { dataHome, workspacePaths } from '../paths.ts';
import { affectedTests, allTestFiles, narrowCommand, type AffectedOptions } from './affected.ts';
import { Ledger } from './ledger.ts';
import type { Passes } from './passes.ts';
import { filesOf, SHARED, type Plan, type Suite, type SuiteResult } from './tests.ts';

export const ledgerFile = (root: string): string => join(workspacePaths(root, dataHome()).dir, 'test-files.json');

/** Files added to a run from those its change does not reach, unless `tests.rotate` says otherwise. */
export const ROTATE = 2;

const place = (root: string, s: Suite): string => relative(root, s.dir).replace(/\\/g, '/');
const from = (root: string, s: Suite) => (f: string): string => (place(root, s) ? `${place(root, s)}/${f}` : f);

/** The results of earlier runs here, or null when nothing may be reused. `skip` names folders of records no test reads. */
export function openLedger(root: string, passes: Passes, o: AffectedOptions & { skip?: string[] }): Ledger | null {
  if (!passes.on) return null;
  const ledger = new Ledger(root, {
    file: ledgerFile(root),
    tools: (s) => passes.around(s.original ?? s.command, place(root, s)) ?? '',
    reached: (all) => {
      const changed = all.filter((f) => !o.skip?.some((s) => s && f.startsWith(`${s}/`)));
      if (changed.some((f) => SHARED.test(f))) return null;
      const a = affectedTests(root, changed, o);
      return a.mode === 'all' ? null : new Set(a.picked);
    },
  });
  return ledger.tree ? ledger : null;
}

/** The plan without the files whose pass still holds, and with those that waited longest. */
export function sinceLast(root: string, plan: Plan, all: Suite[], ledger: Ledger, rotate = ROTATE): Plan {
  const tests = allTestFiles(root);
  const notes: string[] = [];
  const suites = plan.suites.map((s): Suite => {
    const every = s.tier === 'e2e' ? null : filesOf(root, s, all, tests);
    if (!every?.length) return s;
    const chosen = s.files ?? every;
    const held = ledger.holds(s, chosen, from(root, s));
    let left = chosen.filter((f) => !held.has(f));
    let turn: string[] = [];
    if (s.files && rotate) {
      turn = ledger.waiting(s, every.filter((f) => !chosen.includes(f)), rotate);
    }
    if (!held.size && !turn.length) return s;
    left = [...ledger.failedFirst(s, left), ...turn];
    const original = s.original ?? s.command;
    const command = left.length ? narrowCommand({ command: original, runner: s.runner, body: s.body ?? '' }, left) : s.command;
    if (!command) return s;
    if (held.size) notes.push(`${s.id}: ${held.size} of ${chosen.length} chosen test file(s) reused: each passed within a day, and nothing that reaches it changed since`);
    if (turn.length) notes.push(`${s.id}: ${turn.join(', ')} not reached by the change, run in turn to test the choice itself`);
    return { ...s, command, original, files: left, ...(turn.length ? { turn } : {}), ...(held.size ? { held: { files: held.size, at: ledger.oldest(s, held) } } : {}) };
  });
  return { ...plan, suites, notes: [...plan.notes, ...notes] };
}

/** Test files that failed although the change would not have chosen them, by path from the root. */
export function gaps(root: string, results: SuiteResult[]): string[] {
  return results.flatMap((r) => r.attempts.flatMap((a) => (a.exitCode ? a.files ?? [] : [])).filter((f) => r.suite.turn?.includes(f) && existsSync(join(r.suite.dir, f))).map(from(root, r.suite))).filter((f, i, l) => l.indexOf(f) === i);
}
