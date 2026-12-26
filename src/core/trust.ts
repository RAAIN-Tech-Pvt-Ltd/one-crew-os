/**
 * What a repository may run by itself on this computer. A clone can name commands in its own files: check steps, a
 * command that lists rule checks, dev commands. None of them runs until the person has read them and said yes once, and
 * a changed command asks again, because the yes is kept with a hash of the commands it was given for.
 *
 * The record is in onecrew's own data folder and never in the repository: a clone must not be able to bring its own yes.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dataHome, normalizeRoot, workspaceId } from './paths.ts';
import { withLayers } from './standards/layers.ts';
import type { StandardsOptions } from './standards/options.ts';
import { readRecord, writeJsonAtomic } from './state.ts';

export type Kind = 'checks' | 'dev';
type Record_ = Partial<Record<Kind, string>>;

export const TRUST_COMMAND = 'onecrew trust';
export const NOT_ALLOWED = `not run: this repository's own commands are not allowed on this computer yet. Read them and allow them with: ${TRUST_COMMAND}`;
const folder = (): string => join(dataHome(), 'trust');
/** One file a repository, so two that are set up at once never overwrite each other. */
const file = (root: string): string => join(folder(), `${workspaceId(identity(root))}.json`);

/** Every worktree of a repository is that repository; anything else is its folder. */
function identity(root: string): string {
  try {
    const dir = execFileSync('git', ['-C', root, 'rev-parse', '--git-common-dir'], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (dir) return normalizeRoot(resolve(root, dir));
  } catch { /* not a git repository */ }
  return normalizeRoot(root);
}

const hash = (commands: readonly string[]): string => createHash('sha256').update(JSON.stringify([...commands].sort())).digest('hex');

/** The commands the checks of this repository would run, each as a person would read it. */
export function checkCommands(root: string, own: StandardsOptions): string[] {
  const o = withLayers(root, own);
  const steps = [...o.steps.fast, ...o.steps.full, ...o.steps.pr].map((s) => `${s.command}${s.dir ? `   (in ${s.dir})` : ''}`);
  return [...new Set([...steps, ...(o.ruleEnforcersCommand ? [o.ruleEnforcersCommand] : [])])];
}

/** Whether these commands may run. With none there is nothing to allow. ONECREW_TRUST=1 allows them, for CI. */
export function allowed(root: string, kind: Kind, commands: readonly string[], env: NodeJS.ProcessEnv = process.env): boolean {
  if (!commands.length || env.ONECREW_TRUST === '1') return true;
  return readRecord<Record_>(file(root), {})[kind] === hash(commands);
}

export function allow(root: string, kind: Kind, commands: readonly string[]): void {
  if (!commands.length) return;
  const at = file(root);
  mkdirSync(folder(), { recursive: true });
  writeJsonAtomic(at, { ...readRecord<Record_>(at, {}), [kind]: hash(commands) });
}

export const checksAllowed = (root: string, o: StandardsOptions, env?: NodeJS.ProcessEnv): boolean => allowed(root, 'checks', checkCommands(root, o), env);
export const allowChecks = (root: string, o: StandardsOptions): void => allow(root, 'checks', checkCommands(root, o));

export interface TrustIO { out: (t: string) => void; ask: ((q: string) => Promise<string>) | null; env?: NodeJS.ProcessEnv }

/** `onecrew trust`: lists what this repository would run, and records the person's yes. */
export async function trustCommand(args: string[], root: string, own: StandardsOptions | null, dev: readonly string[], io: TrustIO): Promise<number> {
  const env = io.env ?? process.env;
  if (args.some((a) => a !== '--yes' && a !== '-y')) { io.out(`onecrew trust          the commands this repository would run on this computer, and whether they are allowed; asks to allow them\nonecrew trust --yes    allow them without asking`); return args.includes('--help') || args.includes('-h') ? 0 : 2; }
  const groups: [Kind, string, readonly string[]][] = [['checks', 'Its checks run', own ? checkCommands(root, own) : []], ['dev', 'Its dev commands', dev]];
  const waiting = groups.filter(([kind, , c]) => !allowed(root, kind, c, env));
  for (const [kind, title, commands] of groups) {
    if (!commands.length) continue;
    io.out(`${title} (${allowed(root, kind, commands, env) ? 'allowed' : 'not allowed yet'}):`);
    for (const c of commands) io.out(`  ${c}`);
  }
  if (!waiting.length) { io.out(groups.some(([, , c]) => c.length) ? 'Everything here is allowed. A changed command asks again.' : 'This repository names no command of its own to run.'); return 0; }
  if (env.CLAUDECODE || env.ONECREW_AGENT) { io.out('Allowing a repository\'s commands is a person\'s decision: run onecrew trust yourself, in a terminal.'); return 1; }
  const yes = args.length > 0 || (io.ask ? /^y(es)?$/i.test((await io.ask('Allow these to run on this computer? (y/n, Enter = no) ')).trim()) : false);
  if (!yes) { io.out(io.ask ? 'Nothing was allowed.' : 'Nothing was allowed. To allow them: onecrew trust --yes'); return 1; }
  for (const [kind, , commands] of waiting) allow(root, kind, commands);
  io.out('Allowed. If one of these commands changes, it is asked about again.');
  return 0;
}
