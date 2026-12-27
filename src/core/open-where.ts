/**
 * `onecrew` typed where there is no workspace: the home folder, the folder a terminal profile starts in, an empty one.
 * It asks which folder to open, so where onecrew was installed, or where a terminal starts, never decides it.
 */
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { hubAddress } from './hub/client.ts';
import { normalizeRoot } from './paths.ts';
import { registeredWorkspaceFor, workspacesOf } from './workspace.ts';

export type Where = { open: string } | { setup: true } | { leave: true } | { problem: string };

/** The home folder holds everything and is nobody's project, unless it was set up as one. */
export const isBareHome = (from: string, home: string = homedir()): boolean => normalizeRoot(from) === normalizeRoot(home) && registeredWorkspaceFor(from) === null;

export const knownFolders = (): string[] => workspacesOf().filter((root) => existsSync(root));

export function whereLines(from: string, known: readonly string[], server: string | undefined = hubAddress()): string[] {
  return [
    `Nothing is set up in ${from}. onecrew opens in any folder:`,
    ...known.map((root, i) => `  ${i + 1}) ${root}`),
    ...(server ? [`Your company is at ${server}: open it in your browser, or run onecrew host show here.`] : []),
  ];
}

export const whereQuestion = (known: readonly string[]): string => `${known.length ? 'A number, a' : 'A'} folder path, s to set up this folder, or Enter to leave: `;

export function whereTo(typed: string, known: readonly string[], from: string, home: string = homedir()): Where {
  const said = typed.trim().replace(/^(["'])(.*)\1$/, '$2');
  if (!said) return { leave: true };
  if (/^s$/i.test(said)) return { setup: true };
  if (/^\d+$/.test(said) && known[Number(said) - 1]) return { open: known[Number(said) - 1]! };
  const folder = /^~(?=$|[\\/])/.test(said) ? join(home, said.slice(1)) : resolve(from, said);
  return existsSync(folder) && statSync(folder).isDirectory() ? { open: folder } : { problem: `There is no folder at ${folder}.` };
}
