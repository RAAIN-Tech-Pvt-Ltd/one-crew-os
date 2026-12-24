/**
 * The answers of an unfinished `onecrew setup`, kept on this computer so that leaving by mistake (Ctrl+C, a closed
 * window, a sign-in screen that ended badly) does not lose them. Nothing in the project is written by this: it is only
 * the list of answers, one file per folder setup was started from, removed when setup saves or the person starts over.
 */
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeRoot } from './paths.ts';
import { readJson, writeJsonAtomic } from './state.ts';

export interface SavedSetup {
  version: 1;
  /** The folder setup was started from. */
  cwd: string;
  /** The answer to each question, by its key and how many times that key was asked before (`root#0`). */
  answers: Record<string, string>;
  /** The step the last answer was given in. */
  step: number;
  savedAt: string;
}

export interface SetupProgress {
  load(): SavedSetup | null;
  save(answers: Record<string, string>, step: number): void;
  clear(): void;
}

/** The progress file for setup started in `cwd`, under the onecrew data folder (`dataHome()`). */
export function progressFile(home: string, cwd: string): string {
  const id = createHash('sha1').update(normalizeRoot(cwd)).digest('hex').slice(0, 12);
  return join(home, 'setup', `progress-${id}.json`);
}

export function fileProgress(home: string, cwd: string, now: () => Date = () => new Date()): SetupProgress {
  const file = progressFile(home, cwd);
  return {
    load: () => {
      const saved = readJson<SavedSetup | null>(file, null);
      // An unreadable file, or one from another version or folder, is treated as no progress at all.
      if (!saved || saved.version !== 1 || typeof saved.answers !== 'object' || !saved.answers || normalizeRoot(saved.cwd ?? '') !== normalizeRoot(cwd)) return null;
      return Object.keys(saved.answers).length ? saved : null;
    },
    // Only its owner may read it: the answers name folders and commands of this computer.
    save: (answers, step) => writeJsonAtomic(file, { version: 1, cwd, answers, step, savedAt: now().toISOString() } satisfies SavedSetup, 0o600),
    clear: () => rmSync(file, { force: true }),
  };
}

/** Progress kept in memory, for tests and for callers that keep none. */
export function memoryProgress(start: SavedSetup | null = null): SetupProgress & { saved: SavedSetup | null } {
  const box = {
    saved: start,
    load: () => box.saved,
    save: (answers: Record<string, string>, step: number) => { box.saved = { version: 1, cwd: box.saved?.cwd ?? '', answers: { ...answers }, step, savedAt: new Date(0).toISOString() }; },
    clear: () => { box.saved = null; },
  };
  return box;
}
