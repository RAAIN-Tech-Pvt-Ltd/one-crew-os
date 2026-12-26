/**
 * Help for one command: `help start`, `start --help` and `start -h` show its lines of the catalogue and an example, and
 * run nothing. A command that has a longer text of its own shows that instead.
 */
import { HELP_OF } from '../core/help.ts';
import { helpFor } from '../core/usage.ts';
import { EXAMPLES } from './examples.ts';

/** Their arguments are another program's, so only a --help right after the name is about the command itself. A project's own --help is `start web -- --help`. */
const PASSES_ON = new Set(['run', 'task', 'test', 'exec', 'send', 'ask', 'risk', 'message', 'chat', 'sh', '!']);
/** Built from what is installed or asked for, so the command writes its own. */
const OWN_HELP = new Set(['budget', 'fleet', 'founder', 'init', 'integrations', 'reports', 'setup', 'trust', 'uninstall', 'verify']);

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
export function helpRequest(given: string[], help: string, shell: boolean): HelpRequest {
  const end = given.indexOf('--'), args = end < 0 ? given : given.slice(0, end);
  const asked = args[0] === 'help' && args.length > 1 ? args.slice(1).filter((w) => !isFlag(w))
    : args.length > 1 && (isFlag(args[1]!) || (!PASSES_ON.has(args[0]!) && !(args[0] === 'agent' && args[1] === 'start') && args.some(isFlag))) ? args.filter((w) => !isFlag(w)) : null;
  const verb = asked?.[0];
  if (!asked || !verb || ['about', 'keys', 'tabs', 'all', 'advanced'].includes(verb)) return null;
  if (OWN_HELP.has(verb)) return { args: [verb, '--help'] };
  if (HELP_OF[verb]) return { lines: [helpFor(HELP_OF[verb], asked)] };
  const rows = catalogue(help, asked);
  if (!rows.length) return null;
  const typed = (c: string): string => (shell ? `onecrew ${c}` : c);
  const example = EXAMPLES[verb];
  return { lines: [...rows.map((r) => { const at = r.search(/ {2,}/); return at < 0 ? typed(r) : `${typed(r.slice(0, at))}\n    ${r.slice(at).trim()}`; }), ...(example ? ['', `for example: ${typed(example)}`] : [])] };
}
