/**
 * Help for one command: `help start`, `start --help` and `start -h` show its lines of the catalogue and an example, and
 * run nothing. A command that has a longer text of its own shows that instead.
 */
import { EXAMPLES } from './examples.ts';

/** Their arguments are another program's, so only a --help right after the name is about the command itself. */
const PASSES_ON = new Set(['start', 'debug', 'restart', 'rebuild', 'run', 'task', 'test', 'exec', 'send', 'ask', 'risk', 'message', 'chat', 'sh', '!']);
/** They answer --help themselves, with more than the catalogue holds. */
const OWN_HELP = new Set(['agent', 'board', 'budget', 'changes', 'clockin', 'clockout', 'dev', 'devices', 'fleet', 'founder', 'hr', 'hub', 'index', 'init', 'integrations',
  'look', 'me', 'message', 'projects', 'reliability', 'reports', 'risk', 'runplan', 'schedule', 'search', 'setup', 'starter', 'storage', 'style', 'sync', 'timesheet', 'trust', 'verification',
  'verify', 'workflow', 'workflows']);
/** They print their usage for a word they do not know, and call that an error. */
const USAGE_ONLY = new Set(['architect', 'company', 'docs', 'feedback', 'host', 'kickstart', 'modules', 'perf', 'rules', 'runs', 'site', 'structure', 'uninstall', 'watch']);
/** They print their usage when nothing follows the name. */
const USAGE_BARE = new Set(['qa', 'social', 'chat']);

/** What to do for a line that asks for help: print `lines`, or run `args` (the command's own help), whose exit code is then 0. */
export type HelpRequest = { lines: string[] } | { args: string[] } | null;

const isFlag = (w: string): boolean => w === '--help' || w === '-h';

/** The catalogue lines of a command, or of one part of it (`work add`) when there are any. */
function catalogue(help: string, words: string[]): string[] {
  const rows = help.split('\n').filter((l) => /^ {2}\S/.test(l)).map((l) => l.slice(2).replace(/^onecrew (?=\S)/, ''));
  const about = (row: string, w: string[]): boolean => {
    const cells = row.split(/ {2,}/)[0]!.split(/[ [\]]+/);
    return w.every((x, i) => cells.slice(i, i + 1).some((c) => c.split('|').includes(x)));
  };
  for (let n = words.length; n > 0; n--) {
    const hits = rows.filter((r) => about(r, words.slice(0, n)));
    if (hits.length) return hits;
  }
  return [];
}

/**
 * Whether `args` asks what a command does. `shell` writes each command as typed in a terminal. A name that is no command
 * gives null, so the caller says that as it does for any other line.
 */
export function helpRequest(args: string[], help: string, shell: boolean): HelpRequest {
  const asked = args[0] === 'help' && args.length > 1 ? args.slice(1).filter((w) => !isFlag(w))
    : args.length > 1 && (isFlag(args[1]!) || (!PASSES_ON.has(args[0]!) && !(args[0] === 'agent' && args[1] === 'start') && args.some(isFlag))) ? args.filter((w) => !isFlag(w)) : null;
  const verb = asked?.[0];
  if (!asked || !verb || ['about', 'keys', 'tabs', 'all', 'advanced'].includes(verb)) return null;
  if (OWN_HELP.has(verb) || USAGE_ONLY.has(verb)) return { args: [verb, '--help'] };
  if (USAGE_BARE.has(verb)) return { args: [verb] };
  const rows = catalogue(help, asked);
  if (!rows.length) return null;
  const typed = (c: string): string => (shell ? `onecrew ${c}` : c);
  const example = EXAMPLES[verb];
  return { lines: [...rows.map((r) => { const at = r.search(/ {2,}/); return at < 0 ? typed(r) : `${typed(r.slice(0, at))}\n    ${r.slice(at).trim()}`; }), ...(example ? ['', `for example: ${typed(example)}`] : [])] };
}
