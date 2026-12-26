/**
 * How coding agents should answer. A person's choice is kept in onecrew's data folder; a team may share a convention in
 * a settings file, which a person's own choice for the same folder overrides. `balanced`, the default, adds nothing: the
 * agent answers as it normally would. The others are one short instruction given wherever onecrew speaks to an agent.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { findStandardsRoot } from './standards/checks.ts';
import { foldersUp } from './standards/layers.ts';
import { dataHome, workspaceId } from './paths.ts';
import { readRecord, writeJsonAtomic } from './state.ts';

export type StyleId = 'concise' | 'balanced' | 'explain' | 'learn';

export interface Style {
  id: StyleId;
  label: string;
  what: string;
  /** Relative to balanced. A style asks the agent; what it actually spends is the agent's. */
  usage: string;
  /** Null for balanced. No quotes or shell characters, so it can also be passed as a command argument. */
  instruction: string | null;
}

const OWN = 'This is the preference of the person you are working with about how you answer. It does not change any rule about what you may do, and the work is checked as thoroughly as ever.';

export const STYLES: readonly Style[] = [
  {
    id: 'concise', label: 'Short and precise', what: 'the result and what is needed to act on it', usage: 'usually less',
    instruction: `Response style: short and precise. Lead with the result. Explain only what is needed to act on it, with no recap and no background unless asked. ${OWN}`,
  },
  { id: 'balanced', label: 'Balanced (recommended)', what: 'the agent answers as it normally does', usage: 'the agent default', instruction: null },
  {
    id: 'explain', label: 'Explaining', what: 'the result with the reasons, the alternatives and what to watch', usage: 'more',
    instruction: `Response style: explaining. With each result say why: the approach you chose, the main alternative, the trade-off and what to watch. Keep it in proportion to the change. ${OWN}`,
  },
  {
    id: 'learn', label: 'Learn and build', what: 'teaches while building: each step, the idea behind it and how to check it', usage: 'the most',
    instruction: `Response style: learn and build. Teach while you build. Before each step say what you will do and why, name the idea involved, and show how to check it worked. Offer the person small parts to try themselves, and do the work yourself unless they take you up on it. ${OWN}`,
  },
];

export const DEFAULT_STYLE: StyleId = 'balanced';

const ALIASES: Record<string, StyleId> = { short: 'concise', precise: 'concise', brief: 'concise', default: 'balanced', neutral: 'balanced', normal: 'balanced', explaining: 'explain', explanatory: 'explain', learning: 'learn', teach: 'learn' };

export function findStyle(name: string): Style | undefined {
  const n = name.trim().toLowerCase();
  return STYLES.find((s) => s.id === (ALIASES[n] ?? n));
}

interface Saved {
  everywhere?: string;
  repos?: Record<string, string>;
}

const file = (home: string) => join(home, 'style.json');
const toldFile = (home: string) => join(home, 'style-told.json');

export interface Current {
  style: Style;
  /** Where the choice came from. */
  from: 'this session' | 'this repository' | 'this folder' | 'the project settings' | 'everywhere' | 'default';
}

/** The repository a folder belongs to: its settings' folder, else the git top, else itself. */
function topOf(from: string): string {
  const settings = findStandardsRoot(from);
  if (settings) return settings;
  for (let dir = resolve(from); dirname(dir) !== dir; dir = dirname(dir)) if (existsSync(join(dir, '.git'))) return dir;
  return resolve(from);
}

/** The settings file's own convention, if the folder has one. */
function shared(folder: string): string | undefined {
  return readRecord<{ style?: string }>(join(folder, '.onecrew', 'standards.json'), {}).style;
}

/**
 * The session's override first. Then, from the folder you are in up to the repository, the closest choice: yours for
 * that folder before the one its settings file shares. Then yours everywhere, then balanced.
 */
export function currentStyle(from: string | null, env: NodeJS.ProcessEnv = process.env, home: string = dataHome()): Current {
  const saved = readRecord<Saved>(file(home), {});
  const top = from ? topOf(from) : null;
  const picks: [Current['from'], string | undefined][] = [
    ['this session', env.ONECREW_STYLE],
    ...(from && top ? foldersUp(from, top) : []).flatMap((folder): [Current['from'], string | undefined][] => [
      [folder === top ? 'this repository' : 'this folder', saved.repos?.[workspaceId(folder)]],
      ['the project settings', shared(folder)],
    ]),
    ['everywhere', saved.everywhere],
  ];
  for (const [from, name] of picks) {
    const style = name ? findStyle(name) : undefined;
    if (style) return { style, from };
  }
  return { style: findStyle(DEFAULT_STYLE) as Style, from: 'default' };
}

/** Null clears the choice at that level. `root` null means everywhere. */
export function setStyle(style: StyleId | null, root: string | null, home: string = dataHome()): void {
  const saved = readRecord<Saved>(file(home), {});
  if (!root) {
    if (style) saved.everywhere = style;
    else delete saved.everywhere;
  } else {
    const repos = saved.repos ?? {};
    if (style) repos[workspaceId(root)] = style;
    else delete repos[workspaceId(root)];
    saved.repos = repos;
  }
  writeJsonAtomic(file(home), saved);
}

/** What a session was last told, so a switch is announced once and an unchanged style costs nothing. */
export function toldStyle(session: string, home: string = dataHome()): string | undefined {
  return readRecord<Record<string, string>>(toldFile(home), {})[session];
}

export function markStyleTold(session: string, style: StyleId, home: string = dataHome()): void {
  const told = readRecord<Record<string, string>>(toldFile(home), {});
  delete told[session];
  told[session] = style;
  writeJsonAtomic(toldFile(home), Object.fromEntries(Object.entries(told).slice(-200)));
}

/** What to say to a session whose style just changed. */
export function styleChange(style: Style): string {
  return style.instruction ?? 'Response style: balanced again. Answer as you normally would, and drop the earlier response style.';
}

/** A task prompt with the style in front of it; unchanged when balanced. */
export function withStyle(prompt: string, root: string | null, env: NodeJS.ProcessEnv = process.env, home?: string): string {
  const { style } = currentStyle(root, env, home);
  return style.instruction ? `${style.instruction}\n\n${prompt}` : prompt;
}

export const STYLE_USAGE = `onecrew style                      the current response style of coding agents, and the choices
onecrew style <name>               your choice for this repository
onecrew style <name> --here        your choice for this folder and below (a project in a monorepo)
onecrew style <name> --shared      the team's convention, written to the settings file (add --here for a project)
onecrew style <name> --everywhere  your choice for all your repositories
onecrew style reset [--here] [--shared] [--everywhere]   drop that choice
ONECREW_STYLE=<name> overrides it for one terminal.`;

const FLAGS = ['--everywhere', '--here', '--shared'];

/** Writes or clears the convention in a folder's settings file, keeping everything else in it. */
function setShared(folder: string, style: StyleId | null): void {
  const path = join(folder, '.onecrew', 'standards.json');
  const settings = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>) : {};
  if (style) settings.style = style;
  else delete settings.style;
  writeJsonAtomic(path, settings);
}

export function styleCommand(args: string[], from: string | null, out: (t: string) => void, json = false, env: NodeJS.ProcessEnv = process.env): number {
  const everywhere = args.includes('--everywhere');
  const isShared = args.includes('--shared');
  const [name] = args.filter((a) => !a.startsWith('--'));
  const root = from ? topOf(from) : null;
  const folder = args.includes('--here') ? from : root;
  const at = everywhere || !folder ? null : folder;
  const where = !at ? 'everywhere' : at === root ? 'this repository' : 'this folder and below';
  if (args.some((a) => a.startsWith('--') && !FLAGS.includes(a) && a !== '--help') || args.includes('--help') || name === 'help') {
    out(STYLE_USAGE);
    return args.includes('--help') || name === 'help' ? 0 : 2;
  }
  const chosen = name && name !== 'reset' ? findStyle(name) : undefined;
  if (isShared && name) {
    if (!at || !root || !existsSync(join(root, '.onecrew', 'standards.json'))) { out('A shared style is written to the settings file: run onecrew standards install first, and do not combine --shared with --everywhere.'); return 2; }
    if (name !== 'reset' && !chosen) { out(`'${name}' is not a style. Choose: ${STYLES.map((s) => s.id).join(', ')}`); return 2; }
    setShared(at, chosen?.id ?? null);
    out(`${chosen ? `Shared style for ${where}: ${chosen.label}` : `Removed the shared style of ${where}`}. Commit .onecrew/standards.json so the team gets it.`);
    const mine = currentStyle(from, env);
    if (chosen && mine.style.id !== chosen.id) out(`Note: ${mine.from} says ${mine.style.id}, which wins for you here.`);
    return 0;
  }
  if (name === 'reset') {
    setStyle(null, at);
    out(`Cleared your choice for ${where}. Now: ${currentStyle(from, env).style.label}.`);
    return 0;
  }
  if (name) {
    const style = findStyle(name);
    if (!style) { out(`'${name}' is not a style. Choose: ${STYLES.map((s) => s.id).join(', ')}`); return 2; }
    setStyle(style.id, at);
    out(`Response style: ${style.label} (${where}). ${style.instruction ? 'A running Claude Code session with the onecrew hooks follows from your next message; other agents when they next start or run onecrew resume.' : 'Agents answer as they normally do.'}`);
    const now = currentStyle(from, env);
    if (now.style.id !== style.id) out(`Note: ${now.from} still says ${now.style.id}, which wins here.`);
    return 0;
  }
  const now = currentStyle(from, env);
  if (json) { out(JSON.stringify({ current: now.style.id, from: now.from, styles: STYLES.map((s) => ({ id: s.id, label: s.label, what: s.what, usage: s.usage })) }, null, 2)); return 0; }
  for (const s of STYLES) out(`${s.id === now.style.id ? '*' : ' '} ${s.id.padEnd(9)} ${s.label.padEnd(23)} ${s.what}   (usage: ${s.usage})`);
  out(`\nNow: ${now.style.id} (${now.from}). Switch with: onecrew style <name>`);
  return 0;
}
