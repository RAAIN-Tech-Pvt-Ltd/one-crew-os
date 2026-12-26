/**
 * Takes the kit out of a repository, part by part, so it can be installed afresh. Only what the product wrote and nobody
 * changed is deleted. `full` also moves changed copies of its files and the work map to a backup folder, never
 * destroying them. Files that were the person's own are not touched, and any part can be kept.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { BEGIN, INVENTORY, POINTER_FILES, RULE_FILE, stripBlock } from './discovery.ts';
import { gitConfig, isOwnEntry, sha, type HookEntry, type LockFile } from './install.ts';
import { LOCK_FILE, loadOptions, PACKS, saveOptions } from './options.ts';

export interface UninstallStep {
  id: string;
  title: string;
  remove: string[];
  /** Moved into the backup folder. */
  backup: string[];
  /** Left where they are. */
  keep: string[];
  /** Files edited in place: the kit's part is taken out. */
  edit: string[];
  status: 'planned' | 'done' | 'kept' | 'failed';
  note?: string;
}

export interface UninstallOptions { full?: boolean; keep?: readonly string[]; now?: Date }

export const BACKUP = '.onecrew-removed';
const SETTINGS = '.claude/settings.json';
const OPTIONS = '.onecrew/standards.json';

/** A path named by the repository's own records is used only inside the repository. */
function inside(root: string, path: string): string {
  const full = resolve(root, path);
  if (!full.startsWith(resolve(root) + sep)) throw new Error(`${path} is outside the repository; nothing was removed`);
  return full;
}

const read = (file: string): string | null => (existsSync(file) ? readFileSync(file, 'utf8') : null);

export function planUninstall(root: string, o: UninstallOptions = {}): UninstallStep[] {
  const lock = readRecord<LockFile | null>(join(root, LOCK_FILE), null);
  if (!lock) throw new Error('the standards kit is not installed here');
  const kept = new Set(o.keep ?? []);
  const step = (id: string, title: string): UninstallStep => ({ id, title, remove: [], backup: [], keep: [], edit: [], status: 'planned' });
  const steps: UninstallStep[] = [];

  for (const pack of PACKS) {
    const s = step(pack.id, pack.title);
    for (const [path, f] of Object.entries(lock.files).filter(([, f]) => f.pack === pack.id)) {
      const text = read(inside(root, path));
      if (text === null) continue;
      if (f.origin !== 'generated') s.keep.push(path);
      else if (sha(text) === f.sha256) s.remove.push(path);
      else (o.full ? s.backup : s.keep).push(path);
    }
    if (pack.id === 'agent-hooks' && read(join(root, SETTINGS))?.includes(' hook ')) s.edit.push(SETTINGS);
    if (pack.id === 'git-hooks' && lock.gitHooksPath) s.edit.push('git config core.hooksPath');
    if (s.remove.length + s.backup.length + s.keep.length + s.edit.length) steps.push(s);
  }

  const pointers = step('pointers', 'Notes in AI instruction files');
  if (existsSync(join(root, RULE_FILE))) pointers.remove.push(RULE_FILE);
  for (const path of POINTER_FILES) if (read(join(root, path))?.includes(BEGIN)) pointers.edit.push(path);
  if (pointers.remove.length + pointers.edit.length) steps.push(pointers);

  const workDir = loadOptions(root)?.workDir ?? '.work';
  if (existsSync(inside(root, workDir))) {
    const work = step('work', 'Your to-do list and its history');
    (o.full ? work.backup : work.keep).push(workDir);
    steps.push(work);
  }

  for (const s of steps.filter((x) => kept.has(x.id))) {
    s.keep.push(...s.remove, ...s.backup);
    s.remove = []; s.backup = []; s.edit = [];
    s.status = 'kept';
  }
  const unknown = [...kept].filter((id) => !steps.some((s) => s.id === id));
  if (unknown.length) throw new Error(`no part '${unknown.join(', ')}' is installed here; the parts are: ${steps.map((s) => s.id).join(', ')}`);

  // With a part kept the settings stay, so it is still tracked and checked.
  const record = step('settings', 'Record of the setup (.onecrew)');
  const files = [INVENTORY, LOCK_FILE, OPTIONS].filter((p) => existsSync(join(root, p)));
  if (kept.size) { record.keep = files; record.status = 'kept'; } else record.remove = files;
  steps.push(record);
  return steps;
}

/** Removes folders the removal left empty, up to the repository's own. */
function prune(root: string, path: string): void {
  for (let dir = dirname(join(root, path)); relative(root, dir) && existsSync(dir) && !readdirSync(dir).length; dir = dirname(dir)) rmdirSync(dir);
}

function edit(root: string, path: string, lock: LockFile): void {
  if (path === 'git config core.hooksPath') {
    if (gitConfig(root, 'core.hooksPath') === lock.gitHooksPath) execFileSync('git', ['-C', root, 'config', '--unset', 'core.hooksPath'], { windowsHide: true, stdio: 'ignore' });
    delete lock.gitHooksPath;
    return;
  }
  const file = join(root, path);
  // An earlier step may have removed a file whose only content was the kit's.
  if (!existsSync(file)) return;
  if (path === SETTINGS) {
    const settings = JSON.parse(readFileSync(file, 'utf8')) as { hooks?: Record<string, HookEntry[]>; permissions?: { deny?: string[] }; attribution?: unknown; $schema?: string };
    for (const [event, entries] of Object.entries(settings.hooks ?? {})) {
      const left = entries.filter((e) => !isOwnEntry(e));
      if (left.length) settings.hooks![event] = left; else delete settings.hooks![event];
    }
    if (settings.hooks && !Object.keys(settings.hooks).length) delete settings.hooks;
    const added = lock.settingsAdded;
    if (added && settings.permissions?.deny) {
      settings.permissions.deny = settings.permissions.deny.filter((rule) => !added.deny.includes(rule));
      if (!settings.permissions.deny.length) delete settings.permissions.deny;
      if (!Object.keys(settings.permissions).length) delete settings.permissions;
    }
    if (added?.attribution) delete settings.attribution;
    if (added?.schema) delete settings.$schema;
    if (Object.keys(settings).length) writeJsonAtomic(file, settings); else { rmSync(file); prune(root, path); }
    return;
  }
  const rest = stripBlock(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
  if (rest.trim()) writeFileSync(file, rest); else rmSync(file);
}

/** Runs the plan one part at a time, telling `told` how each ended. A part that fails stops the run. */
export function uninstallStandards(root: string, o: UninstallOptions = {}, told: (step: UninstallStep) => void = () => undefined): { steps: UninstallStep[]; backup?: string } {
  const steps = planUninstall(root, o);
  const lock = readRecord<LockFile | null>(join(root, LOCK_FILE), null)!;
  const options = loadOptions(root);
  const stamp = join(BACKUP, (o.now ?? new Date()).toISOString().replace(/[:.]/g, '-'));
  for (const step of steps) {
    if (step.status === 'planned') {
      try {
        // Edits first: a pointer file that was only the kit's block goes with it, before any folder is pruned.
        for (const path of step.edit) edit(root, path, lock);
        for (const path of step.backup.filter((p) => existsSync(inside(root, p)))) {
          const to = join(root, stamp, path);
          mkdirSync(dirname(to), { recursive: true });
          renameSync(inside(root, path), to);
          prune(root, path);
        }
        for (const path of step.remove) { rmSync(inside(root, path), { force: true }); prune(root, path); }
        step.status = 'done';
      } catch (err) {
        step.status = 'failed';
        step.note = (err as Error).message;
      }
    }
    told(step);
    if (step.status === 'failed') break;
  }
  if (existsSync(join(root, LOCK_FILE))) {
    const gone = new Set(steps.filter((s) => s.status === 'done').map((s) => s.id));
    for (const [path, f] of Object.entries(lock.files)) if (gone.has(f.pack)) delete lock.files[path];
    writeJsonAtomic(join(root, LOCK_FILE), lock);
    if (options) saveOptions(root, { ...options, preset: 'custom', packs: options.packs.filter((p) => !gone.has(p)), ...(gone.has('pointers') ? { agentPointers: false } : {}) });
  }
  return { steps, ...(steps.some((s) => s.status === 'done' && s.backup.length) ? { backup: stamp.replaceAll('\\', '/') } : {}) };
}
