/**
 * A provider's program is the person's own: whatever version is installed is used, and none is pinned. When it is
 * missing, its latest version is installed, saying the command first and showing what it prints.
 */
import { spawn } from 'node:child_process';
import { invocation, which } from './providers.ts';

/** Only a plain npm package is installed unasked: any other way of installing is shown for the person to follow. */
export function npmPackage(install: string | undefined): string | null {
  return /^npm (?:install|i) -g (@?[\w-][\w./-]*)$/.exec(install?.trim() ?? '')?.[1] ?? null;
}

/** What an install ends with on a computer that has no npm, such as one where OneCrew OS came with its own Node.js. */
export const NO_NPM = 127;
export type Install = (pkg: string, out: (line: string) => void) => Promise<number>;

const npmInstall: Install = async (pkg, out) => {
  const npm = await which('npm');
  if (!npm) { out('npm was not found, so nothing was installed.'); return NO_NPM; }
  const inv = invocation(npm, ['install', '-g', pkg]);
  return new Promise((done) => {
    const child = spawn(inv.file, inv.args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const say = (d: Buffer) => { for (const line of d.toString().split('\n')) if (line.trim()) out(`  ${line.trimEnd()}`); };
    child.stdout.on('data', say);
    child.stderr.on('data', say);
    child.on('error', (err) => { out(err.message); done(1); });
    child.on('close', (code) => done(code ?? 1));
  });
};

/** The program's path, installing it first when it is missing and can be. Null when it still is not there. */
export async function ensureInstalled(tool: { name: string; command: string; install?: string; docs?: string }, out: (line: string) => void, install: Install = npmInstall, find: (command: string) => Promise<string | null> = which): Promise<string | null> {
  const had = await find(tool.command);
  if (had) return had;
  const pkg = npmPackage(tool.install);
  if (!pkg) { out(`${tool.name} is not installed. Install it: ${tool.install ?? tool.command}`); return null; }
  out(`${tool.name} is not installed. Installing its latest version now: npm install -g ${pkg}`);
  const code = await install(pkg, out);
  const path = code === 0 ? await find(tool.command) : null;
  out(path ? `${tool.name} is installed.` : `${tool.name} could not be installed. ${code === NO_NPM && tool.docs ? `Its own page has a way without npm: ${tool.docs}` : `Run it yourself: npm install -g ${pkg}`}`);
  return path;
}
