/**
 * The model of each sub-agent. A list set for `agent:<name>` gives that sub-agent its own model; one without a list runs
 * on the model of the session that started it. Claude Code takes a model in a sub-agent's definition, so the definition
 * is passed to it again with the model in it, for that run only: nobody's file is changed. The other agents take none,
 * so their runs say that the sub-agent ran on its parent's model.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { findStandardsRoot } from '../standards/checks.ts';
import { foldersUp, readSettings } from '../standards/layers.ts';
import { choiceFor, personalPolicy, type Policy, type PolicyKey } from './policy.ts';
import type { ModelEntry } from './router.ts';

/** The agents whose sub-agent definitions take a model. */
export const TAKES_SUBAGENT_MODEL: readonly string[] = ['claude'];

export interface SubagentModel { name: string; model: string; effort?: string; route: string; source: string }

/** Each sub-agent that a list gives a model on this agent, in a folder. */
export function subagentModels(provider: string, home: string, cwd: string, catalog: readonly ModelEntry[]): SubagentModel[] {
  const root = findStandardsRoot(cwd);
  const shared = root ? foldersUp(cwd, root).map((f) => (readSettings(f) as { models?: Policy } | null)?.models ?? {}) : [];
  const keys = new Set([personalPolicy(home), ...shared].flatMap((p) => Object.keys(p)).filter((k) => k.startsWith('agent:')));
  return [...keys].flatMap((key) => {
    const set = choiceFor(key as PolicyKey, provider, home, cwd, catalog);
    return set?.model ? [{ name: key.slice(6), model: set.model, ...(set.effort ? { effort: set.effort } : {}), route: set.route, source: set.source === 'yours' ? 'your list' : 'the project\'s list' }] : [];
  });
}

/** What a run records about a sub-agent it started. `asked` is the model the agent itself named for that one call. */
export function subagentRan(provider: string, name: string, models: readonly SubagentModel[], parent: string | undefined, asked?: string): { name: string; model: string; why: string } {
  const own = TAKES_SUBAGENT_MODEL.includes(provider) ? models.find((m) => m.name === name) : undefined;
  if (asked) return { name, model: asked, why: 'the agent chose it for this call' };
  if (own) return { name, model: own.model, why: `${own.source}: ${own.route}` };
  return { name, model: parent ?? 'the account\'s default', why: TAKES_SUBAGENT_MODEL.includes(provider) ? 'ran on parent model: no list for it' : `ran on parent model: ${provider} takes no model for a sub-agent` };
}

const LISTS = new Set(['tools', 'disallowedTools', 'skills']);
const PLAIN = new Set(['description', 'permissionMode', 'memory', 'isolation']);

/** A definition file as the `--agents` option takes it; undefined when it has no front matter. */
export function readDefinition(text: string): Record<string, unknown> | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return undefined;
  const out: Record<string, unknown> = { prompt: m[2]!.trim() };
  let list: string[] | undefined;
  for (const line of m[1]!.split(/\r?\n/)) {
    const item = /^\s+-\s+(.+)$/.exec(line);
    if (item && list) { list.push(item[1]!.replace(/^["']|["']$/g, '')); continue; }
    const pair = /^([A-Za-z]+):\s*(.*)$/.exec(line);
    list = undefined;
    if (!pair) continue;
    const [, key, raw] = pair as unknown as [string, string, string];
    const value = raw.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
    if (LISTS.has(key)) { list = value ? value.replace(/^\[|\]$/g, '').split(',').map((x) => x.trim()).filter(Boolean) : []; out[key] = list; }
    else if (key === 'maxTurns' && /^\d+$/.test(value)) out[key] = Number(value);
    else if (PLAIN.has(key) && value) out[key] = value;
  }
  return out;
}

/** The definitions to pass to Claude Code: each sub-agent with a list and a definition file, with its model in it. */
export function claudeDefinitions(models: readonly SubagentModel[], cwd: string, configDir: string = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')): Record<string, unknown> {
  const root = findStandardsRoot(cwd) ?? cwd;
  const folders = [...foldersUp(cwd, root).map((f) => join(f, '.claude', 'agents')), join(configDir, 'agents')];
  const out: Record<string, unknown> = {};
  for (const m of models) {
    const file = folders.map((f) => join(f, `${m.name}.md`)).find(existsSync);
    const definition = file ? readDefinition(readFileSync(file, 'utf8')) : undefined;
    if (definition?.description) out[m.name] = { ...definition, model: m.model, ...(m.effort ? { effort: m.effort } : {}) };
  }
  return out;
}

/** `--agents <file>` for a run that is not interactive, or nothing. The file holds only what the definitions already say. */
export function agentsArgs(provider: string, models: readonly SubagentModel[], cwd: string, home: string, configDir?: string): string[] {
  if (provider !== 'claude' || !models.length) return [];
  const definitions = claudeDefinitions(models, cwd, configDir);
  if (!Object.keys(definitions).length) return [];
  const text = JSON.stringify(definitions);
  const dir = join(home, 'subagents');
  const file = join(dir, `${createHash('sha256').update(text).digest('hex').slice(0, 16)}.json`);
  if (!existsSync(file)) { mkdirSync(dir, { recursive: true }); writeFileSync(file, text); }
  return ['--agents', file];
}
