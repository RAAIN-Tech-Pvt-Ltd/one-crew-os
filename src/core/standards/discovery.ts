/**
 * Makes what onecrew added visible to the coding agents working in a repository: an inventory of every file, a rule
 * Claude Code loads by itself, and a short marked block in AGENTS.md and GEMINI.md. Your own text is never touched:
 * only the block between the markers is ever rewritten, and a file of the same name without the marker is left alone.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { StandardsOptions } from './options.ts';

export const BEGIN = '<!-- onecrew:begin -->';
export const END = '<!-- onecrew:end -->';
export const INVENTORY = '.onecrew/README.md';
export const RULE_FILE = '.claude/rules/onecrew.md';
export const POINTER_FILES = ['AGENTS.md', 'GEMINI.md'];
const AGENT_OF: Record<string, 'claude' | 'gemini' | 'codex'> = { 'AGENTS.md': 'codex', 'GEMINI.md': 'gemini', [RULE_FILE]: 'claude' };
/** Is the agent that loads this file one the repository allows? Every agent, when the repository names none. */
const allowed = (file: string, agents: StandardsOptions['agents']): boolean => !agents || agents.includes(AGENT_OF[file]!);
const GENERATED = '<!-- onecrew: generated, rewritten on every install and update -->';

const BLOCK_RE = /\n*<!-- onecrew:begin -->[\s\S]*?<!-- onecrew:end -->\n?/g;

/** The text without onecrew's block, so adding the block does not make a file count as changed by you. */
export const stripBlock = (text: string): string => (text.includes(BEGIN) ? text.replace(BLOCK_RE, '\n').replace(/^\n+/, '') : text);

const read = (path: string): string | null => {
  try { return readFileSync(path, 'utf8'); } catch { return null; }
};

const put = (path: string, text: string): boolean => {
  if (read(path)?.replace(/\r\n/g, '\n') === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
};

function pointer(o: StandardsOptions): string[] {
  const c = o.onecrewCommand;
  return [
    'This repository is managed with OneCrew OS.',
    `- What it added and which files are yours: \`${INVENTORY}\``,
    `- Before starting: \`${c} resume\`, then \`${c} next\`. Before stopping: \`${c} pause\`.`,
    `- Before calling work done: \`${c} standards check\`.`,
    o.slowChecks === 'background'
      ? `- Slow checks run in the background: \`${c} checks start\`, say so, keep working, then \`${c} checks status\` (or \`checks wait\`). Never call work verified while they run; if the user asked to wait, wait.`
      : `- Before a check that takes more than a moment, say so and ask: wait, or run it with \`${c} checks start\` and keep working.`,
  ];
}

function inventory(o: StandardsOptions, files: Record<string, { origin: string }>, merged: string[]): string {
  const c = o.onecrewCommand;
  const rows = Object.entries(files).sort(([a], [b]) => a.localeCompare(b)).map(([path, f]) => `| \`${path}\` | ${f.origin === 'generated' ? 'written by onecrew; yours to edit' : 'yours; onecrew only tracks it'} |`);
  return [
    GENERATED,
    '# What OneCrew OS added to this repository',
    '',
    'Read this to tell the product\'s files from the project\'s own. Edit any listed file: an update never overwrites a file you changed.',
    '',
    '## Commands',
    '',
    `\`${c} resume\` (where things stand), \`${c} next\`, \`${c} work\`, \`${c} pause\`, \`${c} standards check\`, \`${c} governance\`, \`${c} files\` (this list), \`${c} upgrade\`.`,
    '',
    '## Files',
    '',
    '| File | Whose |',
    '| --- | --- |',
    `| \`${INVENTORY}\` | this list, rewritten on every update |`,
    `| \`${RULE_FILE}\` | pointer for Claude Code, rewritten on every update |`,
    ...rows,
    '',
    ...(merged.length ? ['## Files with entries added beside yours', '', ...merged.map((m) => `- \`${m}\``), ''] : []),
    ...(o.packs.includes('continuity') ? ['## Work map', '', `\`${o.workDir}/\` holds the ordered work, the journal and the last handoff.`, ''] : []),
  ].join('\n');
}

/** Writes the inventory and the pointers. Returns what changed. Does nothing when `agentPointers` is off. */
export function writeDiscovery(root: string, o: StandardsOptions, files: Record<string, { origin: string }>, merged: string[]): string[] {
  const written: string[] = [];
  if (put(join(root, INVENTORY), inventory(o, files, merged))) written.push(INVENTORY);
  if (!o.agentPointers) return written;

  const rule = join(root, RULE_FILE);
  const current = read(rule);
  if (current === null || current.includes(GENERATED)) {
    if (put(rule, [GENERATED, '# OneCrew OS', '', ...pointer(o), ''].join('\n'))) written.push(RULE_FILE);
  }
  const block = [BEGIN, '## OneCrew OS', '', ...pointer(o), END, ''].join('\n');
  for (const name of POINTER_FILES.filter((f) => allowed(f, o.agents))) {
    const path = join(root, name);
    const text = read(path)?.replace(/\r\n/g, '\n') ?? null;
    const body = text === null ? '' : stripBlock(text).replace(/\n*$/, '\n');
    if (put(path, body.trim() ? `${body}\n${block}` : block)) written.push(name);
  }
  return written;
}

export interface PointerCheck {
  file: string;
  agent: string;
  ok: boolean;
}

/** Whether each supported agent has something it actually loads that leads to the inventory. */
export function checkDiscovery(root: string, agents?: StandardsOptions['agents']): PointerCheck[] {
  const has = (file: string) => read(join(root, file))?.includes(INVENTORY) ?? false;
  // Claude Code reads AGENTS.md only when there is no CLAUDE.md, so it is judged by its own rule file.
  return [
    { file: RULE_FILE, agent: 'Claude Code', ok: has(RULE_FILE) },
    { file: 'AGENTS.md', agent: 'Codex', ok: has('AGENTS.md') },
    { file: 'GEMINI.md', agent: 'Gemini CLI', ok: has('GEMINI.md') },
  ].filter((c) => allowed(c.file, agents)).map((c) => ({ ...c, ok: c.ok && existsSync(join(root, INVENTORY)) }));
}
