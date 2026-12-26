/**
 * What a run changed. A baseline records the commit and every file that was already dirty (with a hash of its
 * content); later, the changes are everything that differs from that commit except what the person had already
 * changed and the run left alone. Edits outside the declared scope, edits on top of the person's own uncommitted work,
 * and the person's uncommitted work that disappeared are all named. Git does the diffing.
 */
import { writeNamed } from './named-file.ts';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { copyIndex, runGit } from './git/git.ts';

export interface Baseline {
  head: string;
  startedAt: string;
  /** Files already dirty when the run began, each with a hash of its content (`deleted` when absent). */
  dirty: Record<string, string>;
  /** Paths the run is expected to touch. Empty means no declared scope. */
  scope: string[];
  task?: string;
  reason?: string;
}

export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed';

export interface FileChange {
  path: string;
  oldPath?: string;
  kind: ChangeKind;
  added: number;
  removed: number;
  binary: boolean;
  /** Outside the declared scope. */
  outOfScope: boolean;
  /** The person had uncommitted changes here before the run, and the run changed the file further. */
  overUserChanges: boolean;
}

export interface ChangeSet {
  baseHead: string;
  currentHead: string;
  files: FileChange[];
  totals: { files: number; added: number; removed: number };
  /** Files changed outside the declared scope. */
  unexpected: string[];
  /** Files the person had changed and the run did not touch. They are not part of the run's changes. */
  preExisting: string[];
  /** Files the person had changed that are now clean: their uncommitted work may be gone. */
  discardedUserChanges: string[];
  /** A unified diff from `baseHead` that reproduces the run's files; apply it to a checkout of `baseHead`. */
  patch: string;
  patchTruncated: boolean;
  task?: string;
  reason?: string;
}

const PATCH_LIMIT = 1024 * 1024;
const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

/** `*` stays within a folder, `**` crosses folders, a trailing `/` means everything below. */
export function inScope(path: string, scope: string[]): boolean {
  if (!scope.length) return true;
  return scope.some((s) => {
    if (s.endsWith('/')) return path.startsWith(s);
    const re = new RegExp(`^${s.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*')}$`);
    return re.test(path);
  });
}

const hashOf = (root: string, path: string): string => {
  const f = join(root, path);
  return existsSync(f) ? sha(readFileSync(f)) : 'deleted';
};

interface Raw { path: string; oldPath?: string; kind: ChangeKind }

/**
 * Runs `fn` with a git that sees the working tree as a staged snapshot, so untracked files, renames and binaries are
 * diffed by git itself. The snapshot lives in a temporary index file; the person's own index is never changed.
 */
function withSnapshot<T>(root: string, fn: (git: (args: string[]) => string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'onecrew-index-'));
  const index = join(dir, 'index');
  try {
    const real = runGit(root, ['rev-parse', '--path-format=absolute', '--git-path', 'index']).trim();
    if (existsSync(real)) copyIndex(real, index);
    const env = { ...process.env, GIT_INDEX_FILE: index, GIT_TERMINAL_PROMPT: '0' };
    const git = (args: string[]): string => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env, maxBuffer: 256 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    git(['add', '-A']);
    return fn(git);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Every path that differs from `head` in the working tree, including untracked files. */
function changedSince(git: (args: string[]) => string, head: string): Raw[] {
  const out: Raw[] = [];
  const names = git(['diff', '--cached', '--name-status', '-M', '-z', head]).split('\0').filter(Boolean);
  for (let i = 0; i < names.length;) {
    const code = names[i++]!;
    if (code.startsWith('R') || code.startsWith('C')) { const oldPath = names[i++]!; const path = names[i++]!; out.push({ path, oldPath, kind: code.startsWith('R') ? 'renamed' : 'added' }); continue; }
    const path = names[i++]!;
    out.push({ path, kind: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified' });
  }
  return out;
}

export function snapshot(root: string, o: { scope?: string[]; task?: string; reason?: string } = {}): Baseline {
  const head = runGit(root, ['rev-parse', 'HEAD']).trim();
  const dirty: Record<string, string> = {};
  for (const c of withSnapshot(root, (git) => changedSince(git, head))) { dirty[c.path] = hashOf(root, c.path); if (c.oldPath) dirty[c.oldPath] = hashOf(root, c.oldPath); }
  return { head, startedAt: new Date().toISOString(), dirty, scope: o.scope ?? [], ...(o.task ? { task: o.task } : {}), ...(o.reason ? { reason: o.reason } : {}) };
}

export function inspect(root: string, base: Baseline): ChangeSet {
  const currentHead = runGit(root, ['rev-parse', 'HEAD']).trim();
  return withSnapshot(root, (git) => {
    const raws = changedSince(git, base.head);
    const numstat = new Map<string, { added: number; removed: number; binary: boolean }>();
    // With -z a plain record is one field "a\tr\tpath"; a rename is "a\tr\t" followed by the old and new path.
    const fields = git(['diff', '--cached', '--numstat', '-M', '-z', base.head]).split('\0');
    for (let i = 0; i < fields.length; i++) {
      const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(fields[i] ?? '');
      if (!m) continue;
      const stat = { added: m[1] === '-' ? 0 : Number(m[1]), removed: m[2] === '-' ? 0 : Number(m[2]), binary: m[1] === '-' };
      if (m[3]) numstat.set(m[3], stat);
      else if (fields[i + 2]) { numstat.set(fields[i + 2]!, stat); i += 2; }
    }
    const files: FileChange[] = [];
    const preExisting: string[] = [];
    const patchParts: string[] = [];
    const nowDirty = new Set<string>();
    for (const r of raws) {
      nowDirty.add(r.path);
      if (r.oldPath) nowDirty.add(r.oldPath);
      const before = base.dirty[r.path];
      if (before !== undefined && before === hashOf(root, r.path) && (!r.oldPath || base.dirty[r.oldPath] === hashOf(root, r.oldPath))) { preExisting.push(r.path); continue; }
      const stat = numstat.get(r.path) ?? { added: 0, removed: 0, binary: false };
      patchParts.push(git(['diff', '--cached', '-M', '--binary', '--full-index', base.head, '--', ...(r.oldPath ? [r.oldPath, r.path] : [r.path])]));
      files.push({
        path: r.path, ...(r.oldPath ? { oldPath: r.oldPath } : {}), kind: r.kind, added: stat.added, removed: stat.removed, binary: stat.binary,
        outOfScope: !inScope(r.path, base.scope) || (r.oldPath !== undefined && !inScope(r.oldPath, base.scope)),
        overUserChanges: before !== undefined,
      });
    }
    const discardedUserChanges = Object.keys(base.dirty).filter((p) => !nowDirty.has(p) && base.dirty[p] !== 'deleted');
    let patch = patchParts.join('');
    const patchTruncated = patch.length > PATCH_LIMIT;
    if (patchTruncated) patch = patch.slice(0, PATCH_LIMIT);
    files.sort((x, y) => x.path.localeCompare(y.path));
    return {
      baseHead: base.head, currentHead, files,
      totals: { files: files.length, added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) },
      unexpected: files.filter((f) => f.outOfScope).map((f) => f.path), preExisting: preExisting.sort(), discardedUserChanges: discardedUserChanges.sort(),
      patch, patchTruncated, ...(base.task ? { task: base.task } : {}), ...(base.reason ? { reason: base.reason } : {}),
    };
  });
}

export function renderChanges(c: ChangeSet): string[] {
  const lines = [
    `${c.totals.files} file(s) changed, +${c.totals.added} -${c.totals.removed}, since ${c.baseHead.slice(0, 8)}${c.currentHead !== c.baseHead ? ` (HEAD is now ${c.currentHead.slice(0, 8)})` : ''}${c.task ? `, task ${c.task}` : ''}`,
    ...(c.reason ? [`reason: ${c.reason}`] : []),
  ];
  for (const f of c.files) {
    const flags = [f.outOfScope ? 'OUTSIDE SCOPE' : '', f.overUserChanges ? 'ON TOP OF YOUR CHANGES' : '', f.binary ? 'binary' : ''].filter(Boolean).join(', ');
    lines.push(`  ${f.kind.padEnd(8)} ${f.oldPath ? `${f.oldPath} -> ` : ''}${f.path}  +${f.added} -${f.removed}${flags ? `  [${flags}]` : ''}`);
  }
  if (c.unexpected.length) lines.push(`Changed outside the declared scope: ${c.unexpected.join(', ')}`);
  if (c.discardedUserChanges.length) lines.push(`Your uncommitted changes are gone from: ${c.discardedUserChanges.join(', ')}. Check before continuing.`);
  if (c.preExisting.length) lines.push(`Your own uncommitted changes, left alone and not counted: ${c.preExisting.join(', ')}`);
  if (c.patchTruncated) lines.push('The patch was cut at 1 MiB; use git diff for the rest.');
  return lines;
}

/**
 * The part of a change set's patch for one file: its before and after as git wrote them. Matches the new path or, for a
 * rename, the old one. Undefined when the patch has no section for it (a binary file, or a patch cut at its limit).
 */
export function patchFor(c: ChangeSet, path: string): string | undefined {
  const want = path.replace(/\\/g, '/').replace(/^\.\//, '');
  const file = c.files.find((f) => f.path === want || f.oldPath === want);
  if (!file) return undefined;
  const sections = c.patch.split(/^(?=diff --git )/m).filter((x) => x.startsWith('diff --git '));
  return sections.find((x) => {
    const head = x.split('\n', 1)[0]!;
    return head === `diff --git a/${file.oldPath ?? file.path} b/${file.path}` || head.endsWith(` b/${file.path}`);
  });
}

export const CHANGES_HELP = `onecrew changes start [--scope a,b] [--task id] [--reason text]   remember where the work begins
onecrew changes show [--json]                              what changed since, per file, with anything unexpected
onecrew changes save <file>                                write the changes and a patch that reproduces them
Your own uncommitted changes are never counted as the run's, and a change on top of them or a loss of them is named.`;

export function changesCommand(args: string[], root: string, dataDir: string, out: (t: string) => void): number {
  const file = join(dataDir, 'changes-baseline.json');
  const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
  const [sub = 'show'] = args;
  try {
    if (sub === 'start') {
      const base = snapshot(root, { scope: (flag('--scope') ?? '').split(',').map((s) => s.trim()).filter(Boolean), task: flag('--task'), reason: flag('--reason') });
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(base, null, 2)}\n`);
      out(`Baseline set at ${base.head.slice(0, 8)}; ${Object.keys(base.dirty).length} file(s) were already changed and will not be counted.`);
      return 0;
    }
    if (!existsSync(file)) { out('No baseline. Run: onecrew changes start'); return 1; }
    const set = inspect(root, JSON.parse(readFileSync(file, 'utf8')) as Baseline);
    if (sub === 'show') { for (const l of args.includes('--json') ? [JSON.stringify({ ...set, patch: undefined }, null, 2)] : renderChanges(set)) out(l); return 0; }
    if (sub === 'save' && args[1]) { writeNamed(args[1], `${JSON.stringify(set, null, 2)}\n`); out(`Saved ${set.totals.files} file(s) and the patch to ${args[1]}.`); return 0; }
    out(CHANGES_HELP);
    return 2;
  } catch (err) { out((err as Error).message); return 1; }
}
