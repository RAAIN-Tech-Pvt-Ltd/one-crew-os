/** The onecrew entry script, for starting onecrew again as a child process. Its own module, so nothing imports in a circle. */
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

export function onecrewEntry(): string {
  const own = fileURLToPath(new URL('../../bin/onecrew.js', import.meta.url));
  if (process.env.ONECREW_CLI) return process.env.ONECREW_CLI;
  if (existsSync(own)) return own;
  // Re-running whatever script happens to be running (a test file, a tool) would start it again, and again from the
  // copy it starts: the launcher is used only when it is one.
  const running = process.argv[1] ?? '';
  if (/^(onecrew|crew)(\.[cm]?js)?$/.test(basename(running))) return running;
  throw new Error(`cannot find the onecrew launcher (looked for ${own}); set ONECREW_CLI to its path`);
}
