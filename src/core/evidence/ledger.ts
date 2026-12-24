/**
 * The evidence ledger: an append-only, hash-chained JSON Lines file in `<repo>/.onecrew/evidence/ledger.jsonl`.
 * Each entry's hash covers the previous hash and the entry's own canonical JSON, so editing, removing or reordering a
 * line breaks the chain and `verifyChain` names the first broken line. It is meant to be committed with the code.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

export type EntryKind = 'gates' | 'integrity' | 'approval' | 'review';

export interface GateResult {
  name: string;
  run: string;
  code: number;
  ms: number;
  /** sha256 of the full output; the output itself stays on this machine. */
  outputHash: string;
  /** Last lines of output, for a person reading the ledger. */
  tail: string;
}

export interface Finding {
  severity: 'block' | 'warn';
  file: string;
  rule: string;
  detail: string;
}

export interface LedgerEntry {
  seq: number;
  at: string;
  kind: EntryKind;
  /** The change this entry is about: base commit, HEAD, and the fingerprint of the diff from base to the working tree. */
  base: string;
  head: string;
  change: string;
  by: string;
  ok: boolean;
  gates?: GateResult[];
  findings?: Finding[];
  /** A recorded reason when someone overrode a failure. */
  override?: string;
  note?: string;
  prev: string;
  hash: string;
}

export function ledgerFile(root: string): string {
  return join(root, '.onecrew', 'evidence', 'ledger.jsonl');
}

export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

function entryHash(e: Omit<LedgerEntry, 'hash'>): string {
  return createHash('sha256').update(e.prev).update('\n').update(canonical({ ...e, prev: undefined })).digest('hex');
}

export function readLedger(root: string): LedgerEntry[] {
  const f = ledgerFile(root);
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as LedgerEntry);
}

export function verifyChain(entries: LedgerEntry[]): { ok: true } | { ok: false; line: number; reason: string } {
  let prev = 'genesis';
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.prev !== prev) return { ok: false, line: i + 1, reason: 'previous hash does not match (a line was removed, reordered or edited)' };
    const { hash, ...rest } = e;
    if (entryHash(rest) !== hash) return { ok: false, line: i + 1, reason: 'entry was edited after it was written' };
    if (e.seq !== i + 1) return { ok: false, line: i + 1, reason: 'sequence number out of order' };
    prev = hash;
  }
  return { ok: true };
}

export function appendEntry(root: string, e: Omit<LedgerEntry, 'seq' | 'prev' | 'hash' | 'at'> & { at?: string }): LedgerEntry {
  const all = readLedger(root);
  const chain = verifyChain(all);
  if (!chain.ok) throw new Error(`the evidence ledger is broken at line ${chain.line} (${chain.reason}); restore it from git before adding evidence`);
  const base = { ...e, at: e.at ?? new Date().toISOString(), seq: all.length + 1, prev: all.at(-1)?.hash ?? 'genesis' };
  const full = { ...base, hash: entryHash(base) } as LedgerEntry;
  const f = ledgerFile(root);
  mkdirSync(dirname(f), { recursive: true });
  appendFileSync(f, JSON.stringify(full) + '\n');
  return full;
}

function gitRaw(cwd: string, argv: string[]): string {
  const r = spawnSync('git', argv, { cwd, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.toString('utf8') : '';
}

/** The base a change is measured from: `--base`, else HEAD when the tree has changes, else the upstream, else HEAD~1. */
export function changeBase(root: string, explicit?: string): string {
  const rev = (r: string) => gitRaw(root, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`]).trim();
  if (explicit) {
    const b = rev(explicit);
    if (!b) throw new Error(`unknown base ${explicit}`);
    return b;
  }
  const head = rev('HEAD');
  if (!head) return '';
  const dirty = gitRaw(root, ['status', '--porcelain', '--untracked-files=all', '--', '.', ':(exclude).onecrew/evidence']).trim();
  if (dirty) return head;
  const up = rev('@{upstream}');
  if (up && up !== head) return gitRaw(root, ['merge-base', up, head]).trim() || up;
  return rev('HEAD~1') || head;
}

/** A fingerprint of exactly what changed from `base` to the working tree, untracked files included. */
export function changeFingerprint(root: string, base: string): { change: string; head: string; files: string[] } {
  const head = gitRaw(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).trim();
  const h = createHash('sha256');
  const exclude = ':(exclude).onecrew/evidence';
  if (base) h.update(gitRaw(root, ['diff', '--binary', '--no-color', '--no-ext-diff', base, '--', '.', exclude]));
  const untracked = gitRaw(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.', exclude]).split('\0').filter(Boolean).sort();
  for (const f of untracked) {
    h.update(`\0untracked:${f}\0`);
    try {
      h.update(readFileSync(join(root, f)));
    } catch {
      /* vanished */
    }
  }
  const changed = base ? gitRaw(root, ['diff', '--name-only', '-z', base, '--', '.', exclude]).split('\0').filter(Boolean) : [];
  return { change: h.digest('hex'), head, files: [...new Set([...changed, ...untracked])].sort() };
}
