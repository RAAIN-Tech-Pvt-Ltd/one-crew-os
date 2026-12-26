/**
 * `onecrew upgrade`: moves the product to another version (`update/job.ts`), restarts the background services on the new
 * code, and refreshes the files you have not changed in every registered project. A copy that follows another repository,
 * such as a developer's, is pulled instead.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, shutdownDaemon } from './daemon/client.ts';
import { detectInstall } from './install-method.ts';
import { dataHome } from './paths.ts';
import { INSTALL, installLine } from './product-packages.ts';
import { refreshStandards } from './standards/install.ts';
import { loadOptions } from './standards/options.ts';
import { readJson, writeJsonAtomic } from './state.ts';
import { discoverProjects } from './workspace.ts';
import { behind, follow, installed, isOlder, runUpdate, startUpdate, target, updateView } from './update/job.ts';
import { checkReleases, checksOff, known, setChecks } from './update/releases.ts';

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

const WORDS: Record<string, string> = { git: 'git', npm: 'npm', server: 'the company server', homebrew: 'Homebrew', scoop: 'Scoop', winget: 'winget', apt: 'apt', bundle: 'the install script' };

/** The command: `--check`, `--to`, `--back` and `--checks` choose what it does; without them it goes to the newest version. */
export async function upgradeCommand(args: string[], out: (text: string) => void): Promise<number> {
  const after = (n: string): string | undefined => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
  const known = ['--check', '--checks', '--to', '--back', '--no-pull', '--no-link', '--run', '--finish'];
  const odd = args.find((a, i) => !known.includes(a) && !['--checks', '--to'].includes(args[i - 1] ?? ''));
  if (odd) { out(`unknown option '${odd}'; nothing was updated. usage: onecrew upgrade [--check | --to <version> | --back | --checks on|off]`); return 2; }
  if (args.includes('--run')) return (await runUpdate()).state === 'failed' ? 1 : 0;
  if (args.includes('--finish')) { await finish(out); return 0; }
  if (args.includes('--checks')) {
    const v = after('--checks');
    if (v !== 'on' && v !== 'off') { out('usage: onecrew upgrade --checks on|off'); return 2; }
    setChecks(v === 'on');
    out(v === 'on' ? 'OneCrew OS looks for a new version once a day.' : 'OneCrew OS no longer looks for new versions by itself. onecrew upgrade --check still does.');
    return 0;
  }
  const only = args.includes('--check'), back = args.includes('--back'), to = after('--to'), how = installed();
  if (args.includes('--no-pull') || (!only && !back && !to && !how.canApply)) return upgrade({ pull: !args.includes('--no-pull'), link: !args.includes('--no-link'), out });
  if (!back) await checkReleases(true);
  const v = updateView();
  if (only) {
    out(v.problem && !v.newer.length ? `Could not look for a new version: ${v.problem}. This is ${v.version}.` : behind(v));
    for (const r of v.newer.slice(0, 5)) out(`\n${r.version}  ${r.at.slice(0, 10)}  ${r.url}\n${r.notes.split('\n').map((l) => `  ${l}`).join('\n')}`);
    if (v.newer.length) out(`\nTo update: ${how.command}${how.why ? `\n${how.why}` : ''}`);
    if (v.off) out(`The daily check is off: ${v.off}.`);
    return 0;
  }
  if (!back && !to && !v.newer.length) {
    out(v.problem ? `Could not look for a new version: ${v.problem}. Restarting and refreshing what is here.` : `${v.version} is the newest version.`);
    if (how.method !== 'server') await finish(out);
    return v.problem ? 1 : 0;
  }
  if (back && !v.back) { out(`There is no earlier version to go back to. For a certain one: onecrew upgrade --to <version>.`); return 1; }
  const version = target(v, back ? v.back : to);
  out(`${isOlder(version, v.version) ? 'Going back' : 'Updating'} from ${v.version} to ${version} (installed with ${WORDS[how.method] ?? how.method})`);
  startUpdate(version);
  const j = await follow(out);
  if (j.log.at(-1) !== j.step) out(`   ${j.step}`);
  out(j.state === 'done' ? 'Done.' : 'Not updated.');
  return j.state === 'done' ? 0 : 1;
}

/** One line under a command a person typed, once a day, when a newer version is known. */
export function updateLine(o: { stderr: { isTTY?: boolean }; now?: number }): string | undefined {
  if (!o.stderr.isTTY || checksOff()) return undefined;
  const home = dataHome(), file = join(home, 'update-told.json'), now = o.now ?? Date.now();
  const v = known({ home });
  if (!v.newer.length || now - readJson<{ at: number }>(file, { at: 0 }).at < 24 * 60 * 60_000) return undefined;
  writeJsonAtomic(file, { at: now });
  return `\n${behind(v)}. What is new: onecrew upgrade --check   Update: onecrew upgrade`;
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

  await finish(say);
  return 0;
}

/** What follows a new version, on the new version's own code. */
export async function finish(say: (text: string) => void): Promise<void> {
  say('Settings and background services');
  const registered = readJson<Registry>(join(dataHome(), 'workspaces.json'), { workspaces: [] }).workspaces.filter((w) => existsSync(w.root));
  for (const w of registered) {
    try {
      const client = await Client.open(w.root, { autostart: false });
      // Services keep running; the next daemon, on the new code, adopts them. An open web page carries on, on the same
      // address and signed in, when the daemon could hand it over.
      const web = await client.call<{ running: boolean }>('webInfo', {}).catch(() => ({ running: false }));
      await shutdownDaemon(client, { stopServices: false, keepWeb: true });
      client.close();
      if (web.running) {
        await new Promise((r) => setTimeout(r, 600));
        (await Client.open(w.root)).close();
      }
      say(`   restarted the background service for ${w.root}`);
    } catch { /* none running */ }
  }

  say('Your projects');
  if (!registered.length) say('   none registered yet: run `onecrew init` in a project');
  for (const w of registered) {
    say(`   ${w.root}`);
    try {
      for (const line of upgradeProject(w.root)) say(`     ${line}`);
    } catch (err) {
      say(`     not upgraded: ${(err as Error).message}`);
    }
  }
  say('Your own edits were not overwritten.');
}

/** Refreshes one project's rules and hooks; what its people changed is kept. */
export function upgradeProject(root: string): string[] {
  const options = loadOptions(root);
  if (!options) return ['no rules or hooks installed here: nothing to update'];
  const projects = discoverProjects(root, {}).map((p) => ({ name: p.name, dir: p.dirName === root ? '.' : p.dirName }));
  const r = refreshStandards(root, options, projects);
  return [r.updated.length || r.written.length ? `refreshed ${r.updated.length} file(s), added ${r.written.length}` : 'files already current'];
}
