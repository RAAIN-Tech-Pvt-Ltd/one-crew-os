import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { LOCK_FILE, PACKS, saveOptions } from './options.ts';
import type { PackId, StandardsOptions } from './options.ts';
import { renderTemplates } from './templates.ts';
import { stripBlock, writeDiscovery } from './discovery.ts';
import type { Template } from './templates.ts';

/** What to do about one pack when the repository may already have some of it. */
export type Action = 'new' | 'keep' | 'fix' | 'replace' | 'skip';

export const ACTIONS: { id: Action; title: string; explain: string }[] = [
  { id: 'new', title: 'Add every missing file', explain: 'your files stay as they are' },
  { id: 'keep', title: 'Keep mine, add nothing', explain: 'nothing new is written' },
  { id: 'fix', title: 'Add only what is missing', explain: 'skips anything one of your files already does' },
  { id: 'replace', title: 'Replace mine (backed up first)', explain: 'your copy is saved in .onecrew/backup/' },
  { id: 'skip', title: 'Leave this part out', explain: 'nothing from this part' },
];

export interface LockFile {
  version: 1;
  installedAt: number;
  updatedAt: number;
  files: Record<string, { sha256: string; pack: PackId; origin: 'generated' | 'adopted' }>;
  /** Files onecrew edits a part of (settings.json): listed, never hash-managed. */
  merged: string[];
  gitHooksPath?: string;
  /** What was added to .claude/settings.json beside the hooks, so uninstall takes out that and nothing of yours. */
  settingsAdded?: { deny: string[]; schema?: boolean; attribution?: boolean };
}

export function sha(text: string): string {
  return createHash('sha256').update(stripBlock(text.replace(/\r\n/g, '\n'))).digest('hex');
}

function readText(p: string): string | null {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function anyFileIn(dir: string): boolean {
  try {
    return readdirSync(dir, { recursive: true }).some((f) => { try { return statSync(join(dir, String(f))).isFile(); } catch { return false; } });
  } catch {
    return false;
  }
}

// ---- detection ----------------------------------------------------------------------------------------------------

export interface FileState {
  path: string;
  what: string;
  state: 'exists' | 'covered' | 'missing';
  coveredBy?: string;
}

export interface PackDetection {
  pack: PackId;
  files: FileState[];
  /** Things a repository has that bear on this pack (other tools, existing hooks). */
  notes: string[];
  recommend: Action;
  why: string;
  /** Another tool owns this area; onecrew should not take it over without being told to. */
  conflict: boolean;
}

export interface OtherSystem {
  path: string;
  what: string;
}

export interface Detection {
  packs: PackDetection[];
  others: OtherSystem[];
  previous: { installedAt: number; files: { path: string; status: 'ok' | 'modified' | 'missing'; origin: string }[] } | null;
  isGitRepo: boolean;
  hooksPath: string | null;
}

export function gitConfig(root: string, key: string): string | null {
  try {
    return execFileSync('git', ['-C', root, 'config', '--get', key], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

export function isGitRepo(root: string): boolean {
  return existsSync(join(root, '.git'));
}

const OTHER_SYSTEMS: [string, string][] = [
  ['.devtrack', 'agent work tracking (tasks, runs, audit)'],
  ['tools/governance', 'a governance check toolchain'],
  ['tools/check', 'a check runner'],
  ['.gitleaks.toml', 'secret scanning configuration (gitleaks)'],
  ['.github/workflows/governance.yml', 'a governance CI workflow'],
  ['.github/workflows/ci.yml', 'a CI workflow'],
  ['.editorconfig', 'editor settings'],
  ['.claude/hooks', 'Claude Code hook scripts of your own'],
];

export function detectExisting(root: string, o: StandardsOptions, projects: { name: string; dir: string }[] = []): Detection {
  const all = renderTemplates({ ...o, packs: PACKS.map((p) => p.id) }, projects);
  const detections: PackDetection[] = [];
  const hooksPath = gitConfig(root, 'core.hooksPath');
  for (const pack of PACKS.map((p) => p.id)) {
    const files: FileState[] = [];
    for (const t of all.filter((x) => x.pack === pack)) {
      if (existsSync(join(root, t.path))) { files.push({ path: t.path, what: t.what, state: 'exists' }); continue; }
      const by = (t.covers ?? []).find((c) => (c.endsWith('/') ? anyFileIn(join(root, c)) : existsSync(join(root, c))));
      files.push(by ? { path: t.path, what: t.what, state: 'covered', coveredBy: by } : { path: t.path, what: t.what, state: 'missing' });
    }
    const notes: string[] = [];
    let conflict = false;
    if (pack === 'agent-hooks') {
      const settings = readRecord<{ hooks?: Record<string, unknown[]> }>(join(root, '.claude', 'settings.json'), {});
      const events = Object.keys(settings.hooks ?? {});
      if (events.length) notes.push(`.claude/settings.json already has hooks for ${events.join(', ')}`);
      const hookFiles = isDir(join(root, '.claude', 'hooks')) ? readdirSync(join(root, '.claude', 'hooks')).filter((f) => !f.startsWith('__')) : [];
      if (hookFiles.length) notes.push(`.claude/hooks/ has ${hookFiles.length} script(s): ${hookFiles.slice(0, 6).join(', ')}`);
      // One wired hook says nothing about the rest: a partly removed set has to be filled, not kept.
      const absent = missingHooks(settings, o);
      const wired = JSON.stringify(settings).includes(`${o.onecrewCommand} hook`);
      if (wired && absent.length === 0) notes.push('onecrew hooks are already wired');
      else if (wired) { notes.push(`onecrew hooks are partly wired; missing: ${absent.join('; ')}`); files.push({ path: '.claude/settings.json', what: 'onecrew agent hooks', state: 'missing' }); }
    }
    if (pack === 'git-hooks') {
      if (existsSync(join(root, '.pre-commit-config.yaml'))) { notes.push('.pre-commit-config.yaml: the pre-commit framework manages your git hooks'); conflict = true; }
      if (isDir(join(root, '.husky'))) { notes.push('.husky/: husky manages your git hooks'); conflict = true; }
      if (hooksPath && hooksPath !== '.githooks') { notes.push(`git core.hooksPath is already set to ${hooksPath}`); conflict = true; }
    }
    if (pack === 'ci') {
      const wf = isDir(join(root, '.github', 'workflows')) ? readdirSync(join(root, '.github', 'workflows')) : [];
      if (wf.length) notes.push(`${wf.length} workflow(s) exist: ${wf.slice(0, 5).join(', ')}${wf.length > 5 ? ', ...' : ''}`);
    }
    const missing = files.filter((f) => f.state === 'missing').length;
    const present = files.length - missing;
    let recommend: Action;
    let why: string;
    const hookNotes = pack === 'agent-hooks' && notes.some((n) => n.includes('already has hooks') || n.includes('.claude/hooks/'));
    if (conflict) { recommend = 'keep'; why = 'another tool already owns this; onecrew adds nothing that could break it'; }
    else if (pack === 'agent-hooks' && notes.some((n) => n.startsWith('onecrew hooks are partly wired'))) { recommend = 'fix'; why = 'some onecrew hooks were removed; put them back and keep everything else'; }
    else if (hookNotes && !notes.some((n) => n.includes('onecrew hooks are already'))) { recommend = 'keep'; why = 'you already have hooks of your own; adding onecrew\'s could run the same checks twice'; }
    else if (present === 0 && !hookNotes) { recommend = 'new'; why = 'nothing exists yet'; }
    else if (missing === 0) { recommend = 'keep'; why = 'everything the kit would create already exists or is covered'; }
    else { recommend = 'fix'; why = `${present} of ${files.length} already exist or are covered; fill the ${missing} gap${missing === 1 ? '' : 's'}`; }
    detections.push({ pack, files, notes, recommend, why, conflict });
  }
  const others = OTHER_SYSTEMS.filter(([p]) => existsSync(join(root, p))).map(([path, what]) => ({ path, what }));
  return { packs: detections, others, previous: previousInstall(root), isGitRepo: isGitRepo(root), hooksPath };
}

function previousInstall(root: string): Detection['previous'] {
  const lock = readRecord<LockFile | null>(join(root, LOCK_FILE), null);
  if (!lock) return null;
  const files = Object.entries(lock.files).map(([path, f]) => {
    const text = readText(join(root, path));
    return { path, origin: f.origin, status: text === null ? ('missing' as const) : sha(text) === f.sha256 ? ('ok' as const) : ('modified' as const) };
  });
  return { installedAt: lock.installedAt, files };
}

// ---- install ------------------------------------------------------------------------------------------------------

export interface Report {
  written: string[];
  updated: string[];
  adopted: string[];
  left: { path: string; reason: string }[];
  backedUp: { path: string; to: string }[];
  merged: string[];
  notes: string[];
}

export interface InstallOptions {
  actions: Partial<Record<PackId, Action>>;
  projects?: { name: string; dir: string }[];
  now?: Date;
}

export function installStandards(root: string, o: StandardsOptions, opts: InstallOptions): Report {
  const report: Report = { written: [], updated: [], adopted: [], left: [], backedUp: [], merged: [], notes: [] };
  const now = opts.now ?? new Date();
  const lockPath = join(root, LOCK_FILE);
  const lock: LockFile = readRecord<LockFile | null>(lockPath, null) ?? { version: 1, installedAt: now.getTime(), updatedAt: now.getTime(), files: {}, merged: [] };
  const templates = renderTemplates(o, opts.projects ?? []);
  const stamp = now.toISOString().replace(/[:.]/g, '-');

  for (const t of templates) {
    const action = opts.actions[t.pack] ?? 'new';
    if (action === 'skip') continue;
    const full = join(root, t.path);
    const current = readText(full);
    const content = t.content.endsWith('\n') ? t.content : t.content + '\n';
    const recorded = lock.files[t.path];
    if (action === 'keep') {
      if (current !== null) { lock.files[t.path] = { sha256: sha(current), pack: t.pack, origin: recorded?.origin ?? 'adopted' }; report.adopted.push(t.path); }
      continue;
    }
    if (current === null) {
      const by = action === 'fix' ? (t.covers ?? []).find((c) => (c.endsWith('/') ? anyFileIn(join(root, c)) : existsSync(join(root, c)))) : undefined;
      if (by) { report.left.push({ path: t.path, reason: `covered by your ${by}` }); continue; }
      write(full, content, t.executable);
      lock.files[t.path] = { sha256: sha(content), pack: t.pack, origin: 'generated' };
      report.written.push(t.path);
      continue;
    }
    if (sha(current) === sha(content)) { lock.files[t.path] = { sha256: sha(content), pack: t.pack, origin: recorded?.origin ?? 'generated' }; continue; }
    const untouched = recorded?.origin === 'generated' && recorded.sha256 === sha(current);
    if (untouched) {
      write(full, content, t.executable);
      lock.files[t.path] = { sha256: sha(content), pack: t.pack, origin: 'generated' };
      report.updated.push(t.path);
    } else if (action === 'replace') {
      const to = join('.onecrew', 'backup', stamp, t.path);
      write(join(root, to), current);
      report.backedUp.push({ path: t.path, to });
      write(full, content, t.executable);
      lock.files[t.path] = { sha256: sha(content), pack: t.pack, origin: 'generated' };
      report.updated.push(t.path);
    } else {
      report.left.push({ path: t.path, reason: recorded?.origin === 'generated' ? 'you changed it since onecrew wrote it; kept as yours' : 'already exists and differs; kept as yours' });
    }
  }

  const hookAction = opts.actions['agent-hooks'] ?? (o.packs.includes('agent-hooks') ? 'new' : 'skip');
  if (o.packs.includes('agent-hooks') && (hookAction === 'new' || hookAction === 'fix' || hookAction === 'replace')) {
    if (mergeClaudeSettings(root, o, undefined, lock)) { report.merged.push('.claude/settings.json'); if (!lock.merged.includes('.claude/settings.json')) lock.merged.push('.claude/settings.json'); }
  }
  const gitAction = opts.actions['git-hooks'] ?? (o.packs.includes('git-hooks') ? 'new' : 'skip');
  if (o.packs.includes('git-hooks') && (gitAction === 'new' || gitAction === 'fix' || gitAction === 'replace')) {
    const det = detectExisting(root, o).packs.find((p) => p.pack === 'git-hooks');
    if (!isGitRepo(root)) report.notes.push('not a git repository yet: run `git init`, then `onecrew standards install` to wire the git hooks');
    else if (det?.conflict && gitAction !== 'replace') {
      report.notes.push(`git hooks were written to .githooks/ but NOT activated, because ${det.notes[0] ?? 'another tool manages them'}. To run onecrew's checks from that tool, call: ${o.onecrewCommand} standards check --tier fast --staged`);
    } else {
      try {
        execFileSync('git', ['-C', root, 'config', 'core.hooksPath', '.githooks'], { windowsHide: true, stdio: 'ignore' });
        lock.gitHooksPath = '.githooks';
        report.notes.push('git core.hooksPath set to .githooks for this repository');
      } catch {
        report.notes.push('could not set git core.hooksPath; run: git config core.hooksPath .githooks');
      }
    }
  }

  // Beside hooks of your own, the one hook that tells a new session where things stand can still be added.
  if (o.sessionHook && o.packs.includes('agent-hooks') && hookAction === 'keep' && mergeClaudeSettings(root, o, 'SessionStart', lock)) {
    report.merged.push('.claude/settings.json');
    if (!lock.merged.includes('.claude/settings.json')) lock.merged.push('.claude/settings.json');
  }
  for (const path of writeDiscovery(root, o, lock.files, lock.merged)) report.written.push(path);

  lock.updatedAt = now.getTime();
  saveOptions(root, o);
  writeJsonAtomic(lockPath, lock);
  return report;
}

function write(file: string, content: string, executable?: boolean): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  if (executable) { try { chmodSync(file, 0o755); } catch { /* not supported on this file system */ } }
}

// ---- Claude Code settings -----------------------------------------------------------------------------------------

export type HookEntry = { matcher?: string; hooks: { type: string; command: string; timeout?: number }[] };

const SECRET_DENY = ['Read(./**/.env)', 'Read(./**/.env.*)', 'Read(./**/*.pem)', 'Read(./**/*.key)', 'Read(./**/credentials.json)', 'Read(./**/node_modules/**)'];

/** The onecrew hooks the settings should have and do not, as "Event: command". */
export function missingHooks(settings: { hooks?: Record<string, unknown[]> }, o: StandardsOptions): string[] {
  const present = (event: string, command: string) =>
    ((settings.hooks?.[event] ?? []) as { hooks?: { command?: string }[] }[]).some((e) => (e.hooks ?? []).some((h) => h.command === command));
  return Object.entries(onecrewHooks(o)).flatMap(([event, entries]) =>
    entries.flatMap((e) => e.hooks.filter((h) => !present(event, h.command)).map((h) => `${event}: ${h.command}`)));
}

export function onecrewHooks(o: StandardsOptions): Record<string, HookEntry[]> {
  const c = o.onecrewCommand;
  const cmd = (name: string, timeout?: number) => ({ type: 'command', command: `${c} hook ${name}`, ...(timeout ? { timeout } : {}) });
  const bash = [...(o.forbidAgentSignatures ? [cmd('refuse-signature', 30)] : []), cmd('verify-commit', 1800)];
  const hooks: Record<string, HookEntry[]> = {
    PreToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [cmd('protected-paths')] }, { matcher: 'Bash', hooks: bash }],
    PostToolUse: [{ matcher: 'Edit|Write|MultiEdit', hooks: [cmd('verify-edit')] }],
    Stop: [{ hooks: [cmd('check-on-stop', 600)] }],
  };
  // Between messages: background check results, and a response style the person has switched. Silent otherwise.
  hooks.UserPromptSubmit = [{ hooks: [cmd('check-results', 30)] }];
  if (o.packs.includes('continuity') || o.packs.includes('git-hooks')) {
    hooks.SessionStart = [{ hooks: [cmd('session-start', 30)] }];
    hooks.SessionEnd = [{ hooks: [cmd('session-end', 30)] }];
  }
  return hooks;
}

export const isOwnEntry = (e: HookEntry) => e.hooks?.length > 0 && e.hooks.every((h) => String(h.command).includes(' hook '));

/** Adds onecrew's hooks beside whatever the repository already has; entries that are not onecrew's are never touched. */
export function mergeClaudeSettings(root: string, o: StandardsOptions, only?: string, lock?: LockFile): boolean {
  const file = join(root, '.claude', 'settings.json');
  const before = readText(file);
  let settings: Record<string, unknown> = {};
  if (before !== null) {
    try { settings = JSON.parse(before) as Record<string, unknown>; } catch { throw new Error('.claude/settings.json is not valid JSON; fix it or choose "keep" for the agent hooks'); }
  }
  const hooks = (settings.hooks ?? {}) as Record<string, HookEntry[]>;
  for (const [event, mine] of Object.entries(onecrewHooks(o)).filter(([e]) => !only || e === only || (only === 'SessionStart' && e === 'SessionEnd'))) {
    hooks[event] = [...(hooks[event] ?? []).filter((e) => !isOwnEntry(e)), ...mine];
  }
  settings.hooks = hooks;
  const added = lock?.settingsAdded ?? { deny: [] };
  if (!only) {
    const perms = (settings.permissions ?? {}) as { deny?: string[] };
    added.deny = [...new Set([...added.deny, ...SECRET_DENY.filter((rule) => !perms.deny?.includes(rule))])];
    perms.deny = [...new Set([...(perms.deny ?? []), ...SECRET_DENY])];
    settings.permissions = perms;
    if (o.forbidAgentSignatures && settings.attribution === undefined) { settings.attribution = { commit: '', pr: '', sessionUrl: false }; added.attribution = true; }
  }
  if (!settings.$schema) { settings.$schema = 'https://json.schemastore.org/claude-code-settings.json'; added.schema = true; }
  if (lock) lock.settingsAdded = added;
  const next = JSON.stringify(settings, null, 2) + '\n';
  if (before === next) return false;
  write(file, next);
  return true;
}

// ---- status -------------------------------------------------------------------------------------------------------

export interface StatusRow {
  path: string;
  pack: PackId;
  state: 'ok' | 'modified' | 'missing' | 'outdated';
  origin: string;
}

/** Each file onecrew tracks: unchanged, changed by you, missing, or unchanged but the kit has a newer version. */
export function standardsStatus(root: string, o: StandardsOptions, projects: { name: string; dir: string }[] = []): { rows: StatusRow[]; lock: LockFile | null } {
  const lock = readRecord<LockFile | null>(join(root, LOCK_FILE), null);
  if (!lock) return { rows: [], lock: null };
  const current = new Map(renderTemplates(o, projects).map((t) => [t.path, t]));
  const rows: StatusRow[] = Object.entries(lock.files).map(([path, f]) => {
    const text = readText(join(root, path));
    let state: StatusRow['state'] = text === null ? 'missing' : sha(text) === f.sha256 ? 'ok' : 'modified';
    const t: Template | undefined = current.get(path);
    if (state === 'ok' && f.origin === 'generated' && t && sha(t.content.endsWith('\n') ? t.content : t.content + '\n') !== f.sha256) state = 'outdated';
    return { path, pack: f.pack, state, origin: f.origin };
  });
  return { rows, lock };
}

/**
 * Brings the files already installed up to the current kit: only those the product wrote and you have not changed,
 * plus the inventory and pointers. Nothing you declined is added.
 */
export function refreshStandards(root: string, o: StandardsOptions, projects: { name: string; dir: string }[] = []): { updated: string[]; written: string[]; kept: string[] } {
  const lockPath = join(root, LOCK_FILE);
  const lock = readRecord<LockFile | null>(lockPath, null);
  const out = { updated: [] as string[], written: [] as string[], kept: [] as string[] };
  if (!lock) return out;
  const templates = new Map(renderTemplates(o, projects).map((t) => [t.path, t]));
  for (const [path, recorded] of Object.entries(lock.files)) {
    const current = readText(join(root, path));
    if (current === null) continue;
    if (recorded.origin !== 'generated' || recorded.sha256 !== sha(current)) { out.kept.push(path); continue; }
    const t = templates.get(path);
    if (!t) continue;
    const content = t.content.endsWith('\n') ? t.content : t.content + '\n';
    if (sha(content) === recorded.sha256) continue;
    write(join(root, path), content, t.executable);
    recorded.sha256 = sha(content);
    out.updated.push(path);
  }
  if (lock.merged.includes('.claude/settings.json')) mergeClaudeSettings(root, o, o.sessionHook ? 'SessionStart' : undefined, lock);
  out.written = writeDiscovery(root, o, lock.files, lock.merged);
  lock.updatedAt = Date.now();
  writeJsonAtomic(lockPath, lock);
  return out;
}
