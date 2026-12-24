/**
 * `onecrew upgrade`: one command after (or instead of) pulling. Updates the product's own copy, puts the command on
 * PATH, restarts the background services on the new code, and refreshes the files you have not changed in every
 * registered project.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from './daemon/client.ts';
import { detectInstall } from './install-method.ts';
import { dataHome } from './paths.ts';
import { INSTALL, installLine } from './product-packages.ts';
import { refreshStandards } from './standards/install.ts';
import { loadOptions } from './standards/options.ts';
import { readJson } from './state.ts';
import { discoverProjects } from './workspace.ts';

export interface UpgradeOptions {
  pull: boolean;
  link: boolean;
  out: (text: string) => void;
  /** The product's own folder; the tests point this somewhere harmless. */
  product?: string;
}

const PRODUCT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

interface Registry {
  workspaces: { root: string; companions: string[] }[];
}

export async function upgrade(o: UpgradeOptions): Promise<number> {
  const say = o.out;
  const product = o.product ?? PRODUCT;

  say('1. The product');
  const how = detectInstall(product, existsSync(join(product, '.git')));
  say(how.method === 'unknown' ? `   install method: not recognized; ${how.note}` : `   installed with: ${how.method}${how.method === 'git' ? '' : `. Update it with: ${how.command}`}`);
  if (how.method !== 'git' && how.method !== 'unknown') say('   not pulled: the package manager owns this copy');
  else if (!o.pull) say('   not pulled (--no-pull)');
  else if (!existsSync(join(product, '.git'))) say('   not a git copy: update it the way you installed it');
  else {
    const r = spawnSync('git', ['-C', product, 'pull', '--ff-only'], { windowsHide: true, encoding: 'utf8' });
    say(r.status === 0 ? `   ${r.stdout.trim().split('\n').pop()}` : `   could not pull, so this upgrade uses the code that is here: ${(r.stderr || '').trim().split('\n')[0]}`);
  }

  say('2. The command');
  if (how.method !== 'git' && how.method !== 'unknown') say('   already on your PATH through the package manager');
  else if (!o.link) say('   not linked (--no-link)');
  else {
    if (existsSync(join(product, 'package-lock.json'))) {
      say(`   ${installLine(product)}`);
      if (spawnSync(INSTALL, { windowsHide: true, cwd: product, shell: true, stdio: 'inherit' }).status !== 0) say('   npm install failed; the shell tab tries again when opened');
    }
    const r = spawnSync('npm link', { windowsHide: true, cwd: product, shell: true, encoding: 'utf8' });
    say(r.status === 0 ? '   `onecrew` is on your PATH' : '   npm link failed; run it yourself in the product folder');
  }

  say('3. Settings and background services');
  const registered = readJson<Registry>(join(dataHome(), 'workspaces.json'), { workspaces: [] }).workspaces.filter((w) => existsSync(w.root));
  for (const w of registered) {
    try {
      const client = await Client.open(w.root, { autostart: false });
      // Services keep running; the next daemon, on the new code, adopts them.
      await client.call('shutdown', { stopServices: false });
      client.close();
      say(`   restarted the background service for ${w.root}`);
    } catch { /* none running */ }
  }

  say('4. Your projects');
  if (!registered.length) say('   none registered yet: run `onecrew init` in a project');
  for (const w of registered) {
    say(`   ${w.root}`);
    try {
      for (const line of upgradeProject(w.root)) say(`     ${line}`);
    } catch (err) {
      say(`     not upgraded: ${(err as Error).message}`);
    }
  }
  say('Done. Your own edits were not overwritten.');
  return 0;
}

/** Refreshes one project's rules and hooks; what its people changed is kept. */
export function upgradeProject(root: string): string[] {
  const options = loadOptions(root);
  if (!options) return ['no rules or hooks installed here: nothing to update'];
  const projects = discoverProjects(root, {}).map((p) => ({ name: p.name, dir: p.dirName === root ? '.' : p.dirName }));
  const r = refreshStandards(root, options, projects);
  return [r.updated.length || r.written.length ? `refreshed ${r.updated.length} file(s), added ${r.written.length}` : 'files already current'];
}
