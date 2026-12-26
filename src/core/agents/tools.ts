/**
 * Every coding agent the terminal can open: a built-in catalog of widely used ones, your own additions, and in the
 * end any command on PATH. onecrew does not rebuild an agent: it starts the tool's own screen in the project folder,
 * so all of the tool's features are there. Entries are data, read only from your own data folder, never from a
 * repository.
 */
import { join } from 'node:path';
import { dataHome } from '../paths.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { AGENTS } from './list.ts';
import type { AgentTool } from './list.ts';

export type { AgentTool };

const ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const file = (home: string): string => join(home, 'agents.json');

export function ownTools(home: string = dataHome()): AgentTool[] {
  const list = readRecord<{ tools?: AgentTool[] }>(file(home), {}).tools ?? [];
  return list.filter((t) => ID.test(t.id ?? '') && typeof t.command === 'string' && t.command).map((t) => ({ ...t, own: true }));
}

/** Yours replace a built-in entry of the same id. */
export function allTools(home: string = dataHome()): AgentTool[] {
  const own = ownTools(home);
  const builtIn = AGENTS.map(({ account: _account, ...t }): AgentTool => t);
  return [...builtIn.filter((c) => !own.some((o) => o.id === c.id)), ...own];
}

export function findTool(name: string, home: string = dataHome()): AgentTool | undefined {
  const n = name.trim().toLowerCase();
  return allTools(home).find((t) => t.id === n || t.aliases?.includes(n));
}

export function addTool(tool: AgentTool, home: string = dataHome()): void {
  if (!ID.test(tool.id)) throw new Error('an agent id is lower-case letters, digits, dot, dash or underscore');
  if (!tool.command.trim()) throw new Error('say which command starts it: --command <program>');
  const rest = ownTools(home).filter((t) => t.id !== tool.id);
  writeJsonAtomic(file(home), { tools: [...rest, tool].map(({ own: _own, ...t }) => t) });
}

export function removeTool(id: string, home: string = dataHome()): boolean {
  const own = ownTools(home);
  const rest = own.filter((t) => t.id !== id);
  if (rest.length === own.length) return false;
  writeJsonAtomic(file(home), { tools: rest.map(({ own: _own, ...t }) => t) });
  return true;
}

/**
 * npm installs most of these as `.cmd` shims, which Windows runs through cmd.exe, where these characters start other
 * commands whatever the quoting. They are refused rather than guessed at.
 */
export function unsafeForShim(path: string, args: string[], platform: NodeJS.Platform = process.platform): string | null {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(path)) return null;
  return args.find((a) => /[&|<>^%!"\r\n]/.test(a)) ?? null;
}
