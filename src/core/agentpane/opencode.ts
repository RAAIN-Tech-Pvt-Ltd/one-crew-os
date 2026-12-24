/**
 * OpenCode's versions differ in one flag the pane passes: some take `--standalone`, others refuse the whole command
 * for it. The installed program's own help says which it is.
 */
import { spawnSync } from 'node:child_process';
import { invocation } from '../agents/providers.ts';

const seen = new Map<string, string>();

/** `run --help` of the program at `path`, or of the one the shell finds by name. */
function helpOf(path: string): string {
  const known = seen.get(path);
  if (known !== undefined) return known;
  const run = path ? invocation(path, ['run', '--help']) : null;
  const r = run
    ? spawnSync(run.file, run.args, { encoding: 'utf8', timeout: 20_000, windowsHide: true })
    : spawnSync('opencode run --help', { shell: true, encoding: 'utf8', timeout: 20_000, windowsHide: true });
  const text = r.status === 0 ? `${r.stdout}${r.stderr}` : '';
  if (text) seen.set(path, text);
  return text;
}

/** The arguments as this OpenCode takes them. A help that cannot be read changes nothing, so the program says why. */
export function fitOpencode(args: readonly string[], path = '', help: (path: string) => string = helpOf): string[] {
  const text = args.includes('--standalone') ? help(path) : '';
  return text && !text.includes('--standalone') ? args.filter((a) => a !== '--standalone') : [...args];
}
